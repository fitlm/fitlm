import { describe, expect, it } from 'vitest';
import type { TestItemResult } from '../../shared/ipc';
import {
  buildTestRunResult,
  findLatestModelSummaries,
  getTestRunResult,
  listTestRunResults,
  type TestResultQueries,
  type TestRunRecord,
} from './model-test-results';

function run(
  runId: number,
  overrides: Partial<TestRunRecord> = {},
): TestRunRecord {
  return {
    runId,
    purpose: 'general',
    mode: 'benchmark',
    fallbackReason: null,
    sessionId: null,
    modelTags: ['a:7b', 'b:8b'],
    status: 'done' as const,
    startedAt: '2026-12-03T00:00:00.000Z',
    finishedAt: '2026-12-03T00:01:00.000Z',
    ...overrides,
  };
}

function item(
  ollamaTag: string,
  isCorrect: boolean,
  latencyMs: number | null = 100,
): TestItemResult {
  return {
    itemId: 'mmlu-1',
    question: '문항 원문',
    ollamaTag,
    isCorrect,
    answer: isCorrect ? 'B' : null,
    score: latencyMs === null ? null : isCorrect ? 10 : 0,
    judgeReason: null,
    latencyMs,
    tokensPerSec: latencyMs === null ? null : 10,
    responseText: null,
    error: latencyMs === null ? 'OLLAMA_TIMEOUT' : null,
    finishReason: latencyMs === null ? 'error' : 'stop',
  };
}

describe('buildTestRunResult', () => {
  it('실행 순서대로 모델별 요약을 붙인다', () => {
    const result = buildTestRunResult(run(1), [
      item('b:8b', true),
      item('a:7b', false, null),
      item('a:7b', true),
    ]);

    expect(result.models.map((m) => [m.ollamaTag, m.correct, m.total])).toEqual(
      [
        ['a:7b', 1, 2],
        ['b:8b', 1, 1],
      ],
    );
    expect(result.items).toHaveLength(3);
    expect(result.finishedAt).toBe('2026-12-03T00:01:00.000Z');
  });

  it('실행 중이면 지금까지의 결과로 요약하고 아직 안 돈 모델은 0개', () => {
    const result = buildTestRunResult(
      run(1, { status: 'running', finishedAt: null }),
      [item('a:7b', true)],
    );

    expect(result).toMatchObject({ status: 'running', finishedAt: null });
    expect(result.models[1]).toEqual({
      ollamaTag: 'b:8b',
      correct: 0,
      total: 0,
      accuracyPct: 0,
      avgScore: null,
      avgLatencyMs: null,
      avgTokensPerSec: null,
      truncated: 0,
    });
  });
});

describe('getTestRunResult / listTestRunResults', () => {
  const queries: TestResultQueries = {
    getRun: (id) => (id === 1 ? run(1) : null),
    listRuns: () => [run(2), run(1)],
    getResults: (id) => (id === 1 ? [item('a:7b', true)] : []),
  };

  it('없는 실행이면 null', () => {
    expect(getTestRunResult(queries, 99)).toBeNull();
    expect(getTestRunResult(queries, 1)?.models[0]?.correct).toBe(1);
  });

  it('목록은 저장소 순서(최신순)를 유지하고 실행마다 결과를 붙인다', () => {
    const { items } = listTestRunResults(queries);

    expect(items.map((r) => [r.runId, r.items.length])).toEqual([
      [2, 0],
      [1, 1],
    ]);
  });
});

describe('findLatestModelSummaries', () => {
  const results: Record<number, TestItemResult[]> = {
    3: [item('a:7b', false)],
    2: [item('a:7b', true), item('b:8b', true)],
    1: [item('b:8b', false), item('llama3.1:latest', true)],
  };
  const queries: TestResultQueries = {
    getRun: () => null,
    listRuns: () => [
      run(4, { status: 'running', modelTags: ['a:7b'] }),
      run(3, { status: 'cancelled', modelTags: ['a:7b'] }),
      run(2, { modelTags: ['a:7b', 'b:8b'] }),
      run(1, { modelTags: ['b:8b', 'llama3.1:latest'] }),
    ],
    getResults: (id) => results[id] ?? [],
  };

  it('태그마다 가장 최근 완료된 실행의 요약을 고른다', () => {
    const found = findLatestModelSummaries(queries, ['b:8b', 'a:7b']);

    expect(found.map((s) => [s.ollamaTag, s.correct, s.total])).toEqual([
      ['a:7b', 1, 1],
      ['b:8b', 1, 1],
    ]);
  });

  it('태그 표기가 달라도 같은 모델로 찾고, 요청한 표기로 돌려준다', () => {
    const found = findLatestModelSummaries(queries, ['llama3.1']);

    expect(found).toEqual([
      expect.objectContaining({ ollamaTag: 'llama3.1', correct: 1, total: 1 }),
    ]);
  });

  it('테스트한 적 없는 태그는 빠진다', () => {
    expect(findLatestModelSummaries(queries, ['none:1b'])).toEqual([]);
    expect(findLatestModelSummaries(queries, [])).toEqual([]);
  });
});
