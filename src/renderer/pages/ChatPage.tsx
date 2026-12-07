import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { RecommendationCard } from '../components/chat/RecommendationCard';
import { SessionList } from '../components/chat/SessionList';
import { ExplainPanel } from '../components/chat/ExplainPanel';
import { STAGES, STAGE_LABEL, STAGE_NOTICE } from '../components/chat/stage';
import { TracePanel } from '../components/chat/TracePanel';
import { Placeholder } from '../components/Page';
import { MESSAGE_MAX_LENGTH, useChat } from '../hooks/use-chat';
import type { ChatMessage } from '../../shared/ipc';

// 기능명세서 8장 화면: 왼쪽 세션 목록, 위 단계 표시줄, 가운데 대화, 아래 입력창
export function ChatPage() {
  const chat = useChat();
  const [draft, setDraft] = useState('');
  const [traceId, setTraceId] = useState<number | null>(null);
  const session = chat.selected;
  const traceMessage = session?.messages.find((m) => m.id === traceId) ?? null;

  // 저장에 실패하면 입력한 글을 남겨 다시 보낼 수 있게 한다
  async function submit() {
    if (!draft.trim() || chat.busy) return;
    if (await chat.send(draft)) setDraft('');
  }

  const errorLine = chat.error && (
    <p className="form-error" role="alert">
      {chat.error}
    </p>
  );

  // Enter로 보내고 Shift+Enter로 줄바꿈. 한글 조합 중 Enter는 무시한다
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <div className={`chat ${traceMessage ? 'with-trace' : ''}`}>
      <SessionList
        sessions={chat.sessions}
        selectedId={session?.id ?? null}
        onSelect={(id) => {
          chat.select(id);
          setTraceId(null);
        }}
        onCreate={chat.createSession}
        onDelete={chat.deleteSession}
      />

      {session ? (
        <section className="card chat-body" aria-label="대화">
          <ol className="stage-bar" aria-label="진행 단계">
            {STAGES.map((stage, i) => (
              <li
                key={stage}
                aria-current={stage === session.stage ? 'step' : undefined}
              >
                <span className="chip">{STAGE_LABEL[stage]}</span>
                {i < STAGES.length - 1 && <span aria-hidden="true"> → </span>}
              </li>
            ))}
          </ol>

          <div className="chat-messages" aria-live="polite">
            {session.messages.length === 0 && (
              <p className="chat-empty">
                풀고 싶은 문제를 적어 주세요. Gemini가 몇 가지를 물어본 뒤 내
                PC에 맞는 모델을 추천해 드려요.
              </p>
            )}
            {session.messages.map((m) => (
              <MessageItem
                key={m.id}
                message={m}
                problemSummary={session.problemSummary}
                selected={m.id === traceId}
                onTrace={() => setTraceId(m.id)}
                onChoose={
                  session.stage === 'compare' ? chat.startSolve : undefined
                }
              />
            ))}
            {chat.busy && (
              <p className="chat-typing" role="status">
                답을 만드는 중…
              </p>
            )}
            {session.stage === 'consult' &&
              session.intake?.ready &&
              !chat.busy && (
                <button
                  type="button"
                  className="btn btn-primary chat-cta"
                  onClick={chat.requestRecommendation}
                >
                  이 내용으로 모델 추천 받기
                </button>
              )}
            {session.stage === 'compare' && (
              <Placeholder>
                설치 진행률(F4-4) · 테스트 진행률(F1-6) · A/B 비교(F1-7) · 최종
                결정(F1-8) 카드가 들어올 자리
              </Placeholder>
            )}
          </div>

          {errorLine}
          <p className="chat-notice">{STAGE_NOTICE[session.stage]}</p>
          <div className="chat-input">
            <textarea
              aria-label="메시지 입력"
              placeholder={
                session.stage === 'compare'
                  ? '비교 단계에서는 메시지를 보낼 수 없어요'
                  : '메시지를 입력하세요 (Enter 보내기, Shift+Enter 줄바꿈)'
              }
              value={draft}
              maxLength={MESSAGE_MAX_LENGTH}
              disabled={session.stage === 'compare'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                chat.busy || !draft.trim() || session.stage === 'compare'
              }
              onClick={submit}
            >
              보내기
            </button>
          </div>
        </section>
      ) : (
        <section className="card chat-body chat-empty-state">
          <p>왼쪽에서 대화를 고르거나 새 대화를 시작하세요.</p>
          {errorLine}
          <button
            type="button"
            className="btn btn-primary"
            onClick={chat.createSession}
          >
            새 대화
          </button>
        </section>
      )}

      {traceMessage && (
        <TracePanel message={traceMessage} onClose={() => setTraceId(null)} />
      )}
    </div>
  );
}

function MessageItem({
  message,
  problemSummary,
  selected,
  onTrace,
  onChoose,
}: {
  message: ChatMessage;
  problemSummary: string | null;
  selected: boolean;
  onTrace: () => void;
  onChoose?: (ollamaTag: string) => void;
}) {
  // 단계가 바뀌는 자리의 구분선 (F5-4)
  if (message.kind === 'handoff') {
    return (
      <div className="handoff" role="separator">
        <span>{message.content}</span>
        {problemSummary && (
          <details>
            <summary>Gemini가 정리한 문제 요약을 넘겼습니다</summary>
            <p>{problemSummary}</p>
          </details>
        )}
      </div>
    );
  }

  if (message.role === 'user') {
    return <div className="msg msg-user">{message.content}</div>;
  }

  const who =
    message.provider === 'ollama'
      ? `${message.model ?? '로컬 모델'} · 내 PC`
      : 'Gemini';

  return (
    <div className={`msg msg-assistant ${selected ? 'is-selected' : ''}`}>
      <div className="msg-head">
        <span
          className={`chip ${message.provider === 'ollama' ? 'chip-local' : 'chip-primary'}`}
        >
          {who}
        </span>
        <button type="button" className="link-btn" onClick={onTrace}>
          추론 기록
        </button>
      </div>
      {/* 카드 메시지의 content는 가리키는 id의 JSON이라 보여 주지 않는다(db-schema 6.8) */}
      {message.kind === 'text' && <p className="msg-text">{message.content}</p>}
      {message.kind === 'recommendation' && message.recommendation && (
        <RecommendationCard
          recommendation={message.recommendation}
          onChoose={onChoose}
        />
      )}
      {message.error && (
        <p className="msg-error" role="alert">
          답을 받지 못했어요 ({message.error})
        </p>
      )}
      {/* Gemini 추천은 이유가 카드에 이미 있다. 규칙 추천일 때만 로컬 모델에 설명을 맡긴다(F1-4) */}
      {message.recommendation?.source === 'rule' && (
        <ExplainPanel
          recommendationId={message.recommendation.recommendationId}
        />
      )}
    </div>
  );
}
