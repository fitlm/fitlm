import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OllamaGenerateResult } from '../adapters/ollama';
import { getTestRunResult } from '../services/model-test-results';
import { TestRunner } from '../services/model-test-runner';
import type { TestItem } from '../services/model-test-scoring';
import type { TestItemResult } from '../../shared/ipc';
import { IN_MEMORY, openUserDb } from './connection';
import {
  createTestRunRepository,
  type TestRunRepository,
} from './test-run-repository';

const T0 = '2026-12-03T00:00:00.000Z';
const T1 = '2026-12-03T00:05:00.000Z';

function result(overrides: Partial<TestItemResult> = {}): TestItemResult {
  return {
    itemId: 'mmlu-1',
    ollamaTag: 'qwen2.5:7b',
    isCorrect: true,
    answer: 'B',
    latencyMs: 1200,
    tokensPerSec: 41.5,
    responseText: 'The answer is B',
    error: null,
    ...overrides,
  };
}

describe('createTestRunRepository', () => {
  let db: DatabaseSync;
  let repo: TestRunRepository;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    repo = createTestRunRepository(db, () => new Date(T0));
  });

  async function newRun(startedAt = T0, modelTags = ['qwen2.5:7b']) {
    return repo.createRun({
      purpose: 'general',
      modelTags,
      itemIds: ['mmlu-1', 'mmlu-2'],
      startedAt,
    });
  }

  it('실행을 만들면 running 상태이고 정수 runId를 돌려준다', async () => {
    const runId = await newRun();

    expect(runId).toBe(1);
    expect(repo.getRun(runId)).toEqual({
      runId: 1,
      purpose: 'general',
      modelTags: ['qwen2.5:7b'],
      status: 'running',
      startedAt: T0,
      finishedAt: null,
    });
  });

  it('문항 결과를 저장 순서대로 읽고 null 값을 유지한다', async () => {
    const runId = await newRun();
    await repo.saveItemResult(runId, result());
    await repo.saveItemResult(
      runId,
      result({
        itemId: 'mmlu-2',
        isCorrect: false,
        answer: null,
        latencyMs: null,
        tokensPerSec: null,
        responseText: null,
        error: 'OLLAMA_TIMEOUT',
      }),
    );

    expect(repo.getResults(runId)).toEqual([
      result(),
      {
        itemId: 'mmlu-2',
        ollamaTag: 'qwen2.5:7b',
        isCorrect: false,
        answer: null,
        latencyMs: null,
        tokensPerSec: null,
        responseText: null,
        error: 'OLLAMA_TIMEOUT',
      },
    ]);
  });

  it('종료 상태와 시각을 기록한다', async () => {
    const runId = await newRun();
    await repo.finishRun(runId, 'cancelled', T1);

    expect(repo.getRun(runId)).toMatchObject({
      status: 'cancelled',
      finishedAt: T1,
    });
  });

  it('실행 목록은 시작 시각 최신순, 같으면 id 큰 순', async () => {
    const a = await newRun('2026-12-01T00:00:00.000Z');
    const b = await newRun(T0);
    const c = await newRun(T0);

    expect(repo.listRuns().map((r) => r.runId)).toEqual([c, b, a]);
  });

  it('없는 실행이면 null과 빈 결과', () => {
    expect(repo.getRun(99)).toBeNull();
    expect(repo.getResults(99)).toEqual([]);
  });

  it('중단된 running 실행만 failed로 닫는다', async () => {
    const running = await newRun();
    const done = await newRun();
    await repo.finishRun(done, 'done', T0);

    expect(repo.failInterruptedRuns(T1)).toBe(1);
    expect(repo.getRun(running)).toMatchObject({
      status: 'failed',
      finishedAt: T1,
    });
    expect(repo.getRun(done)).toMatchObject({ status: 'done', finishedAt: T0 });
    expect(repo.failInterruptedRuns(T1)).toBe(0);
  });

  it('TestRunner와 함께 실제 DB에 실행·결과를 남기고 조회할 수 있다', async () => {
    const items: TestItem[] = [
      {
        id: 'mmlu-1',
        purpose: 'general',
        benchmark: 'mmlu',
        question: 'Q1',
        choices: ['a', 'b'],
        answer: 'B',
      },
      {
        id: 'mmlu-2',
        purpose: 'general',
        benchmark: 'mmlu',
        question: 'Q2',
        choices: ['a', 'b'],
        answer: 'A',
      },
    ];
    const reply: OllamaGenerateResult = {
      response: 'B',
      evalCount: 20,
      evalDurationNs: 1_000_000_000,
    };
    let clock = 0;
    const runner = new TestRunner({
      listInstalledModels: async () => ['qwen2.5:7b'],
      getTestItems: async () => items,
      generate: async () => reply,
      store: repo,
      onProgress: () => {},
      monotonicNow: () => (clock += 500),
      now: () => new Date(T0),
    });

    const { runId, finished } = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    await finished;

    expect(getTestRunResult(repo, runId)).toEqual({
      runId,
      purpose: 'general',
      status: 'done',
      models: [
        {
          ollamaTag: 'qwen2.5:7b',
          correct: 1,
          total: 2,
          accuracyPct: 50,
          avgLatencyMs: 500,
          avgTokensPerSec: 20,
        },
      ],
      items: [
        expect.objectContaining({ itemId: 'mmlu-1', isCorrect: true }),
        expect.objectContaining({ itemId: 'mmlu-2', isCorrect: false }),
      ],
      startedAt: T0,
      finishedAt: T0,
    });
  });
});
