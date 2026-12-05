import type { RecommendationResponse } from '../../../shared/ipc';

const GIB = 1024 ** 3;

// 비교 단계에서 대화 안에 끼워 넣는 추천 후보 카드 (F1-3 · F5-3)
export function RecommendationCard({
  recommendation,
  onChoose,
}: {
  recommendation: RecommendationResponse;
  onChoose?: (ollamaTag: string) => void;
}) {
  return (
    <div className="rec-card">
      {recommendation.source === 'rule' && (
        <p className="rec-fallback" role="note">
          Gemini를 쓰지 못해 앱 규칙으로 추천했어요
          {recommendation.fallbackReason &&
            ` (${recommendation.fallbackReason})`}
        </p>
      )}
      {recommendation.summary && <p>{recommendation.summary}</p>}

      <div className="rec-grid">
        {recommendation.candidates.map((c, i) => {
          const tag = c.ollamaTag;
          return (
            <article key={c.modelId} className="rec-item">
              <header className="rec-head">
                <strong>
                  {i + 1}. {c.model}
                </strong>
                <span className={`chip status-${c.status}`}>
                  {c.status === 'ok' ? '여유' : '빠듯'}
                </span>
              </header>
              <div className="nav-desc">
                {c.quantization} · 필요 메모리{' '}
                {(c.requiredBytes / GIB).toFixed(1)}GiB
              </div>
              <div
                className="usage-bar"
                role="meter"
                aria-label="메모리 사용률"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={c.usagePct}
              >
                <span
                  className={`usage-fill status-${c.status}`}
                  style={{ width: `${Math.min(c.usagePct, 100)}%` }}
                />
              </div>
              <div className="nav-desc">사용률 {c.usagePct}%</div>
              {c.reason && <p className="rec-reason">{c.reason}</p>}
              {/* 임시: 설치·테스트·결정(F5-3) 화면이 생기기 전까지 바로 해결 단계로 넘긴다 */}
              {onChoose && tag && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => onChoose(tag)}
                >
                  이 모델로 해결하기
                </button>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
