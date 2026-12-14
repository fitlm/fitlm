import { describe, expect, it } from 'vitest';
import {
  summarizeModels,
  tokensPerSec,
  type ItemOutcome,
} from './model-test-metrics';

function outcome(
  ollamaTag: string,
  isCorrect: boolean,
  latencyMs: number | null,
  speed: number | null = null,
): ItemOutcome {
  // 기본 테스트 규칙: 정답 10·오답 0, 타임아웃(latencyMs null)은 점수 없음
  const score = latencyMs === null ? null : isCorrect ? 10 : 0;
  return { ollamaTag, isCorrect, score, latencyMs, tokensPerSec: speed };
}

describe('summarizeModels 잘림', () => {
  it('finishReason이 length인 응답 수를 truncated로 센다', () => {
    const [summary] = summarizeModels(
      ['m'],
      [
        { ...outcome('m', true, 100), finishReason: 'length' },
        { ...outcome('m', true, 100), finishReason: 'stop' },
        { ...outcome('m', false, null), finishReason: 'error' },
        { ...outcome('m', true, 100), finishReason: 'length' },
      ],
    );
    expect(summary?.truncated).toBe(2);
  });
});

describe('tokensPerSec', () => {
  it('eval_count를 eval_duration(나노초)의 초 단위로 나눈다', () => {
    expect(tokensPerSec(120, 2_000_000_000)).toBe(60);
  });

  it.each([
    [0, 1_000_000_000],
    [100, 0],
    [undefined, 1_000_000_000],
    [100, null],
    [Number.NaN, 1],
    [-5, 1_000_000_000],
  ])('값이 없거나 0 이하면 null: (%j, %j)', (count, duration) => {
    expect(tokensPerSec(count, duration)).toBeNull();
  });
});

describe('summarizeModels', () => {
  it('모델별 정답 수·정답률·평균 응답 시간·평균 속도를 낸다', () => {
    const summary = summarizeModels(
      ['qwen2.5:7b', 'llama3.1:8b'],
      [
        outcome('qwen2.5:7b', true, 1000, 40),
        outcome('llama3.1:8b', false, 3001, 20.25),
        outcome('qwen2.5:7b', true, 1500, 50),
        outcome('qwen2.5:7b', false, 2001, 45),
        outcome('llama3.1:8b', true, 3000, 20),
      ],
    );

    expect(summary).toEqual([
      {
        ollamaTag: 'qwen2.5:7b',
        correct: 2,
        total: 3,
        accuracyPct: 66.7,
        avgScore: 6.7,
        avgLatencyMs: 1500,
        avgTokensPerSec: 45,
        truncated: 0,
      },
      {
        ollamaTag: 'llama3.1:8b',
        correct: 1,
        total: 2,
        accuracyPct: 50,
        avgScore: 5,
        avgLatencyMs: 3001,
        avgTokensPerSec: 20.1,
        truncated: 0,
      },
    ]);
  });

  it('실패 문항은 오답으로 세되 응답 시간·속도 평균에서는 뺀다', () => {
    const [summary] = summarizeModels(
      ['m'],
      [outcome('m', true, 1000, 30), outcome('m', false, null, null)],
    );

    expect(summary).toMatchObject({
      correct: 1,
      total: 2,
      accuracyPct: 50,
      avgLatencyMs: 1000,
      avgTokensPerSec: 30,
    });
  });

  it('결과가 없거나 모두 실패하면 평균은 null, 정답률은 0', () => {
    expect(summarizeModels(['a', 'b'], [outcome('b', false, null)])).toEqual([
      {
        ollamaTag: 'a',
        correct: 0,
        total: 0,
        accuracyPct: 0,
        avgScore: null,
        avgLatencyMs: null,
        avgTokensPerSec: null,
        truncated: 0,
      },
      {
        ollamaTag: 'b',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        avgScore: null,
        avgLatencyMs: null,
        avgTokensPerSec: null,
        truncated: 0,
      },
    ]);
  });

  it('타임아웃 문항은 오답으로 세지만 평균 점수에서는 뺀다', () => {
    const [summary] = summarizeModels(
      ['m'],
      [outcome('m', true, 1000), outcome('m', false, null)],
    );

    expect(summary).toMatchObject({ correct: 1, total: 2, avgScore: 10 });
  });

  it('맞춤 테스트(isCorrect null)는 7점 이상을 정답으로 세고 점수 평균을 낸다', () => {
    const custom = (score: number | null): ItemOutcome => ({
      ollamaTag: 'm',
      isCorrect: null,
      score,
      latencyMs: 100,
      tokensPerSec: 10,
    });
    const [summary] = summarizeModels(
      ['m'],
      [custom(7), custom(6.9), custom(9.5), custom(null)],
    );

    expect(summary).toMatchObject({
      correct: 2,
      total: 4,
      accuracyPct: 50,
      // 채점을 받지 못한 문항(null)은 평균에서 뺀다: (7 + 6.9 + 9.5) / 3
      avgScore: 7.8,
    });
  });

  it('실행 대상이 아닌 모델의 결과가 섞이면 RangeError', () => {
    expect(() => summarizeModels(['a'], [outcome('x', true, 1)])).toThrow(
      RangeError,
    );
  });
});
