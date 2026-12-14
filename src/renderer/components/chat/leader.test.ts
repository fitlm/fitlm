import { describe, expect, it } from 'vitest';
import type { TestModelSummary } from '../../../shared/ipc';
import { leaderTag } from './leader';

function summary(over: Partial<TestModelSummary>): TestModelSummary {
  return {
    ollamaTag: 'a',
    correct: 5,
    total: 10,
    accuracyPct: 50,
    avgScore: 5,
    avgLatencyMs: 1000,
    avgTokensPerSec: 20,
    truncated: 0,
    ...over,
  };
}

describe('leaderTag', () => {
  it('모델이 하나면 배지를 붙이지 않는다', () => {
    expect(leaderTag([summary({})])).toBeNull();
  });

  it('평균 점수가 높은 모델이 우세다', () => {
    expect(
      leaderTag([
        summary({ ollamaTag: 'a', avgScore: 6 }),
        summary({ ollamaTag: 'b', avgScore: 8 }),
      ]),
    ).toBe('b');
  });

  it('점수가 같으면 토큰/초, 그다음 응답 시간으로 정한다', () => {
    expect(
      leaderTag([
        summary({ ollamaTag: 'a', avgTokensPerSec: 30 }),
        summary({ ollamaTag: 'b', avgTokensPerSec: 20 }),
      ]),
    ).toBe('a');
    expect(
      leaderTag([
        summary({ ollamaTag: 'a', avgLatencyMs: 900 }),
        summary({ ollamaTag: 'b', avgLatencyMs: 500 }),
      ]),
    ).toBe('b');
  });

  it('채점을 받지 못한 모델은 점수가 낮아도 채점된 모델 뒤다', () => {
    expect(
      leaderTag([
        summary({ ollamaTag: 'a', avgScore: null, avgTokensPerSec: 99 }),
        summary({ ollamaTag: 'b', avgScore: 1 }),
      ]),
    ).toBe('b');
  });

  it('모든 값이 같으면 배지를 붙이지 않는다', () => {
    expect(
      leaderTag([summary({ ollamaTag: 'a' }), summary({ ollamaTag: 'b' })]),
    ).toBeNull();
  });
});
