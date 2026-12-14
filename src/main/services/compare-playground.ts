// F1-10 비교 플레이그라운드. 사용자가 쓴 질문 하나를 설치된 두 모델에 순서대로 보내 답을 나란히 본다.
// 결과는 저장하지 않는다(테스트 기록은 F1-6). electron을 import하지 않아 IPC 없이 테스트한다.
import { randomUUID } from 'node:crypto';
import {
  OllamaError,
  type OllamaChatMessage,
  type OllamaChatResult,
  type OllamaChatStreamRequest,
} from '../adapters/ollama';
import { log } from '../logger';
import type {
  CompareModelResult,
  CompareSendChunk,
  CompareSendInput,
} from '../../shared/ipc';
import type { LocalModelLock } from './local-model-lock';
import { tokensPerSec } from './model-test-metrics';
import {
  normalizeOllamaTag,
  TestModelNotInstalledError,
} from './model-test-runner';

// 질문이 최대 8,000자라 Ollama 기본 문맥(2,048~4,096)으로는 앞부분이 잘릴 수 있다.
// 챗봇 해결 대화(F5-4)의 최소 문맥 길이와 같게 둔다.
export const PLAYGROUND_NUM_CTX = 8192;

const NANOS_PER_MS = 1e6;

export type ComparePlaygroundDeps = {
  // Ollama가 꺼져 있으면 OllamaError를 던진다
  listInstalledModels: () => Promise<string[]>;
  chatStream: (request: OllamaChatStreamRequest) => Promise<OllamaChatResult>;
  localModelLock: Pick<LocalModelLock, 'acquire'>;
  onChunk: (chunk: CompareSendChunk) => void;
  // 모델 실행 설정(F4-6)의 문맥 길이. 없거나 null이면 PLAYGROUND_NUM_CTX
  modelNumCtx?: (ollamaTag: string) => number | null;
  newId?: () => string;
  monotonicNow?: () => number;
};

export class ComparePlayground {
  private readonly runs = new Map<string, AbortController>();
  private readonly newId: () => string;
  private readonly monotonicNow: () => number;

  constructor(private readonly deps: ComparePlaygroundDeps) {
    this.newId = deps.newId ?? randomUUID;
    this.monotonicNow = deps.monotonicNow ?? (() => performance.now());
  }

  /**
   * 설치 여부와 잠금을 확인하고 compareId를 바로 돌려준다. 생성은 뒤에서 두 모델 순서대로 한다.
   * 설치되지 않은 모델이 있으면 TestModelNotInstalledError, 다른 기능이 생성 중이면
   * LocalModelBusyError, Ollama가 꺼져 있으면 OllamaError를 던진다.
   */
  async send(input: CompareSendInput): Promise<{ compareId: string }> {
    const installed = new Set(
      (await this.deps.listInstalledModels()).map(normalizeOllamaTag),
    );
    const missing = input.modelTags.filter(
      (tag) => !installed.has(normalizeOllamaTag(tag)),
    );
    if (missing.length > 0) throw new TestModelNotInstalledError(missing);

    const release = this.deps.localModelLock.acquire(
      'playground',
      input.modelTags,
    );
    const compareId = this.newId();
    const controller = new AbortController();
    this.runs.set(compareId, controller);
    void this.run(compareId, input, controller.signal)
      .catch((e: unknown) => log.error('비교 플레이그라운드 실패', e))
      .finally(() => {
        this.runs.delete(compareId);
        release();
      });
    return { compareId };
  }

  // 끝났거나 없는 compareId면 아무것도 하지 않는다
  cancel(compareId: string): void {
    this.runs.get(compareId)?.abort();
  }

  private async run(
    compareId: string,
    input: CompareSendInput,
    signal: AbortSignal,
  ): Promise<void> {
    const messages: OllamaChatMessage[] = [
      ...(input.system
        ? [{ role: 'system' as const, content: input.system }]
        : []),
      { role: 'user', content: input.prompt },
    ];
    // 메모리 때문에 동시에 돌리지 않는다. 앞 모델이 끝나야 다음 모델을 시작한다
    for (const ollamaTag of input.modelTags) {
      const result = signal.aborted
        ? emptyResult('cancelled', null)
        : await this.runModel(compareId, ollamaTag, messages, signal);
      this.deps.onChunk({ compareId, ollamaTag, text: '', done: true, result });
    }
  }

  private async runModel(
    compareId: string,
    ollamaTag: string,
    messages: OllamaChatMessage[],
    signal: AbortSignal,
  ): Promise<CompareModelResult> {
    const startedAt = this.monotonicNow();
    let firstTokenAt: number | null = null;
    let received = '';
    const elapsed = () => ({
      ttftMs:
        firstTokenAt === null ? null : Math.round(firstTokenAt - startedAt),
      latencyMs: Math.round(this.monotonicNow() - startedAt),
    });
    try {
      const res = await this.deps.chatStream({
        model: ollamaTag,
        messages,
        options: {
          num_ctx: this.deps.modelNumCtx?.(ollamaTag) ?? PLAYGROUND_NUM_CTX,
        },
        signal,
        onChunk: (text) => {
          if (signal.aborted) return;
          firstTokenAt ??= this.monotonicNow();
          received += text;
          this.deps.onChunk({ compareId, ollamaTag, text, done: false });
        },
      });
      return {
        content: res.content,
        // 길이 제한으로 끊긴 답은 F5-6과 같이 "잘림"으로 보여 준다
        finishReason: res.doneReason === 'length' ? 'length' : 'stop',
        error: null,
        promptTokens: res.promptEvalCount,
        completionTokens: res.evalCount,
        loadMs:
          res.loadDurationNs === null
            ? null
            : Math.round(res.loadDurationNs / NANOS_PER_MS),
        tokensPerSec: tokensPerSec(res.evalCount, res.evalDurationNs),
        ...elapsed(),
      };
    } catch (e) {
      // 취소·실패해도 받은 데까지 돌려준다
      if (signal.aborted) {
        return {
          ...emptyResult('cancelled', null),
          content: received,
          ...elapsed(),
        };
      }
      const code = e instanceof OllamaError ? e.code : 'INTERNAL_ERROR';
      if (!(e instanceof OllamaError)) {
        log.error(`비교 플레이그라운드 생성 실패 model=${ollamaTag}`, e);
      }
      return { ...emptyResult('error', code), content: received, ...elapsed() };
    }
  }
}

function emptyResult(
  finishReason: CompareModelResult['finishReason'],
  error: string | null,
): CompareModelResult {
  return {
    content: '',
    finishReason,
    error,
    promptTokens: null,
    completionTokens: null,
    loadMs: null,
    ttftMs: null,
    latencyMs: null,
    tokensPerSec: null,
  };
}
