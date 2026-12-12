import { describe, expect, it } from 'vitest';
import {
  summarizeUsage,
  usageBucketStarts,
  type UsageRecord,
} from './usage-stats';

// 시간대와 상관없이 돌도록 로컬 시각으로 만든다(집계가 로컬 시간 기준이다).
const local = (h: number, m: number, s = 0, day = 12) =>
  new Date(2026, 11, day, h, m, s);
const NOW = local(10, 37, 20);

function record(at: Date, overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    at: at.toISOString(),
    provider: 'ollama',
    model: 'qwen3:8b',
    promptTokens: 10,
    completionTokens: 100,
    tokensPerSec: 20,
    ttftMs: 300,
    truncated: false,
    ...overrides,
  };
}

describe('usageBucketStarts', () => {
  it.each([
    ['15m', 15, local(10, 23), local(10, 37)],
    ['1h', 12, local(9, 40), local(10, 35)],
    ['24h', 24, local(11, 0, 0, 11), local(10, 0)],
    ['7d', 7, local(0, 0, 0, 6), local(0, 0)],
  ] as const)(
    '%s는 막대 %i개, 진행 중인 구간까지',
    (range, count, first, last) => {
      const starts = usageBucketStarts(range, NOW);

      expect(starts).toHaveLength(count);
      expect(starts[0]).toEqual(first);
      expect(starts.at(-1)).toEqual(last);
    },
  );
});

describe('summarizeUsage', () => {
  it('빈 기록이면 모든 막대가 0이고 평균은 null', () => {
    const result = summarizeUsage([], '1h', NOW);

    expect(result.range).toBe('1h');
    expect(result.buckets).toHaveLength(12);
    expect(result.buckets[0]).toEqual({
      at: local(9, 40).toISOString(),
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      avgTokensPerSec: null,
      avgTtftMs: null,
      truncated: 0,
    });
    expect(result.totals.requests).toBe(0);
    expect(result.byModel).toEqual([]);
  });

  it('구간마다 더하고, 평균은 값이 있는 응답만으로 소수 첫째 자리까지 낸다', () => {
    const result = summarizeUsage(
      [
        record(local(10, 35, 1)),
        record(local(10, 36, 59), {
          tokensPerSec: 25,
          ttftMs: null,
          truncated: true,
        }),
        record(local(10, 37), { tokensPerSec: 10.33, ttftMs: 100 }),
        record(local(10, 30), {
          provider: 'gemini',
          model: 'gemini-x',
          promptTokens: null,
          completionTokens: null,
          tokensPerSec: null,
          ttftMs: 900,
        }),
      ],
      '1h',
      NOW,
    );

    // 마지막 막대(10:35~)에 앞의 세 개
    expect(result.buckets.at(-1)).toMatchObject({
      requests: 3,
      promptTokens: 30,
      completionTokens: 300,
      avgTokensPerSec: 18.4,
      avgTtftMs: 200,
      truncated: 1,
    });
    expect(result.buckets.at(-2)).toMatchObject({
      at: local(10, 30).toISOString(),
      requests: 1,
      promptTokens: 0,
      avgTokensPerSec: null,
      avgTtftMs: 900,
    });
    expect(result.totals).toEqual({
      requests: 4,
      promptTokens: 30,
      completionTokens: 300,
      avgTokensPerSec: 18.4,
      avgTtftMs: 433.3,
      truncated: 1,
    });
  });

  it('기간보다 이르거나 지금보다 늦은 기록은 뺀다', () => {
    const result = summarizeUsage(
      [
        record(local(9, 39, 59)),
        record(local(9, 40)),
        record(local(10, 37, 21)),
      ],
      '1h',
      NOW,
    );

    expect(result.totals.requests).toBe(1);
    expect(result.buckets[0]?.requests).toBe(1);
  });

  it('모델별로 provider와 함께 묶고 요청 수가 많은 순으로 둔다', () => {
    const result = summarizeUsage(
      [
        record(local(10, 0), { model: 'a:1b' }),
        record(local(10, 1), { model: 'b:1b', tokensPerSec: 30 }),
        record(local(10, 2), { model: 'b:1b', tokensPerSec: null }),
        record(local(10, 3), {
          provider: 'gemini',
          model: 'a:1b',
          completionTokens: null,
          tokensPerSec: null,
        }),
      ],
      '24h',
      NOW,
    );

    expect(result.byModel).toEqual([
      {
        provider: 'ollama',
        model: 'b:1b',
        requests: 2,
        completionTokens: 200,
        avgTokensPerSec: 30,
      },
      {
        provider: 'gemini',
        model: 'a:1b',
        requests: 1,
        completionTokens: 0,
        avgTokensPerSec: null,
      },
      {
        provider: 'ollama',
        model: 'a:1b',
        requests: 1,
        completionTokens: 100,
        avgTokensPerSec: 20,
      },
    ]);
  });

  it('7d는 날짜별로 모은다', () => {
    const result = summarizeUsage(
      [
        record(local(23, 59, 0, 11)),
        record(local(0, 0, 0, 12)),
        record(local(0, 0, 0, 6)),
      ],
      '7d',
      NOW,
    );

    expect(result.buckets.map((b) => b.requests)).toEqual([
      1, 0, 0, 0, 0, 1, 1,
    ]);
  });
});
