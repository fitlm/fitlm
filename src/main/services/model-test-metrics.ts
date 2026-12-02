// F1-6 속도 측정과 F1-7 모델별 요약. Ollama·DB에 의존하지 않는 순수 로직이다.

export type ItemOutcome = {
  ollamaTag: string;
  isCorrect: boolean;
  // 타임아웃·연결 실패로 응답을 받지 못한 문항은 null
  latencyMs: number | null;
  tokensPerSec: number | null;
};

export type TestModelSummary = {
  ollamaTag: string;
  correct: number;
  total: number;
  accuracyPct: number;
  avgLatencyMs: number | null;
  avgTokensPerSec: number | null;
};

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
    const correct = mine.filter((o) => o.isCorrect).length;
    const total = mine.length;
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
      avgLatencyMs: latency === null ? null : Math.round(latency),
      avgTokensPerSec: speed === null ? null : roundTo1(speed),
    };
  });
}
