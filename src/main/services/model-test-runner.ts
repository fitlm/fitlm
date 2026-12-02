// F1-6 테스트 실행 오케스트레이션. Ollama 호출·문항 조회·결과 저장은 주입받아
// Electron·DB 없이 테스트할 수 있게 한다. IPC 연결은 DB 계층이 생긴 뒤 한다.
import {
  OllamaError,
  type OllamaGenerateRequest,
  type OllamaGenerateResult,
} from '../adapters/ollama';
import { log } from '../logger';
import { tokensPerSec } from './model-test-metrics';
import {
  buildTestPrompt,
  scoreResponse,
  selectTestItems,
  type TestItem,
  type TestItemId,
} from './model-test-scoring';

export type TestRunId = number | string;
export type TestRunStatus = 'running' | 'done' | 'cancelled' | 'failed';
export type FinishedTestRunStatus = Exclude<TestRunStatus, 'running'>;

export type TestRunInput = {
  modelTags: string[];
  purpose: string;
  itemCount?: number;
};

export type TestItemResult = {
  itemId: TestItemId;
  ollamaTag: string;
  isCorrect: boolean;
  answer: string | null;
  // 타임아웃으로 응답을 받지 못하면 null
  latencyMs: number | null;
  tokensPerSec: number | null;
  responseText: string | null;
  error: 'OLLAMA_TIMEOUT' | null;
};

export type TestRunProgress = {
  runId: TestRunId;
  ollamaTag: string;
  // 모델별 진행 문항 수
  done: number;
  total: number;
};

export type TestRunStore = {
  createRun: (run: {
    purpose: string;
    modelTags: string[];
    itemIds: TestItemId[];
    startedAt: string;
  }) => Promise<TestRunId>;
  saveItemResult: (runId: TestRunId, result: TestItemResult) => Promise<void>;
  finishRun: (
    runId: TestRunId,
    status: FinishedTestRunStatus,
    finishedAt: string,
  ) => Promise<void>;
};

export type TestRunnerDeps = {
  listInstalledModels: () => Promise<string[]>;
  getTestItems: (purpose: string) => Promise<TestItem[]>;
  generate: (request: OllamaGenerateRequest) => Promise<OllamaGenerateResult>;
  store: TestRunStore;
  onProgress: (progress: TestRunProgress) => void;
  // 응답 시간 측정용 단조 시계(ms)와 시작·종료 시각용 시계. 테스트에서 고정한다.
  monotonicNow?: () => number;
  now?: () => Date;
};

export type StartedTestRun = {
  runId: TestRunId;
  // 백그라운드 실행이 끝나면 최종 상태로 resolve된다. reject되지 않는다.
  finished: Promise<FinishedTestRunStatus>;
};

export class TestRunInputError extends Error {
  readonly code = 'VALIDATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'TestRunInputError';
  }
}

export class TestModelNotInstalledError extends Error {
  readonly code = 'TEST_MODEL_NOT_INSTALLED';

  constructor(readonly missingTags: string[]) {
    super(`설치되지 않은 모델: ${missingTags.join(', ')}`);
    this.name = 'TestModelNotInstalledError';
  }
}

export class TestRunInProgressError extends Error {
  readonly code = 'TEST_RUN_IN_PROGRESS';

  // 시작 준비 중(runId 발급 전)이면 null
  constructor(readonly activeRunId: TestRunId | null) {
    super(`이미 실행 중인 테스트가 있음: runId=${activeRunId ?? '준비 중'}`);
    this.name = 'TestRunInProgressError';
  }
}

// Ollama는 태그를 생략하면 latest로 본다. "llama3.1"과 "llama3.1:latest"를 같은 모델로 맞춘다.
export function normalizeOllamaTag(tag: string): string {
  const trimmed = tag.trim();
  const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return name.includes(':') ? trimmed : `${trimmed}:latest`;
}

function validateInput(input: TestRunInput): Required<TestRunInput> {
  const modelTags = [
    ...new Set(input.modelTags.map((t) => t.trim()).filter((t) => t)),
  ];
  if (modelTags.length === 0) {
    throw new TestRunInputError('modelTags가 비어 있음');
  }
  const purpose = input.purpose.trim();
  if (!purpose) throw new TestRunInputError('purpose가 비어 있음');
  const itemCount = input.itemCount ?? 10;
  if (!Number.isInteger(itemCount) || itemCount < 1) {
    throw new TestRunInputError(`itemCount는 1 이상의 정수: ${itemCount}`);
  }
  return { modelTags, purpose, itemCount };
}

export class TestRunner {
  private active: { runId: TestRunId; controller: AbortController } | null =
    null;
  // 사전 확인(await) 중에 두 번째 요청이 끼어드는 것을 막는다.
  private starting = false;
  private readonly monotonicNow: () => number;
  private readonly now: () => Date;

  constructor(private readonly deps: TestRunnerDeps) {
    this.monotonicNow = deps.monotonicNow ?? (() => performance.now());
    this.now = deps.now ?? (() => new Date());
  }

  get activeRunId(): TestRunId | null {
    return this.active?.runId ?? null;
  }

  // 두 모델을 동시에 올리면 메모리가 부족하고 속도 측정도 섞이므로 한 번에 하나만 실행한다(명세 10장).
  async start(rawInput: TestRunInput): Promise<StartedTestRun> {
    if (this.active) throw new TestRunInProgressError(this.active.runId);
    if (this.starting) throw new TestRunInProgressError(null);
    this.starting = true;
    try {
      const input = validateInput(rawInput);

      const installed = new Set(
        (await this.deps.listInstalledModels()).map(normalizeOllamaTag),
      );
      const missing = input.modelTags.filter(
        (tag) => !installed.has(normalizeOllamaTag(tag)),
      );
      if (missing.length > 0) throw new TestModelNotInstalledError(missing);

      const items = selectTestItems(
        await this.deps.getTestItems(input.purpose),
        input.purpose,
        input.itemCount,
      );
      if (items.length === 0) {
        throw new TestRunInputError(`문항이 없는 목적: ${input.purpose}`);
      }

      const runId = await this.deps.store.createRun({
        purpose: input.purpose,
        modelTags: input.modelTags,
        itemIds: items.map((item) => item.id),
        startedAt: this.now().toISOString(),
      });
      const controller = new AbortController();
      this.active = { runId, controller };
      const finished = this.execute(runId, input.modelTags, items, controller);
      return { runId, finished };
    } finally {
      this.starting = false;
    }
  }

  // 실행 중인 runId면 취소하고 true. 이미 끝났거나 모르는 runId면 false.
  cancel(runId: TestRunId): boolean {
    if (!this.active || this.active.runId !== runId) return false;
    this.active.controller.abort();
    return true;
  }

  private async execute(
    runId: TestRunId,
    modelTags: string[],
    items: TestItem[],
    controller: AbortController,
  ): Promise<FinishedTestRunStatus> {
    let status: FinishedTestRunStatus;
    try {
      status = await this.runAll(runId, modelTags, items, controller.signal);
    } catch (e) {
      log.error(`테스트 실행 실패 runId=${runId}`, e);
      status = 'failed';
    }
    try {
      await this.deps.store.finishRun(runId, status, this.now().toISOString());
    } catch (e) {
      log.error(`테스트 종료 기록 실패 runId=${runId}`, e);
    } finally {
      this.active = null;
    }
    return status;
  }

  private async runAll(
    runId: TestRunId,
    modelTags: string[],
    items: TestItem[],
    signal: AbortSignal,
  ): Promise<FinishedTestRunStatus> {
    for (const ollamaTag of modelTags) {
      let done = 0;
      for (const item of items) {
        if (signal.aborted) return 'cancelled';
        const result = await this.runItem(ollamaTag, item, signal);
        if (result === 'cancelled') return 'cancelled';
        await this.deps.store.saveItemResult(runId, result);
        done += 1;
        this.deps.onProgress({ runId, ollamaTag, done, total: items.length });
      }
    }
    return 'done';
  }

  private async runItem(
    ollamaTag: string,
    item: TestItem,
    signal: AbortSignal,
  ): Promise<TestItemResult | 'cancelled'> {
    const startedAt = this.monotonicNow();
    try {
      const res = await this.deps.generate({
        model: ollamaTag,
        prompt: buildTestPrompt(item),
        signal,
      });
      const latencyMs = Math.round(this.monotonicNow() - startedAt);
      const score = scoreResponse(item, res.response);
      return {
        itemId: item.id,
        ollamaTag,
        isCorrect: score.isCorrect,
        answer: score.answer,
        latencyMs,
        tokensPerSec: tokensPerSec(res.evalCount, res.evalDurationNs),
        responseText: res.response,
        error: null,
      };
    } catch (e) {
      if (signal.aborted) return 'cancelled';
      // 30초 무응답은 해당 문항만 실패 처리한다(명세 9장).
      // 연결 끊김 등 OLLAMA_UNAVAILABLE은 남은 문항도 실패하므로 실행 전체를 실패로 끝낸다.
      if (e instanceof OllamaError && e.code === 'OLLAMA_TIMEOUT') {
        return {
          itemId: item.id,
          ollamaTag,
          isCorrect: false,
          answer: null,
          latencyMs: null,
          tokensPerSec: null,
          responseText: null,
          error: 'OLLAMA_TIMEOUT',
        };
      }
      throw e;
    }
  }
}
