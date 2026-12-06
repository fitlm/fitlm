import type { ChatMessage } from '../../hooks/use-chat';

// 메시지별 추론 기록 (F5-5). 값이 없으면 '–'로 보여 준다
const ROWS: { label: string; value: (m: ChatMessage) => string | null }[] = [
  { label: '모델', value: (m) => m.model },
  { label: '입력 토큰', value: (m) => m.promptTokens?.toString() ?? null },
  { label: '출력 토큰', value: (m) => m.completionTokens?.toString() ?? null },
  { label: '첫 토큰까지', value: (m) => ms(m.ttftMs) },
  { label: '전체 시간', value: (m) => ms(m.latencyMs) },
  { label: '모델 로딩', value: (m) => ms(m.loadMs) },
  { label: '토큰/초', value: (m) => m.tokensPerSec?.toFixed(1) ?? null },
  { label: '종료 이유', value: (m) => m.finishReason },
];

function ms(v: number | null) {
  return v === null ? null : `${(v / 1000).toFixed(2)}초`;
}

export function TracePanel({
  message,
  onClose,
}: {
  message: ChatMessage;
  onClose: () => void;
}) {
  return (
    <aside className="card trace-panel" aria-label="추론 기록">
      <header className="rec-head">
        <h2 className="card-title">추론 기록</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="추론 기록 닫기"
          onClick={onClose}
        >
          ✕
        </button>
      </header>
      <dl className="trace-list">
        {ROWS.map((row) => (
          <div key={row.label} className="trace-row">
            <dt>{row.label}</dt>
            <dd>{row.value(message) ?? '–'}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
