import type { RecommendationId } from '../../../shared/ipc';
import { useExplain } from '../../hooks/use-explain';

const SOURCE_LABEL = {
  gemini: 'Gemini 요약',
  ollama: '내 PC 모델이 쓴 설명',
  template: '기본 설명',
} as const;

// 추천 이유 패널 (F1-4). 규칙 추천이면 로컬 모델이 이유를 스트리밍으로 쓴다
export function ExplainPanel({
  recommendationId,
}: {
  recommendationId: RecommendationId;
}) {
  const { text, source, loading, error, explain, cancel } =
    useExplain(recommendationId);

  if (!loading && !text && !error)
    return (
      <button type="button" className="link-btn" onClick={explain}>
        추천 이유 자세히 보기
      </button>
    );

  return (
    <div className="rec-item" aria-live="polite">
      <div className="rec-head">
        <strong>추천 이유</strong>
        {source && <span className="chip">{SOURCE_LABEL[source]}</span>}
        {loading && (
          <button type="button" className="btn" onClick={cancel}>
            멈추기
          </button>
        )}
      </div>
      {loading && !text && <p className="muted">이유를 정리하는 중…</p>}
      {text && <p className="msg-text">{text}</p>}
      {source === 'template' && (
        <p className="nav-desc">
          Ollama가 꺼져 있거나 응답이 늦어 기본 설명을 보여 드려요.
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}{' '}
          <button type="button" className="link-btn" onClick={explain}>
            다시 시도
          </button>
        </p>
      )}
    </div>
  );
}
