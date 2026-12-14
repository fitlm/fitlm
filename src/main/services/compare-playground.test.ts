import { describe, expect, it, vi } from 'vitest';
import {
  OllamaError,
  type OllamaChatResult,
  type OllamaChatStreamRequest,
} from '../adapters/ollama';
import type { CompareSendChunk } from '../../shared/ipc';
import { ComparePlayground, PLAYGROUND_NUM_CTX } from './compare-playground';
import { LocalModelBusyError, LocalModelLock } from './local-model-lock';
import { TestModelNotInstalledError } from './model-test-runner';

const RESULT: OllamaChatResult = {
  content: '',
  doneReason: 'stop',
  promptEvalCount: 12,
  evalCount: 20,
  evalDurationNs: 1e9,
  loadDurationNs: 3e6,
};

type Stream = (request: OllamaChatStreamRequest) => Promise<OllamaChatResult>;

function setup(
  stream?: Stream,
  modelNumCtx?: (ollamaTag: string) => number | null,
) {
  const chunks: CompareSendChunk[] = [];
  const lock = new LocalModelLock();
  let clock = 0;
  const calls: OllamaChatStreamRequest[] = [];
  const defaultStream: Stream = async (request) => {
    clock += 100;
    request.onChunk('안녕');
    request.onChunk(`(${request.model})`);
    clock += 400;
    return { ...RESULT, content: `안녕(${request.model})` };
  };
  const playground = new ComparePlayground({
    listInstalledModels: async () => ['qwen3:1.7b', 'exaone3.5:2.4b', 'gemma3'],
    chatStream: (request) => {
      calls.push(request);
      return (stream ?? defaultStream)(request);
    },
    localModelLock: lock,
    onChunk: (chunk) => chunks.push(chunk),
    modelNumCtx,
    newId: () => 'cmp-1',
    monotonicNow: () => clock,
  });
  const done = () =>
    vi.waitFor(() => {
      expect(chunks.filter((c) => c.done)).toHaveLength(2);
    });
  return { playground, chunks, lock, calls, done };
}

const INPUT = {
  modelTags: ['qwen3:1.7b', 'exaone3.5:2.4b'] as [string, string],
  prompt: '자기소개 해 줘',
};

describe('ComparePlayground', () => {
  it('두 모델에 순서대로 보내고 모델마다 조각과 결과를 보낸다', async () => {
    const { playground, chunks, calls, lock, done } = setup();

    await expect(
      playground.send({ ...INPUT, system: '짧게 답해' }),
    ).resolves.toEqual({ compareId: 'cmp-1' });
    await done();

    expect(calls.map((c) => c.model)).toEqual(INPUT.modelTags);
    expect(calls[0]).toMatchObject({
      messages: [
        { role: 'system', content: '짧게 답해' },
        { role: 'user', content: '자기소개 해 줘' },
      ],
      options: { num_ctx: PLAYGROUND_NUM_CTX },
    });
    expect(chunks.map((c) => [c.ollamaTag, c.text, c.done])).toEqual([
      ['qwen3:1.7b', '안녕', false],
      ['qwen3:1.7b', '(qwen3:1.7b)', false],
      ['qwen3:1.7b', '', true],
      ['exaone3.5:2.4b', '안녕', false],
      ['exaone3.5:2.4b', '(exaone3.5:2.4b)', false],
      ['exaone3.5:2.4b', '', true],
    ]);
    expect(chunks[2]!.result).toEqual({
      content: '안녕(qwen3:1.7b)',
      finishReason: 'stop',
      error: null,
      promptTokens: 12,
      completionTokens: 20,
      loadMs: 3,
      ttftMs: 100,
      latencyMs: 500,
      tokensPerSec: 20,
    });
    // 끝나면 잠금을 푼다
    await vi.waitFor(() => expect(lock.holder).toBeNull());
  });

  it('시스템 지시문이 없으면 user 메시지만 보낸다', async () => {
    const { playground, calls, done } = setup();
    await playground.send(INPUT);
    await done();
    expect(calls[0]!.messages).toEqual([
      { role: 'user', content: '자기소개 해 줘' },
    ]);
  });

  it('모델마다 실행 설정(F4-6)의 문맥 길이를 쓰고, 없으면 8,192', async () => {
    const { playground, calls, done } = setup(undefined, (tag) =>
      tag === 'qwen3:1.7b' ? 16384 : null,
    );
    await playground.send(INPUT);
    await done();
    expect(calls.map((c) => [c.model, c.options])).toEqual([
      ['qwen3:1.7b', { num_ctx: 16384 }],
      ['exaone3.5:2.4b', { num_ctx: PLAYGROUND_NUM_CTX }],
    ]);
  });

  it('생성하는 동안 두 모델로 잠금을 잡는다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { playground, lock, done } = setup(async () => {
      await gate;
      return RESULT;
    });

    await playground.send(INPUT);
    expect(lock.holder).toBe('playground');
    expect(lock.holderUsing('qwen3:1.7b')).toBe('playground');
    expect(() => lock.acquire('solve')).toThrow(LocalModelBusyError);

    release();
    await done();
    await vi.waitFor(() => expect(lock.holder).toBeNull());
  });

  it('다른 기능이 생성 중이면 LOCAL_MODEL_BUSY, 설치되지 않은 모델이면 TEST_MODEL_NOT_INSTALLED', async () => {
    const { playground, lock, calls } = setup();

    await expect(
      playground.send({ ...INPUT, modelTags: ['qwen3:1.7b', 'llama3:8b'] }),
    ).rejects.toBeInstanceOf(TestModelNotInstalledError);

    const releaseTest = lock.acquire('test');
    await expect(playground.send(INPUT)).rejects.toBeInstanceOf(
      LocalModelBusyError,
    );
    releaseTest();
    expect(calls).toHaveLength(0);
  });

  it('태그 생략(:latest)은 같은 모델로 본다', async () => {
    const { playground, done } = setup();
    await playground.send({
      ...INPUT,
      modelTags: ['gemma3:latest', 'qwen3:1.7b'],
    });
    await done();
  });

  it('취소하면 받은 데까지 cancelled로 돌려주고, 시작하지 않은 모델도 cancelled', async () => {
    const holder: { cancel?: () => void } = {};
    const { playground, chunks, done } = setup(async (request) => {
      request.onChunk('부분');
      holder.cancel?.();
      // 취소 뒤 온 조각은 보내지 않는다
      request.onChunk('늦은 조각');
      throw new DOMException('aborted', 'AbortError');
    });
    holder.cancel = () => playground.cancel('cmp-1');

    await playground.send(INPUT);
    await done();

    const results = chunks.filter((c) => c.done).map((c) => c.result!);
    expect(results.map((r) => [r.finishReason, r.content])).toEqual([
      ['cancelled', '부분'],
      ['cancelled', ''],
    ]);
    expect(chunks.some((c) => c.text === '늦은 조각')).toBe(false);
  });

  it('한 모델이 실패해도 다음 모델은 생성하고, 잘린 답은 length', async () => {
    let n = 0;
    const { playground, chunks, done } = setup(async () => {
      n += 1;
      if (n === 1) throw new OllamaError('OLLAMA_TIMEOUT', '무응답');
      return { ...RESULT, content: '긴 답', doneReason: 'length' };
    });

    await playground.send(INPUT);
    await done();

    const results = chunks.filter((c) => c.done).map((c) => c.result!);
    expect(results.map((r) => [r.finishReason, r.error])).toEqual([
      ['error', 'OLLAMA_TIMEOUT'],
      ['length', null],
    ]);
  });

  it('끝난 compareId 취소는 아무것도 하지 않는다', () => {
    const { playground } = setup();
    expect(() => playground.cancel('없는-id')).not.toThrow();
  });
});
