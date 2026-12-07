import { useState } from 'react';
import type { PointerEvent } from 'react';
import { sparkPath } from './spark';

const W = 300;
const H = 48;
// 이 값 이상이면 "높음"으로 표시한다. 색만으로 알리지 않고 글자를 함께 쓴다
const HIGH_PCT = 90;

export type GaugePoint = { at: string; pct: number | null };

// 자원 하나의 지금 값(막대)과 최근 30분 꺾은선. 꺾은선에 마우스를 올리면 그 시각의 값을 보여 준다
export function Gauge({
  label,
  detail,
  history,
}: {
  label: string;
  detail: string | null;
  history: GaugePoint[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const now = history.at(-1)?.pct ?? null;
  const high = now !== null && now >= HIGH_PCT;
  const shown = hover !== null ? history[hover] : null;

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - box.left) / box.width;
    setHover(
      Math.min(
        history.length - 1,
        Math.max(0, Math.round(ratio * (history.length - 1))),
      ),
    );
  }

  return (
    <div className="gauge">
      <div className="rec-head">
        <strong>{label}</strong>
        {now === null ? (
          <span className="muted">이 PC에서는 측정할 수 없음</span>
        ) : (
          <span>
            {high && <span className="chip status-tight">높음</span>}{' '}
            <strong>{Math.round(now)}%</strong>
            {detail && <span className="muted"> · {detail}</span>}
          </span>
        )}
      </div>
      <div
        className="usage-bar"
        role="meter"
        aria-label={`${label} 사용률`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={now === null ? undefined : Math.round(now)}
      >
        <span
          className={`usage-fill ${high ? 'status-tight' : 'is-normal'}`}
          style={{ width: `${now ?? 0}%` }}
        />
      </div>
      {history.length > 1 && (
        <>
          <svg
            className="spark"
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${label} 최근 30분 사용률 그래프`}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          >
            <line className="spark-grid" x1={0} x2={W} y1={H / 2} y2={H / 2} />
            <path
              className="spark-line"
              d={sparkPath(
                history.map((p) => p.pct),
                W,
                H,
              )}
            />
            {hover !== null && (
              <line
                className="spark-cross"
                x1={(hover / (history.length - 1)) * W}
                x2={(hover / (history.length - 1)) * W}
                y1={0}
                y2={H}
              />
            )}
          </svg>
          <div className="spark-axis nav-desc">
            {shown ? (
              <span>
                {new Date(shown.at).toLocaleTimeString()} ·{' '}
                {shown.pct === null
                  ? '측정 못 함'
                  : `${Math.round(shown.pct)}%`}
              </span>
            ) : (
              <>
                <span>{timeAgo(history[0].at)}</span>
                <span>지금</span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function timeAgo(at: string): string {
  const min = Math.round((Date.now() - Date.parse(at)) / 60000);
  return min < 1 ? '1분 이내' : `${min}분 전`;
}
