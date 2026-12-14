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
    question: '문항 원문',
    ollamaTag: 'qwen2.5:7b',
    isCorrect: true,
    answer: 'B',
    score: 10,
    judgeReason: null,
    latencyMs: 1200,
    tokensPerSec: 41.5,
    responseText: 'The answer is B',
    error: null,
    finishReason: 'stop',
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
      mode: 'benchmark',
      fallbackReason: null,
      sessionId: null,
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
      mode: 'benchmark',
      fallbackReason: null,
      sessionId: null,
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
        score: null,
        latencyMs: null,
        tokensPerSec: null,
        responseText: null,
        error: 'OLLAMA_TIMEOUT',
        finishReason: 'error',
      }),
    );

    expect(repo.getResults(runId)).toEqual([
      result(),
      {
        itemId: 'mmlu-2',
        question: '문항 원문',
        ollamaTag: 'qwen2.5:7b',
        isCorrect: false,
        answer: null,
        score: null,
        judgeReason: null,
        latencyMs: null,
        tokensPerSec: null,
        responseText: null,
        error: 'OLLAMA_TIMEOUT',
        finishReason: 'error',
      },
    ]);
  });

  it('맞춤 테스트 결과는 isCorrect null과 점수·채점 이유를 그대로 저장한다', async () => {
    const runId = await newRun();
    const custom = result({
      itemId: 'custom-1',
      question: '이 함수의 버그를 찾아 주세요',
      isCorrect: null,
      answer: null,
      score: 7.5,
      judgeReason: '원인은 맞췄지만 수정 코드가 없음',
    });
    await repo.saveItemResult(runId, custom);

    expect(repo.getResults(runId)).toEqual([custom]);
  });

  it('question이 비어 있는 예전 행은 기준 데이터에서 문항 원문을 채운다', async () => {
    const withSeed = createTestRunRepository(
      db,
      () => new Date(T0),
      (itemId) => (itemId === 'mmlu-1' ? '기준 데이터 문항' : null),
    );
    const runId = await newRun();
    db.prepare(
      `INSERT INTO test_results (run_id, item_id, ollama_tag, is_correct, score, created_at)
       VALUES (?, 'mmlu-1', 'qwen2.5:7b', 1, 10, ?), (?, 'gone-1', 'qwen2.5:7b', 0, 0, ?)`,
    ).run(runId, T0, runId, T0);

    expect(withSeed.getResults(runId).map((r) => r.question)).toEqual([
      '기준 데이터 문항',
      null,
    ]);
  });

  it('세션과 함께 만든 실행은 세션 id를 남기고, 없는 세션이면 SESSION_NOT_FOUND', async () => {
    db.exec(
      `INSERT INTO chat_sessions (stage, created_at, updated_at) VALUES ('compare', '${T0}', '${T0}')`,
    );
    const create = (sessionId: number) =>
      repo.createRun({
        purpose: 'general',
        mode: 'benchmark',
        fallbackReason: null,
        sessionId,
        modelTags: ['qwen2.5:7b'],
        itemIds: ['mmlu-1'],
        startedAt: T0,
      });

    const runId = await create(1);
    expect(repo.getRun(runId)).toMatchObject({ sessionId: 1 });
    await expect(create(99)).rejects.toMatchObject({
      code: 'SESSION_NOT_FOUND',
    });
    expect(repo.listRuns()).toHaveLength(1);
  });

  it('실행의 테스트 방식·대체 이유·세션을 읽는다', async () => {
    const runId = await newRun();
    db.exec(
      `INSERT INTO chat_sessions (stage, created_at, updated_at) VALUES ('compare', '${T0}', '${T0}')`,
    );
    db.prepare(
      `UPDATE test_runs SET mode = 'benchmark', fallback_reason = 'OFFLINE', session_id = 1 WHERE id = ?`,
    ).run(runId);

    expect(repo.getRun(runId)).toMatchObject({
      mode: 'benchmark',
      fallbackReason: 'OFFLINE',
      sessionId: 1,
    });
  });

  it('맞춤 출제 뒤 실행의 방식·대체 이유·문항을 바꾼다', async () => {
    const runId = await newRun();
    await repo.updateRunItems(runId, {
      mode: 'benchmark',
      fallbackReason: 'OFFLINE',
      itemIds: ['mmlu-9'],
    });

    expect(repo.getRun(runId)).toMatchObject({
      mode: 'benchmark',
      fallbackReason: 'OFFLINE',
    });
    expect(
      db.prepare('SELECT item_ids_json FROM test_runs WHERE id = ?').get(runId),
    ).toEqual({ item_ids_json: '["mmlu-9"]' });
  });

  it('채점 점수와 이유는 해당 모델·문항 결과에만 붙는다', async () => {
    const runId = await newRun(T0, ['a:7b', 'b:8b']);
    const unscored = (ollamaTag: string, itemId: string) =>
      result({
        itemId,
        ollamaTag,
        isCorrect: null,
        answer: null,
        score: null,
      });
    for (const tag of ['a:7b', 'b:8b']) {
      await repo.saveItemResult(runId, unscored(tag, 'custom-1'));
      await repo.saveItemResult(runId, unscored(tag, 'custom-2'));
    }

    await repo.saveItemScores(runId, 'a:7b', [
      { itemId: 'custom-1', score: 7.5, judgeReason: '좋음' },
    ]);

    expect(
      repo
        .getResults(runId)
        .map((r) => [r.ollamaTag, r.itemId, r.score, r.judgeReason]),
    ).toEqual([
      ['a:7b', 'custom-1', 7.5, '좋음'],
      ['a:7b', 'custom-2', null, null],
      ['b:8b', 'custom-1', null, null],
      ['b:8b', 'custom-2', null, null],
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
      doneReason: 'stop',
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
      mode: 'benchmark',
      fallbackReason: null,
      sessionId: null,
      status: 'done',
      models: [
        {
          ollamaTag: 'qwen2.5:7b',
          correct: 1,
          total: 2,
          accuracyPct: 50,
          avgScore: 5,
          avgLatencyMs: 500,
          avgTokensPerSec: 20,
          truncated: 0,
        },
      ],
      items: [
        expect.objectContaining({
          itemId: 'mmlu-1',
          question: 'Q1',
          isCorrect: true,
          score: 10,
        }),
        expect.objectContaining({
          itemId: 'mmlu-2',
          question: 'Q2',
          isCorrect: false,
          score: 0,
        }),
      ],
      startedAt: T0,
      finishedAt: T0,
    });
  });
});
