// F6-3 추론 사용량 통계. 챗봇 메시지(F5-5)와 테스트 결과(F1-6)를 기간별 막대로 모은다.
import type {
  ChatProvider,
  UsageBucket,
  UsageModelStats,
  UsageRange,
  UsageResponse,
  UsageStats,
} from '../../shared/ipc';

// 응답 하나. 모르는 값은 null이다.
export type UsageRecord = {
  at: string;
  provider: ChatProvider;
  model: string;
  promptTokens: number | null;
  completionTokens: number | null;
  tokensPerSec: number | null;
  ttftMs: number | null;
  truncated: boolean;
};

type BucketSpec = { count: number; minutes: number };

const MINUTE_MS = 60_000;

// 기능명세 F6-3의 구간 크기. 막대 수는 기간 ÷ 구간 크기다.
export const USAGE_BUCKETS: Record<UsageRange, BucketSpec> = {
  '15m': { count: 15, minutes: 1 },
  '1h': { count: 12, minutes: 5 },
  '24h': { count: 24, minutes: 60 },
  '7d': { count: 7, minutes: 24 * 60 },
};

const DAY_MINUTES = 24 * 60;

// 지금이 들어 있는 구간의 시작. 사용자가 보는 시계와 맞게 로컬 시간으로 자른다.
function floorToBucket(now: Date, minutes: number): Date {
  const start = new Date(now);
  start.setSeconds(0, 0);
  if (minutes === DAY_MINUTES) {
    start.setHours(0, 0);
  } else if (minutes >= 60) {
    start.setMinutes(0);
  } else {
    start.setMinutes(Math.floor(start.getMinutes() / minutes) * minutes);
  }
  return start;
}

// 1일은 일광 절약 시간 때문에 24시간이 아닐 수 있어 날짜로 뺀다.
function stepBack(date: Date, minutes: number): Date {
  const prev = new Date(date);
  if (minutes === DAY_MINUTES) {
    prev.setDate(prev.getDate() - 1);
  } else {
    prev.setTime(prev.getTime() - minutes * MINUTE_MS);
  }
  return prev;
}

/** 막대 시작 시각들(오래된 순). 첫 값이 조회 시작 시각이다. */
export function usageBucketStarts(range: UsageRange, now: Date): Date[] {
  const { count, minutes } = USAGE_BUCKETS[range];
  const starts = [floorToBucket(now, minutes)];
  while (starts.length < count) {
    starts.unshift(stepBack(starts[0] ?? now, minutes));
  }
  return starts;
}

// 평균을 내려고 합과 개수를 따로 모은다.
type Accumulator = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  tpsSum: number;
  tpsCount: number;
  ttftSum: number;
  ttftCount: number;
  truncated: number;
};

function emptyAccumulator(): Accumulator {
  return {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    tpsSum: 0,
    tpsCount: 0,
    ttftSum: 0,
    ttftCount: 0,
    truncated: 0,
  };
}

function add(acc: Accumulator, record: UsageRecord) {
  acc.requests += 1;
  acc.promptTokens += record.promptTokens ?? 0;
  acc.completionTokens += record.completionTokens ?? 0;
  if (record.tokensPerSec !== null) {
    acc.tpsSum += record.tokensPerSec;
    acc.tpsCount += 1;
  }
  if (record.ttftMs !== null) {
    acc.ttftSum += record.ttftMs;
    acc.ttftCount += 1;
  }
  if (record.truncated) acc.truncated += 1;
}

// 소수 첫째 자리까지. 화면 표시용이라 더 자세할 필요가 없다.
function average(sum: number, count: number): number | null {
  return count === 0 ? null : Math.round((sum / count) * 10) / 10;
}

function toStats(acc: Accumulator): UsageStats {
  return {
    requests: acc.requests,
    promptTokens: acc.promptTokens,
    completionTokens: acc.completionTokens,
    avgTokensPerSec: average(acc.tpsSum, acc.tpsCount),
    avgTtftMs: average(acc.ttftSum, acc.ttftCount),
    truncated: acc.truncated,
  };
}

// starts에서 t 이하인 마지막 위치. 범위 밖이면 -1
function bucketIndex(startsMs: number[], t: number, endMs: number): number {
  if (t > endMs) return -1;
  let low = 0;
  let high = startsMs.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((startsMs[mid] ?? Infinity) <= t) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/**
 * 기록을 기간별로 모은다. 첫 막대 시작보다 이르거나 now보다 늦은 기록은 뺀다
 * (시계를 되돌려 미래 시각이 된 기록이 진행 중인 막대에 쌓이지 않게).
 */
export function summarizeUsage(
  records: readonly UsageRecord[],
  range: UsageRange,
  now: Date,
): UsageResponse {
  const starts = usageBucketStarts(range, now);
  const startsMs = starts.map((d) => d.getTime());
  const buckets = starts.map(() => emptyAccumulator());
  const totals = emptyAccumulator();
  const byModel = new Map<string, { key: UsageRecord; acc: Accumulator }>();

  for (const record of records) {
    const index = bucketIndex(startsMs, Date.parse(record.at), now.getTime());
    const bucket = buckets[index];
    if (!bucket) continue;
    add(bucket, record);
    add(totals, record);
    // 모델 이름은 Ollama 태그나 Gemini 모델명이라 provider와 함께 묶는다.
    const key = `${record.provider}\u0000${record.model}`;
    let entry = byModel.get(key);
    if (!entry) {
      entry = { key: record, acc: emptyAccumulator() };
      byModel.set(key, entry);
    }
    add(entry.acc, record);
  }

  const models: UsageModelStats[] = [...byModel.values()]
    .map(({ key, acc }) => ({
      provider: key.provider,
      model: key.model,
      requests: acc.requests,
      completionTokens: acc.completionTokens,
      avgTokensPerSec: average(acc.tpsSum, acc.tpsCount),
    }))
    .sort(
      (a, b) =>
        b.requests - a.requests ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    );

  return {
    range,
    buckets: buckets.map(
      (acc, i): UsageBucket => ({
        at: (starts[i] ?? now).toISOString(),
        ...toStats(acc),
      }),
    ),
    totals: toStats(totals),
    byModel: models,
  };
}
