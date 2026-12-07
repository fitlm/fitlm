import { reasonText } from './fallback';
import { useState } from 'react';
import type { RecommendationResponse } from '../../../shared/ipc';

const GIB = 1024 ** 3;
// 비교는 메모리 때문에 두 모델까지만 (F5-3)
const COMPARE_MAX = 2;

// 비교 단계에서 대화 안에 끼워 넣는 추천 후보 카드 (F1-3 · F5-3).
// onCompare가 있으면 후보를 1~2개 골라(기본 1·2순위) 받기·테스트를 시작한다
export function RecommendationCard({
  recommendation,
  onCompare,
  onChoose,
  comparing = false,
}: {
  recommendation: RecommendationResponse;
  onCompare?: (ollamaTags: string[]) => void;
  onChoose?: (ollamaTag: string) => void;
  comparing?: boolean;
}) {
  const [picked, setPicked] = useState<string[]>(() =>
    recommendation.candidates
      .flatMap((c) => (c.ollamaTag ? [c.ollamaTag] : []))
      .slice(0, COMPARE_MAX),
  );

  function toggle(tag: string) {
    setPicked((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  }

  return (
    <div className="rec-card">
      {recommendation.source === 'rule' && (
        <p className="rec-fallback" role="note">
          Gemini를 쓰지 못해 앱 규칙으로 추천했어요
          {recommendation.fallbackReason &&
            `. ${reasonText(recommendation.fallbackReason)}`}
        </p>
      )}
      {recommendation.summary && <p>{recommendation.summary}</p>}

      <div className="rec-grid">
        {recommendation.candidates.map((c, i) => {
          const tag = c.ollamaTag;
          const checked = tag !== null && picked.includes(tag);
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
              {onCompare && tag && (
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      comparing || (!checked && picked.length >= COMPARE_MAX)
                    }
                    onChange={() => toggle(tag)}
                  />{' '}
                  비교에 넣기
                </label>
              )}
              {onCompare && !tag && (
                <span className="nav-desc">
                  Ollama 태그가 없어 받을 수 없어요
                </span>
              )}
              {/* 테스트 없이 바로 고르는 길. Ollama가 꺼져 비교를 못 할 때도 대화를 이어 가게 둔다 */}
              {onChoose && tag && (
                <button
                  type="button"
                  className="link-btn"
                  disabled={comparing}
                  onClick={() => onChoose(tag)}
                >
                  테스트 없이 이 모델로 해결하기
                </button>
              )}
            </article>
          );
        })}
      </div>

      {onCompare && (
        <button
          type="button"
          className="btn btn-primary"
          disabled={comparing || picked.length === 0}
          onClick={() => onCompare(picked)}
        >
          {comparing
            ? '비교하는 중…'
            : `고른 모델 ${picked.length}개 받고 테스트하기`}
        </button>
      )}
    </div>
  );
}
