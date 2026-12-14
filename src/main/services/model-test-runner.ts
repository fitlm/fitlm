// F1-6 테스트 실행 오케스트레이션. Ollama 호출·문항 조회·결과 저장·Gemini 호출은 주입받아
// Electron·DB·네트워크 없이 테스트할 수 있게 한다.
//
// 방식(기능명세 F1-6)
// - 맞춤(custom): 챗봇 세션의 문제 요약으로 Gemini가 출제하고, 모델별 응답을 Gemini가 채점한다.
// - 기본(benchmark): 기준 데이터 문항을 앱이 정답과 비교한다.
// runId는 바로 돌려주고 출제는 백그라운드에서 한다. 출제가 실패하면 기본 테스트로 바꾸고 이유를 남긴다.
import { GeminiError } from '../adapters/gemini';
import {
  OllamaError,
  type OllamaGenerateRequest,
  type OllamaGenerateResult,
  type OllamaLoadRequest,
} from '../adapters/ollama';
import { log } from '../logger';
import type { LocalModelLock } from './local-model-lock';
import {
  generateCustomItems,
  gradeCustomResponses,
  type CustomTestItem,
  type GenerateJson,
} from './model-test-custom';
import { tokensPerSec } from './model-test-metrics';
import {
  buildTestPrompt,
  scoreResponse,
  selectTestItems,
  type TestItem,
} from './model-test-scoring';
import type {
  FallbackReason,
  TestItemId,
  TestItemResult,
  TestRunId,
  TestRunInput,
  TestRunMode,
  TestRunProgress,
  TestRunStatus,
} from '../../shared/ipc';

export type {
  TestItemResult,
  TestRunId,
  TestRunInput,
  TestRunProgress,
  TestRunStatus,
} from '../../shared/ipc';

export type FinishedTestRunStatus = Exclude<TestRunStatus, 'running'>;

export type ItemScoreUpdate = {
  itemId: TestItemId;
  score: number;
  judgeReason: string;
};

export type TestRunStore = {
  // sessionId가 가리키는 세션이 없으면 TestSessionNotFoundError를 던진다
  createRun: (run: {
    purpose: string;
    mode: TestRunMode;
    fallbackReason: FallbackReason | null;
    sessionId: number | null;
    modelTags: string[];
    itemIds: TestItemId[];
    startedAt: string;
  }) => Promise<TestRunId>;
  // 맞춤 출제가 끝났거나 실패해 기본 테스트로 바뀌었을 때 실행의 방식·문항을 고친다
  updateRunItems: (
    runId: TestRunId,
    update: {
      mode: TestRunMode;
      fallbackReason: FallbackReason | null;
      itemIds: TestItemId[];
    },
  ) => Promise<void>;
  saveItemResult: (runId: TestRunId, result: TestItemResult) => Promise<void>;
  // 맞춤 테스트 채점 결과를 이미 저장한 문항 결과에 붙인다
  saveItemScores: (
    runId: TestRunId,
    ollamaTag: string,
    scores: ItemScoreUpdate[],
  ) => Promise<void>;
  finishRun: (
    runId: TestRunId,
    status: FinishedTestRunStatus,
    finishedAt: string,
  ) => Promise<void>;
};

// 맞춤 테스트에 필요한 것. 주지 않으면 항상 기본 테스트다.
export type CustomTestDeps = {
  // 저장된 Gemini 키. 없으면 null(NO_KEY로 기본 테스트)
  loadKey: () => Promise<string | null>;
  // 챗봇 세션의 문제 요약. 세션이 없거나 요약이 없으면 null
  getProblemSummary: (sessionId: number) => string | null;
  generateJson: GenerateJson;
};

export type TestRunnerDeps = {
  listInstalledModels: () => Promise<string[]>;
  getTestItems: (purpose: string) => Promise<TestItem[]>;
  generate: (request: OllamaGenerateRequest) => Promise<OllamaGenerateResult>;
  // 모델마다 문항 전에 한 번 메모리에 올린다(예열). 로딩 시간이 첫 문항의 응답 시간과
  // 30초 제한에 섞이지 않게 하려는 것이다. 주지 않으면 예열하지 않는다.
  loadModel?: (request: OllamaLoadRequest) => Promise<void>;
  store: TestRunStore;
  onProgress: (progress: TestRunProgress) => void;
  custom?: CustomTestDeps;
  // 해결 대화(F5-4)와 같이 쓰는 로컬 모델 잠금. 실행하는 동안 잡고 있는다.
  localModelLock?: LocalModelLock;
  // 응답 시간 측정용 단조 시계(ms)와 시작·종료 시각용 시계. 테스트에서 고정한다.
  monotonicNow?: () => number;
  now?: () => Date;
};

export type StartedTestRun = {
  runId: TestRunId;
  // 시작할 때 정해진 방식. 맞춤 출제가 실패하면 실행 중에 benchmark로 바뀔 수 있다(F1-7 결과의 mode가 최종)
  mode: TestRunMode;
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

export class TestSessionNotFoundError extends Error {
  readonly code = 'SESSION_NOT_FOUND';

  constructor(readonly sessionId: number) {
    super(`sessionId=${sessionId}`);
    this.name = 'TestSessionNotFoundError';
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

type ValidatedInput = {
  modelTags: string[];
  purpose: string;
  itemCount: number;
  requestedMode: NonNullable<TestRunInput['mode']>;
  sessionId: number | null;
};

function validateInput(input: TestRunInput): ValidatedInput {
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
  const sessionId = input.sessionId ?? null;
  if (sessionId !== null && (!Number.isInteger(sessionId) || sessionId < 1)) {
    throw new TestRunInputError(`sessionId는 1 이상의 정수: ${sessionId}`);
  }
  return {
    modelTags,
    purpose,
    itemCount,
    requestedMode: input.mode ?? 'auto',
    sessionId,
  };
}

type Plan =
  | { mode: 'benchmark'; fallbackReason: FallbackReason | null }
  | { mode: 'custom'; apiKey: string; problemSummary: string };

// 실행 단위 문항. 기본·맞춤 문항을 같은 반복문으로 돌린다.
type RunItem = {
  mode: TestRunMode;
  id: TestItemId;
  question: string;
  prompt: string;
  // 기본 테스트는 바로 채점하고, 맞춤 테스트는 모델별 응답이 다 모인 뒤 Gemini가 채점한다
  grade: (
    response: string,
  ) => Pick<TestItemResult, 'isCorrect' | 'answer' | 'score'>;
};

function benchmarkRunItem(item: TestItem): RunItem {
  return {
    mode: 'benchmark',
    id: item.id,
    question: item.question,
    prompt: buildTestPrompt(item),
    grade: (response) => {
      const result = scoreResponse(item, response);
      return {
        isCorrect: result.isCorrect,
        answer: result.answer,
        // 기본 테스트는 정답 10·오답 0으로 맞춤 테스트와 같은 칸에 보여 준다(F1-7)
        score: result.isCorrect ? 10 : 0,
      };
    },
  };
}

function customRunItem(item: CustomTestItem): RunItem {
  return {
    mode: 'custom',
    id: item.id,
    question: item.question,
    // 사용자 문제와 비슷한 실제 작업이라 형식 지시 없이 질문만 보낸다
    prompt: item.question,
    grade: () => ({ isCorrect: null, answer: null, score: null }),
  };
}

export class TestRunner {
  private active: {
    runId: TestRunId;
    controller: AbortController;
    releaseLock: () => void;
  } | null = null;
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

  // 두 모델을 동시에 올리면 메모리가 부족하고 속도 측정도 섞이므로 한 번에 하나만 실행한다(명세 12장).
  async start(rawInput: TestRunInput): Promise<StartedTestRun> {
    if (this.active) throw new TestRunInProgressError(this.active.runId);
    if (this.starting) throw new TestRunInProgressError(null);
    const input = validateInput(rawInput);
    // 해결 대화가 생성 중이면 LOCAL_MODEL_BUSY. 시작에 실패하면 아래 finally에서 푼다
    const releaseLock =
      this.deps.localModelLock?.acquire('test', input.modelTags) ?? (() => {});
    let started = false;
    this.starting = true;
    try {
      const installed = new Set(
        (await this.deps.listInstalledModels()).map(normalizeOllamaTag),
      );
      const missing = input.modelTags.filter(
        (tag) => !installed.has(normalizeOllamaTag(tag)),
      );
      if (missing.length > 0) throw new TestModelNotInstalledError(missing);

      // 맞춤 출제가 실패하면 기본 테스트로 바꾸므로 맞춤 테스트여도 미리 골라 둔다.
      const benchmarkItems = selectTestItems(
        await this.deps.getTestItems(input.purpose),
        input.purpose,
        input.itemCount,
      );
      const plan = await this.plan(input);
      if (plan.mode === 'benchmark' && benchmarkItems.length === 0) {
        throw new TestRunInputError(`문항이 없는 목적: ${input.purpose}`);
      }

      const runId = await this.deps.store.createRun({
        purpose: input.purpose,
        mode: plan.mode,
        fallbackReason: plan.mode === 'benchmark' ? plan.fallbackReason : null,
        sessionId: input.sessionId,
        modelTags: input.modelTags,
        // 맞춤 문항은 출제가 끝난 뒤 채운다(docs/db-schema.md 6.8)
        itemIds:
          plan.mode === 'benchmark'
            ? benchmarkItems.map((item) => item.id)
            : [],
        startedAt: this.now().toISOString(),
      });
      const controller = new AbortController();
      this.active = { runId, controller, releaseLock };
      started = true;
      const finished = this.execute(
        runId,
        input,
        plan,
        benchmarkItems,
        controller,
      );
      return { runId, mode: plan.mode, finished };
    } finally {
      this.starting = false;
      if (!started) releaseLock();
    }
  }

  // 실행 중인 runId면 취소하고 true. 이미 끝났거나 모르는 runId면 false.
  cancel(runId: TestRunId): boolean {
    if (!this.active || this.active.runId !== runId) return false;
    this.active.controller.abort();
    return true;
  }

  // 맞춤 테스트는 Gemini 키와 챗봇 세션의 문제 요약이 있을 때만 한다(F1-6 표).
  // 요약이 없어 기본 테스트로 정하는 것은 실패가 아니므로 fallbackReason을 남기지 않는다.
  private async plan(input: ValidatedInput): Promise<Plan> {
    const benchmark = (fallbackReason: FallbackReason | null = null): Plan => ({
      mode: 'benchmark',
      fallbackReason,
    });
    if (input.requestedMode === 'benchmark') return benchmark();

    const custom = this.deps.custom;
    const problemSummary =
      custom && input.sessionId !== null
        ? custom.getProblemSummary(input.sessionId)
        : null;
    if (!custom || !problemSummary) {
      if (input.requestedMode === 'custom') {
        throw new TestRunInputError(
          '맞춤 테스트에는 문제 요약이 있는 챗봇 세션(sessionId)이 필요합니다',
        );
      }
      return benchmark();
    }
    const apiKey = await custom.loadKey();
    if (!apiKey) return benchmark('NO_KEY');
    return { mode: 'custom', apiKey, problemSummary };
  }

  private async execute(
    runId: TestRunId,
    input: ValidatedInput,
    plan: Plan,
    benchmarkItems: TestItem[],
    controller: AbortController,
  ): Promise<FinishedTestRunStatus> {
    let status: FinishedTestRunStatus;
    try {
      status = await this.runPlan(
        runId,
        input,
        plan,
        benchmarkItems,
        controller.signal,
      );
    } catch (e) {
      log.error(`테스트 실행 실패 runId=${runId}`, e);
      status = 'failed';
    }
    try {
      await this.deps.store.finishRun(runId, status, this.now().toISOString());
    } catch (e) {
      log.error(`테스트 종료 기록 실패 runId=${runId}`, e);
    } finally {
      this.active?.releaseLock();
      this.active = null;
    }
    return status;
  }

  private async runPlan(
    runId: TestRunId,
    input: ValidatedInput,
    plan: Plan,
    benchmarkItems: TestItem[],
    signal: AbortSignal,
  ): Promise<FinishedTestRunStatus> {
    if (plan.mode === 'benchmark') {
      return this.runAll(
        runId,
        input.modelTags,
        benchmarkItems.map(benchmarkRunItem),
        null,
        signal,
      );
    }

    const generateJson = this.deps.custom?.generateJson;
    if (!generateJson) throw new Error('맞춤 테스트 의존성이 없음');
    let customItems: CustomTestItem[];
    try {
      customItems = await generateCustomItems(generateJson, {
        apiKey: plan.apiKey,
        purpose: input.purpose,
        problemSummary: plan.problemSummary,
        itemCount: input.itemCount,
        signal,
      });
    } catch (e) {
      if (signal.aborted) return 'cancelled';
      if (!(e instanceof GeminiError)) throw e;
      // 출제 실패: 같은 사유로 기본 테스트로 바꿔 계속한다(F1-6 처리 순서 1)
      log.warn(`맞춤 출제 실패 runId=${runId} reason=${e.reason}`);
      if (benchmarkItems.length === 0) {
        throw new Error(`맞춤 출제 실패(${e.reason})이고 기본 문항도 없음`);
      }
      await this.deps.store.updateRunItems(runId, {
        mode: 'benchmark',
        fallbackReason: e.reason,
        itemIds: benchmarkItems.map((item) => item.id),
      });
      return this.runAll(
        runId,
        input.modelTags,
        benchmarkItems.map(benchmarkRunItem),
        null,
        signal,
      );
    }

    await this.deps.store.updateRunItems(runId, {
      mode: 'custom',
      fallbackReason: null,
      itemIds: customItems.map((item) => item.id),
    });
    return this.runAll(
      runId,
      input.modelTags,
      customItems.map(customRunItem),
      { apiKey: plan.apiKey, items: customItems, generateJson },
      signal,
    );
  }

  private async runAll(
    runId: TestRunId,
    modelTags: string[],
    items: RunItem[],
    grading: {
      apiKey: string;
      items: CustomTestItem[];
      generateJson: GenerateJson;
    } | null,
    signal: AbortSignal,
  ): Promise<FinishedTestRunStatus> {
    for (const ollamaTag of modelTags) {
      if (signal.aborted) return 'cancelled';
      if ((await this.warmUp(ollamaTag, signal)) === 'cancelled') {
        return 'cancelled';
      }
      let done = 0;
      const answered: { itemId: TestItemId; responseText: string }[] = [];
      for (const item of items) {
        if (signal.aborted) return 'cancelled';
        const result = await this.runItem(ollamaTag, item, signal);
        if (result === 'cancelled') return 'cancelled';
        await this.deps.store.saveItemResult(runId, result);
        if (result.responseText !== null) {
          answered.push({
            itemId: result.itemId,
            responseText: result.responseText,
          });
        }
        done += 1;
        this.deps.onProgress({ runId, ollamaTag, done, total: items.length });
      }
      if (grading && answered.length > 0) {
        const graded = await this.gradeModel(
          runId,
          ollamaTag,
          answered,
          grading,
          signal,
        );
        if (graded === 'cancelled') return 'cancelled';
      }
    }
    return 'done';
  }

  // 채점이 실패해도 속도 결과는 유지하고 그 모델의 점수만 null로 둔다(F1-6 처리 순서 5).
  private async gradeModel(
    runId: TestRunId,
    ollamaTag: string,
    responses: { itemId: TestItemId; responseText: string }[],
    grading: {
      apiKey: string;
      items: CustomTestItem[];
      generateJson: GenerateJson;
    },
    signal: AbortSignal,
  ): Promise<'done' | 'cancelled'> {
    try {
      const grades = await gradeCustomResponses(grading.generateJson, {
        apiKey: grading.apiKey,
        items: grading.items,
        responses,
        signal,
      });
      // 항목별 점수(criteria)는 2차 추가분 마이그레이션(db-schema 6.9)에서 저장한다. 지금은 평균(score)과 이유만 남긴다.
      await this.deps.store.saveItemScores(
        runId,
        ollamaTag,
        grades.map((g) => ({
          itemId: g.itemId,
          score: g.score,
          judgeReason: g.reason,
        })),
      );
    } catch (e) {
      if (signal.aborted) return 'cancelled';
      if (!(e instanceof GeminiError)) throw e;
      log.warn(`맞춤 채점 실패 runId=${runId} reason=${e.reason}`);
    }
    return 'done';
  }

  // 예열이 시간 초과여도 실행은 이어 간다. 문항마다 30초 제한으로 다시 판단하면 되기 때문이다.
  // 연결 실패(OLLAMA_UNAVAILABLE)는 문항도 모두 실패하므로 문항과 같이 실행 전체를 실패로 끝낸다.
  private async warmUp(
    ollamaTag: string,
    signal: AbortSignal,
  ): Promise<'done' | 'cancelled'> {
    if (!this.deps.loadModel) return 'done';
    try {
      await this.deps.loadModel({ model: ollamaTag, signal });
    } catch (e) {
      if (signal.aborted) return 'cancelled';
      if (!(e instanceof OllamaError) || e.code !== 'OLLAMA_TIMEOUT') throw e;
      log.warn(`모델 예열 시간 초과 model=${ollamaTag}`);
    }
    return 'done';
  }

  private async runItem(
    ollamaTag: string,
    item: RunItem,
    signal: AbortSignal,
  ): Promise<TestItemResult | 'cancelled'> {
    const startedAt = this.monotonicNow();
    try {
      const res = await this.deps.generate({
        model: ollamaTag,
        prompt: item.prompt,
        signal,
      });
      const latencyMs = Math.round(this.monotonicNow() - startedAt);
      return {
        itemId: item.id,
        question: item.question,
        ollamaTag,
        ...item.grade(res.response),
        judgeReason: null,
        latencyMs,
        tokensPerSec: tokensPerSec(res.evalCount, res.evalDurationNs),
        responseText: res.response,
        error: null,
        // 길이 제한으로 끊긴 답(F5-6 "잘림")
        finishReason: res.doneReason === 'length' ? 'length' : 'stop',
      };
    } catch (e) {
      if (signal.aborted) return 'cancelled';
      // 30초 무응답은 해당 문항만 실패 처리한다(명세 11장).
      // 연결 끊김 등 OLLAMA_UNAVAILABLE은 남은 문항도 실패하므로 실행 전체를 실패로 끝낸다.
      if (e instanceof OllamaError && e.code === 'OLLAMA_TIMEOUT') {
        return {
          itemId: item.id,
          question: item.question,
          ollamaTag,
          // 기본 테스트는 오답으로 total에 넣지만 점수가 없어 avgScore에서는 빠진다.
          // 맞춤 테스트는 정답 여부를 쓰지 않으므로 null
          isCorrect: item.mode === 'benchmark' ? false : null,
          answer: null,
          score: null,
          judgeReason: null,
          latencyMs: null,
          tokensPerSec: null,
          responseText: null,
          error: 'OLLAMA_TIMEOUT',
          finishReason: 'error',
        };
      }
      throw e;
    }
  }
}
