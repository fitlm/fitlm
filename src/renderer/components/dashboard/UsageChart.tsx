import { useState } from 'react';
import type { UsageBucket, UsageRange } from '../../../shared/ipc';

// 막대 시작 시각 표시. 1일 막대는 날짜, 나머지는 시:분
export function bucketLabel(at: string, range: UsageRange): string {
  const d = new Date(at);
  return range === '7d'
    ? `${d.getMonth() + 1}/${d.getDate()}`
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// 구간별 요청 수 막대(F6-3). 막대에 마우스를 올리면 그 구간의 값을 보여 준다
export function UsageChart({
  buckets,
  range,
}: {
  buckets: UsageBucket[];
  range: UsageRange;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...buckets.map((b) => b.requests));
  const shown = hover === null ? null : buckets[hover];
  const total = buckets.reduce((n, b) => n + b.requests, 0);

  return (
    <div className="usage-chart">
      <div className="nav-desc usage-chart-tip" aria-live="polite">
        {shown ? (
          <>
            {bucketLabel(shown.at, range)} · 요청 {shown.requests}개 · 생성 토큰{' '}
            {shown.completionTokens.toLocaleString()}
            {shown.avgTokensPerSec !== null &&
              ` · ${shown.avgTokensPerSec} 토큰/초`}
            {shown.truncated > 0 && ` · 잘림 ${shown.truncated}개`}
          </>
        ) : (
          '구간별 요청 수 · 막대에 마우스를 올리면 자세히 보여요'
        )}
      </div>
      <div
        className="usage-bars"
        role="img"
        aria-label={`구간별 요청 수, 모두 ${total}개`}
        onPointerLeave={() => setHover(null)}
      >
        {buckets.map((b, i) => (
          <div
            key={b.at}
            className="usage-bar-slot"
            onPointerEnter={() => setHover(i)}
          >
            <span
              className={`usage-bar-fill ${hover === i ? 'is-hover' : ''}`}
              style={{ height: `${(b.requests / max) * 100}%` }}
            />
          </div>
        ))}
      </div>
      <div className="spark-axis muted">
        <span>{buckets[0] && bucketLabel(buckets[0].at, range)}</span>
        <span>지금</span>
      </div>
    </div>
  );
}
