import { reasonText } from './fallback';
import type { DecisionResponse } from '../../../shared/ipc';

// 최종 결정 카드 (F1-8). onChoose가 있으면 고른 모델로 해결 단계(F5-4)로 넘어간다
export function DecisionCard({
  decision,
  onChoose,
}: {
  decision: DecisionResponse;
  onChoose?: (ollamaTag: string) => void;
}) {
  const tag = decision.chosen.ollamaTag;
  return (
    <div className="rec-card">
      {decision.source === 'rule' && (
        <p className="rec-fallback" role="note">
          Gemini를 쓰지 못해 테스트 점수 순서로 골랐어요
          {decision.fallbackReason &&
            `. ${reasonText(decision.fallbackReason)}`}
        </p>
      )}
      <div className="rec-item">
        <header className="rec-head">
          <strong>최종 선택: {tag}</strong>
          <span className="chip status-ok">결정</span>
        </header>
        <p>{decision.reason}</p>
        {decision.ranking.length > 1 && (
          <ol className="nav-desc">
            {decision.ranking.map((r) => (
              <li key={r.ollamaTag}>
                {r.ollamaTag}
                {r.reason && ` — ${r.reason}`}
              </li>
            ))}
          </ol>
        )}
        {onChoose && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onChoose(tag)}
          >
            이 모델로 해결하기
          </button>
        )}
      </div>
    </div>
  );
}
