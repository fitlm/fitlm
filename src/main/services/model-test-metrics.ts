// F1-6 속도 측정과 F1-7 모델별 요약. Ollama·DB에 의존하지 않는 순수 로직이다.

export type ItemOutcome = {
  ollamaTag: string;
  // 기본 테스트만 값이 있다. 맞춤 테스트(null)는 score로 정답 여부를 판단한다
  isCorrect: boolean | null;
  // 0~10. 타임아웃이거나 채점을 받지 못하면 null
  score: number | null;
  // 타임아웃·연결 실패로 응답을 받지 못한 문항은 null
  latencyMs: number | null;
  tokensPerSec: number | null;
  // length면 잘린 응답으로 센다. 모르면 생략하거나 null
  finishReason?: string | null;
};

import type { TestModelSummary } from '../../shared/ipc';

export type { TestModelSummary } from '../../shared/ipc';

const NANOS_PER_SEC = 1e9;

function roundTo1(value: number) {
  return Math.round(value * 10) / 10;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

// Ollama /api/generate 응답의 eval_count(생성 토큰 수)와 eval_duration(나노초).
// 둘 중 하나라도 없거나 0이면 속도를 알 수 없다.
export function tokensPerSec(
  evalCount: unknown,
  evalDurationNs: unknown,
): number | null {
  if (!isPositiveFinite(evalCount) || !isPositiveFinite(evalDurationNs)) {
    return null;
  }
  return evalCount / (evalDurationNs / NANOS_PER_SEC);
}

// 맞춤 테스트에서 정답으로 세는 최소 점수(기능명세 F1-7)
export const CUSTOM_CORRECT_MIN_SCORE = 7;

function isCorrectOutcome(outcome: ItemOutcome): boolean {
  if (outcome.isCorrect !== null) return outcome.isCorrect;
  return outcome.score !== null && outcome.score >= CUSTOM_CORRECT_MIN_SCORE;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

// 실패 문항은 오답으로 total에 넣지만, 30초 타임아웃 값이 평균을 왜곡하지 않도록
// 응답 시간·속도 평균에서는 뺀다.
export function summarizeModels(
  modelTags: string[],
  outcomes: ItemOutcome[],
): TestModelSummary[] {
  const known = new Set(modelTags);
  for (const outcome of outcomes) {
    if (!known.has(outcome.ollamaTag)) {
      throw new RangeError(`실행 대상이 아닌 모델 결과: ${outcome.ollamaTag}`);
    }
  }

  return modelTags.map((ollamaTag) => {
    const mine = outcomes.filter((o) => o.ollamaTag === ollamaTag);
    const correct = mine.filter(isCorrectOutcome).length;
    const total = mine.length;
    // 타임아웃·채점 실패(score null)는 total에는 넣고 점수 평균에서는 뺀다(F1-7)
    const score = average(
      mine.flatMap((o) => (o.score === null ? [] : [o.score])),
    );
    const latency = average(
      mine.flatMap((o) => (o.latencyMs === null ? [] : [o.latencyMs])),
    );
    const speed = average(
      mine.flatMap((o) => (o.tokensPerSec === null ? [] : [o.tokensPerSec])),
    );
    return {
      ollamaTag,
      correct,
      total,
      accuracyPct: total === 0 ? 0 : roundTo1((correct / total) * 100),
      avgScore: score === null ? null : roundTo1(score),
      avgLatencyMs: latency === null ? null : Math.round(latency),
      avgTokensPerSec: speed === null ? null : roundTo1(speed),
      truncated: mine.filter((o) => o.finishReason === 'length').length,
    };
  });
}
