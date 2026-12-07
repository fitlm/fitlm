import type { ChatSessionSummary } from '../../../shared/ipc';
import { STAGE_LABEL } from './stage';

export function SessionList({
  sessions,
  selectedId,
  onSelect,
  onCreate,
  onDelete,
}: {
  sessions: ChatSessionSummary[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onCreate: () => void;
  onDelete: (id: number) => void;
}) {
  return (
    <aside className="card chat-sessions" aria-label="대화 세션">
      <button type="button" className="btn btn-primary" onClick={onCreate}>
        새 대화
      </button>

      {sessions.length === 0 ? (
        <p className="chat-empty">아직 대화가 없어요.</p>
      ) : (
        <ul className="session-list">
          {sessions.map((s) => (
            <li key={s.id} className="session-row">
              <button
                type="button"
                className="session-item"
                aria-current={s.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(s.id)}
              >
                <span className="session-title">{s.title || '새 대화'}</span>
                <span className="session-meta">
                  <span className={`chip stage-${s.stage}`}>
                    {STAGE_LABEL[s.stage]}
                  </span>
                  {s.chosenOllamaTag && <span>{s.chosenOllamaTag}</span>}
                </span>
                <span className="session-time">
                  {new Date(s.updatedAt).toLocaleString('ko-KR', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`${s.title || '새 대화'} 대화 삭제`}
                onClick={() => {
                  if (
                    window.confirm(
                      '이 대화를 지울까요? 설치한 모델은 지우지 않아요.',
                    )
                  )
                    onDelete(s.id);
                }}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
