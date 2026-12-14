import { beforeEach, describe, expect, it } from 'vitest';
import {
  createChatSessionRepository,
  type ChatSessionRepository,
} from '../db/chat-session-repository';
import { IN_MEMORY, openUserDb } from '../db/connection';
import { createDecisionRepository } from '../db/decision-repository';
import { createRecommendationRepository } from '../db/recommendation-repository';
import { createTestRunRepository } from '../db/test-run-repository';
import type {
  ChatCompareProgress,
  HardwareInput,
  RecommendationCandidate,
  RecommendationResponse,
  TestRunInput,
} from '../../shared/ipc';
import {
  ChatCompareInputError,
  ChatCompareService,
  DiskSpaceInsufficientError,
  recordDecision,
  type ChatCompareDeps,
} from './chat-compare';
import {
  ChatBusyError,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
} from './chat-service';
import type { FinishedTestRunStatus } from './model-test-runner';
import type { PullJobOutcome } from './pull-manager';
import type { RecommendRequest } from './recommend-create';

const NOW = new Date('2026-12-06T00:00:00.000Z');
const HARDWARE: HardwareInput = {
  availableBytes: 16e9,
  bandwidthBytesPerSec: null,
};

function candidate(ollamaTag: string): RecommendationCandidate {
  return {
    modelId: ollamaTag.replace(/[:.]/g, '-'),
    origin: 'catalog',
    model: ollamaTag,
    quantization: 'Q4_K_M',
    requiredBytes: 6e9,
    usagePct: 50,
    status: 'ok',
    languages: ['ko'],
    score: null,
    ollamaTag,
    reason: null,
  };
}

// recommendationId는 beforeEach에서 실제로 저장한 값으로 바꾼다(카드·세션 id는 외래 키다)
const RECOMMENDATION: RecommendationResponse = {
  recommendationId: 0,
  source: 'gemini',
  fallbackReason: null,
  summary: '요약에 맞는 후보',
  candidates: [candidate('qwen3:8b'), candidate('gemma4:e4b')],
};

const READY_INTAKE = {
  ready: true,
  title: '회의록 요약',
  purpose: 'general',
  language: 'ko',
  contextLength: 8192,
  problemSummary: '한국어 회의록을 세 줄로 요약',
};

// 끝나는 시점을 테스트가 정하는 Promise
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('ChatCompareService', () => {
  let repo: ChatSessionRepository;
  let progress: ChatCompareProgress[];
  let requests: RecommendRequest[];
  let pulls: string[];
  let pullSessionIds: (number | undefined)[];
  let pullCancels: string[];
  let runs: TestRunInput[];
  let runCancels: number[];
  let diskChecks: number[];
  let recommendation: RecommendationResponse;
  let runId: number;
  let decisionId: number;

  beforeEach(async () => {
    const db = await openUserDb(IN_MEMORY);
    repo = createChatSessionRepository(db);
    const recommendationId = createRecommendationRepository(
      db,
    ).saveRecommendation({
      purpose: 'general',
      language: 'ko',
      contextLength: 8192,
      problemSummary: null,
      expandCandidates: true,
      limit: 5,
      hardware: HARDWARE,
      source: 'gemini',
      fallbackReason: null,
      summary: RECOMMENDATION.summary,
      candidates: RECOMMENDATION.candidates,
      createdAt: NOW.toISOString(),
    });
    recommendation = { ...RECOMMENDATION, recommendationId };
    runId = await createTestRunRepository(db).createRun({
      purpose: 'general',
      mode: 'custom',
      fallbackReason: null,
      sessionId: null,
      modelTags: ['qwen3:8b'],
      itemIds: [],
      startedAt: NOW.toISOString(),
    });
    decisionId = createDecisionRepository(db).saveDecision({
      recommendationId,
      runId,
      source: 'rule',
      fallbackReason: 'NO_KEY',
      reason: '점수가 높음',
      chosenOllamaTag: 'qwen3:8b',
      chosenModelId: null,
      ranking: [],
      createdAt: NOW.toISOString(),
    });
    progress = [];
    requests = [];
    pulls = [];
    pullSessionIds = [];
    pullCancels = [];
    runs = [];
    runCancels = [];
    diskChecks = [];
  });

  function service(
    overrides: Partial<ChatCompareDeps> & {
      installed?: string[];
      pullOutcome?: () => Promise<PullJobOutcome>;
      finished?: () => Promise<FinishedTestRunStatus>;
    } = {},
  ) {
    const { installed, pullOutcome, finished, ...rest } = overrides;
    let pullCount = 0;
    return new ChatCompareService({
      repo,
      createRecommendation: async (request) => {
        requests.push(request);
        return recommendation;
      },
      getStoredHardware: () => HARDWARE,
      getRecommendation: (id) =>
        id === recommendation.recommendationId ? recommendation : null,
      listInstalledModels: async () => installed ?? [],
      getFileSizeBytes: async (tag) => (tag === 'qwen3:8b' ? 5e9 : 3e9),
      checkDiskSpace: async (bytes) => {
        diskChecks.push(bytes);
        return { sufficient: true, availableBytes: 100e9 };
      },
      pull: {
        startPull: (tag, _onProgress, options) => {
          pulls.push(tag);
          pullSessionIds.push(options?.sessionId);
          const jobId = `pull-${++pullCount}`;
          return {
            jobId,
            ollamaTag: tag,
            completion: pullOutcome
              ? pullOutcome()
              : Promise.resolve({ status: 'completed', jobId, ollamaTag: tag }),
          };
        },
        cancel: (jobId) => {
          pullCancels.push(jobId);
          return true;
        },
      },
      runner: {
        start: async (input) => {
          runs.push(input);
          return {
            runId,
            mode: 'custom',
            finished: finished ? finished() : Promise.resolve('done'),
          };
        },
        cancel: (runId) => {
          runCancels.push(runId);
          return true;
        },
      },
      onPullProgress: () => {},
      onProgress: (p) => progress.push(p),
      generateJobId: () => 'job-1',
      now: () => NOW,
      ...rest,
    });
  }

  function consultSession(intake: typeof READY_INTAKE | null = READY_INTAKE) {
    const id = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: NOW.toISOString(),
    });
    if (intake) {
      repo.updateSession(
        id,
        { intake, problemSummary: intake.problemSummary },
        NOW.toISOString(),
      );
    }
    return id;
  }

  async function compareSession(chat = service()) {
    const id = consultSession();
    await chat.recommend({ sessionId: id });
    return id;
  }

  describe('recommend', () => {
    it('예전에 작게 저장된 문맥 길이는 8192로 올려 추천을 부른다', async () => {
      const chat = service();
      const id = consultSession({ ...READY_INTAKE, contextLength: 3000 });

      await chat.recommend({ sessionId: id });

      expect(requests[0]).toMatchObject({ contextLength: 8192 });
    });

    it('intake로 F1-3을 부르고 비교 단계로 넘어가며 추천 카드를 남긴다', async () => {
      const chat = service();
      const id = consultSession();

      await expect(chat.recommend({ sessionId: id, limit: 3 })).resolves.toBe(
        recommendation,
      );

      expect(requests).toEqual([
        {
          purpose: 'general',
          language: 'ko',
          contextLength: 8192,
          limit: 3,
          hardware: HARDWARE,
          problemSummary: '한국어 회의록을 세 줄로 요약',
          // 챗봇 추천은 Hugging Face 후보 넓히기를 쓴다(CHAT_EXPAND_CANDIDATES)
          expandCandidates: true,
        },
      ]);
      const session = repo.getSession(id);
      expect(session).toMatchObject({
        stage: 'compare',
        recommendationId: recommendation.recommendationId,
      });
      expect(session?.messages).toMatchObject([
        {
          role: 'assistant',
          kind: 'recommendation',
          stage: 'compare',
          content: JSON.stringify({
            recommendationId: recommendation.recommendationId,
          }),
          provider: null,
        },
      ]);
    });

    it('hardware를 주면 저장된 사양보다 먼저 쓰고, 둘 다 없으면 VALIDATION_ERROR', async () => {
      const own: HardwareInput = {
        availableBytes: 8e9,
        bandwidthBytesPerSec: 1,
      };
      const id = consultSession();

      await service().recommend({ sessionId: id, hardware: own });
      expect(requests[0]?.hardware).toBe(own);

      await expect(
        service({ getStoredHardware: () => null }).recommend({ sessionId: id }),
      ).rejects.toBeInstanceOf(ChatCompareInputError);
    });

    it('상담이 끝나지 않았거나 해결 단계면 CHAT_STAGE_INVALID', async () => {
      const chat = service();
      const notReady = consultSession(null);
      const solving = repo.createSession({
        stage: 'solve',
        chosenOllamaTag: 'qwen3:8b',
        createdAt: NOW.toISOString(),
      });

      await expect(
        chat.recommend({ sessionId: notReady }),
      ).rejects.toBeInstanceOf(ChatStageInvalidError);
      await expect(
        chat.recommend({ sessionId: solving }),
      ).rejects.toBeInstanceOf(ChatStageInvalidError);
      await expect(chat.recommend({ sessionId: 99 })).rejects.toBeInstanceOf(
        ChatSessionNotFoundError,
      );
    });

    it('비교 단계에서 다시 부르면 새 추천 카드를 하나 더 남긴다', async () => {
      const chat = service();
      const id = await compareSession(chat);

      await chat.recommend({ sessionId: id });

      expect(
        repo
          .getSession(id)
          ?.messages.filter((m) => m.kind === 'recommendation'),
      ).toHaveLength(2);
    });
  });

  describe('startCompare', () => {
    it('없는 모델만 순서대로 받고 테스트한 뒤 done', async () => {
      const chat = service({ installed: ['gemma4:e4b'] });
      const id = await compareSession(chat);

      const started = await chat.startCompare({
        sessionId: id,
        ollamaTags: ['qwen3:8b', 'gemma4:e4b'],
      });
      await started.done;

      expect(started.jobId).toBe('job-1');
      expect(diskChecks).toEqual([5e9]);
      expect(pulls).toEqual(['qwen3:8b']);
      // 받은 모델에 세션 표시를 남기도록 세션 id를 함께 넘긴다(F4-4 후처리)
      expect(pullSessionIds).toEqual([id]);
      expect(runs).toEqual([
        {
          modelTags: ['qwen3:8b', 'gemma4:e4b'],
          purpose: 'general',
          mode: 'auto',
          sessionId: id,
        },
      ]);
      expect(progress.map((p) => [p.step, p.runId])).toEqual([
        ['pull', undefined],
        ['test', runId],
        ['done', runId],
      ]);
      const session = repo.getSession(id);
      expect(session?.runId).toBe(runId);
      expect(session?.messages.at(-1)).toMatchObject({
        kind: 'compare',
        content: JSON.stringify({ runId }),
      });
    });

    it('모두 설치돼 있으면 받지 않고 디스크도 확인하지 않는다', async () => {
      const chat = service({ installed: ['qwen3:8b'] });
      const id = await compareSession(chat);

      await (
        await chat.startCompare({ sessionId: id, ollamaTags: ['qwen3:8b'] })
      ).done;

      expect(pulls).toEqual([]);
      expect(diskChecks).toEqual([]);
      expect(progress.map((p) => p.step)).toEqual(['test', 'done']);
    });

    it('두 모델 크기의 합이 디스크보다 크면 아무것도 시작하지 않는다', async () => {
      const chat = service({
        checkDiskSpace: async (bytes) => {
          diskChecks.push(bytes);
          return { sufficient: false, availableBytes: 1e9 };
        },
      });
      const id = await compareSession(chat);

      await expect(
        chat.startCompare({
          sessionId: id,
          ollamaTags: ['qwen3:8b', 'gemma4:e4b'],
        }),
      ).rejects.toBeInstanceOf(DiskSpaceInsufficientError);
      expect(diskChecks).toEqual([8e9]);
      expect(pulls).toEqual([]);
      expect(runs).toEqual([]);
    });

    it('후보 밖이거나 같은 모델을 두 번 고르면 VALIDATION_ERROR', async () => {
      const chat = service();
      const id = await compareSession(chat);

      await expect(
        chat.startCompare({ sessionId: id, ollamaTags: ['phi4:14b'] }),
      ).rejects.toBeInstanceOf(ChatCompareInputError);
      await expect(
        chat.startCompare({
          sessionId: id,
          ollamaTags: ['qwen3:8b', 'qwen3:8b'],
        }),
      ).rejects.toBeInstanceOf(ChatCompareInputError);
    });

    it('추천을 받기 전이면 CHAT_STAGE_INVALID', async () => {
      await expect(
        service().startCompare({
          sessionId: consultSession(),
          ollamaTags: ['qwen3:8b'],
        }),
      ).rejects.toBeInstanceOf(ChatStageInvalidError);
    });

    it('비교가 진행 중이면 다른 세션도 CHAT_BUSY', async () => {
      const finish = deferred<FinishedTestRunStatus>();
      const chat = service({
        installed: ['qwen3:8b'],
        finished: () => finish.promise,
      });
      const first = await compareSession(chat);
      const second = await compareSession(chat);

      const started = await chat.startCompare({
        sessionId: first,
        ollamaTags: ['qwen3:8b'],
      });
      await expect(
        chat.startCompare({ sessionId: second, ollamaTags: ['qwen3:8b'] }),
      ).rejects.toBeInstanceOf(ChatBusyError);
      await expect(chat.recommend({ sessionId: first })).rejects.toBeInstanceOf(
        ChatBusyError,
      );

      finish.resolve('done');
      await started.done;
    });

    it('받는 중에 취소하면 받기를 멈추고 테스트하지 않는다', async () => {
      const pull = deferred<PullJobOutcome>();
      const chat = service({ pullOutcome: () => pull.promise });
      const id = await compareSession(chat);

      const started = await chat.startCompare({
        sessionId: id,
        ollamaTags: ['qwen3:8b'],
      });
      expect(chat.cancelCompare('job-1')).toBe(true);
      pull.resolve({
        status: 'cancelled',
        jobId: 'pull-1',
        ollamaTag: 'qwen3:8b',
      });
      await started.done;

      expect(pullCancels).toEqual(['pull-1']);
      expect(runs).toEqual([]);
      expect(progress.map((p) => p.step)).toEqual(['pull', 'cancelled']);
      expect(chat.cancelCompare('job-1')).toBe(false);
    });

    it('테스트 중에 취소하면 테스트를 멈추고 cancelled', async () => {
      const finish = deferred<FinishedTestRunStatus>();
      const chat = service({
        installed: ['qwen3:8b'],
        finished: () => finish.promise,
      });
      const id = await compareSession(chat);

      const started = await chat.startCompare({
        sessionId: id,
        ollamaTags: ['qwen3:8b'],
      });
      await flush();
      chat.cancelCompare('job-1');
      finish.resolve('cancelled');
      await started.done;

      expect(runCancels).toEqual([runId]);
      expect(progress.at(-1)).toMatchObject({ step: 'cancelled', runId });
    });

    it('받기가 실패하면 failed', async () => {
      const chat = service({
        pullOutcome: async () => {
          throw new Error('pull 실패');
        },
      });
      const id = await compareSession(chat);

      await (
        await chat.startCompare({ sessionId: id, ollamaTags: ['qwen3:8b'] })
      ).done;

      expect(progress.map((p) => p.step)).toEqual(['pull', 'failed']);
      expect(runs).toEqual([]);
    });
  });

  describe('recordDecision', () => {
    it('세션에 결정 id를 저장하고 결정 카드를 남긴다', async () => {
      const id = await compareSession();

      recordDecision(repo, id, decisionId, NOW.toISOString());

      const session = repo.getSession(id);
      expect(session?.decisionId).toBe(decisionId);
      expect(session?.messages.at(-1)).toMatchObject({
        kind: 'decision',
        content: JSON.stringify({ decisionId }),
      });
      // 없는 세션이면 아무것도 하지 않는다
      expect(() =>
        recordDecision(repo, 99, decisionId, NOW.toISOString()),
      ).not.toThrow();
    });
  });
});
