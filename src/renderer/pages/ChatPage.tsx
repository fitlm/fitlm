import { reasonText } from '../components/chat/fallback';
import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { CompareCard } from '../components/chat/CompareCard';
import { DecisionCard } from '../components/chat/DecisionCard';
import { RecommendationCard } from '../components/chat/RecommendationCard';
import { SessionList } from '../components/chat/SessionList';
import { ExplainPanel } from '../components/chat/ExplainPanel';
import { MessageText } from '../components/chat/MessageText';
import { PlaygroundPanel } from '../components/chat/PlaygroundPanel';
import { DEFAULT_CONTEXT } from '../components/model-settings';
import { ModelSettingsDialog } from '../components/ModelSettingsDialog';
import { STAGES, STAGE_LABEL, STAGE_NOTICE } from '../components/chat/stage';
import { TracePanel } from '../components/chat/TracePanel';
import { MESSAGE_MAX_LENGTH, useChat } from '../hooks/use-chat';
import { useCompare } from '../hooks/use-compare';
import { formatContext, pullPercent } from '../format';
import type {
  ChatCompareStep,
  ChatMessage,
  InstalledPullProgress,
  TestRunId,
} from '../../shared/ipc';

// 기능명세서 8장 화면: 왼쪽 세션 목록, 위 단계 표시줄, 가운데 대화, 아래 입력창
export function ChatPage() {
  const chat = useChat();
  const compare = useCompare(chat.reloadSession);
  const [draft, setDraft] = useState('');
  const [traceId, setTraceId] = useState<number | null>(null);
  const [compareTab, setCompareTab] = useState<'ab' | 'playground'>('ab');
  const session = chat.selected;
  const traceMessage = session?.messages.find((m) => m.id === traceId) ?? null;
  const inCompare = session?.stage === 'compare';
  const job = compare.job?.sessionId === session?.id ? compare.job : null;
  // 다시 추천받으면 카드가 여러 장일 수 있다. Main은 마지막 추천 후보만 비교하게 한다
  const lastRecId = session?.messages.findLast(
    (m) => m.kind === 'recommendation',
  )?.id;
  // 다시 시도·이어서 쓰기는 대화의 마지막 답에만 띄운다
  const lastId = session?.messages.at(-1)?.id;
  // 실행 설정(F4-6) 창. raiseFrom은 "길이 제한 늘리기"(F5-6)로 열 때 지금 쓰는 문맥 길이다
  const [settingsFor, setSettingsFor] = useState<{
    tag: string;
    raiseFrom?: number;
  } | null>(null);
  // 실행 설정이 없을 때 해결 대화가 쓰는 문맥 길이(Main chatContextLength와 같은 규칙, 최소 8K)
  const sessionContext = Math.max(
    session?.intake?.contextLength ?? DEFAULT_CONTEXT,
    DEFAULT_CONTEXT,
  );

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

          {/* 해결 대화 상단의 모델 이름과 실행 설정 톱니바퀴(F4-6) */}
          {session.stage === 'solve' && session.chosenOllamaTag && (
            <div className="filter-row">
              <span className="chip chip-local">{session.chosenOllamaTag}</span>
              <button
                type="button"
                className="link-btn"
                aria-label={`${session.chosenOllamaTag} 실행 설정`}
                title="실행 설정"
                onClick={() =>
                  setSettingsFor({ tag: session.chosenOllamaTag ?? '' })
                }
              >
                ⚙ 실행 설정
              </button>
            </div>
          )}

          {inCompare && (
            <div className="filter-row" role="tablist" aria-label="비교 보기">
              {(
                [
                  ['ab', 'A/B 비교'],
                  ['playground', '직접 질문해 보기'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={compareTab === value}
                  className={`btn ${compareTab === value ? 'btn-primary' : ''}`}
                  onClick={() => setCompareTab(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {/* 비교 화면 옆 탭의 플레이그라운드(F1-10). 대화 목록 대신 보여 준다 */}
          {inCompare && compareTab === 'playground' && (
            <div className="chat-messages">
              <PlaygroundPanel
                key={session.id}
                preferredTags={
                  session.messages
                    .findLast((m) => m.kind === 'recommendation')
                    ?.recommendation?.candidates.flatMap(
                      (c) => c.ollamaTag ?? [],
                    ) ?? []
                }
              />
            </div>
          )}

          <div
            className="chat-messages"
            aria-live="polite"
            hidden={inCompare && compareTab === 'playground'}
          >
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
                onChoose={inCompare ? chat.startSolve : undefined}
                onCompare={
                  inCompare && m.id === lastRecId
                    ? (tags) => void compare.start(session.id, tags)
                    : undefined
                }
                comparing={job !== null}
                onDecide={
                  inCompare &&
                  session.decisionId === null &&
                  job === null &&
                  !chat.busy
                    ? chat.decide
                    : undefined
                }
                onRetry={
                  m.id === lastId && m.error && !inCompare && !chat.busy
                    ? chat.retry
                    : undefined
                }
                onContinue={
                  m.id === lastId && !inCompare && !chat.busy
                    ? () => void chat.send(CONTINUE_TEXT)
                    : undefined
                }
                onRaiseLimit={
                  m.provider === 'ollama' && m.model
                    ? () =>
                        setSettingsFor({
                          tag: m.model ?? '',
                          raiseFrom: sessionContext,
                        })
                    : undefined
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
            {job && (
              <CompareStatus
                step={job.step}
                pulls={job.tags.flatMap((t) => compare.pulls[t] ?? [])}
                onCancel={compare.cancel}
              />
            )}
            {inCompare && compare.notice && (
              <p className="form-error" role="alert">
                {compare.notice}
              </p>
            )}
          </div>

          {settingsFor && (
            <ModelSettingsDialog
              key={`${settingsFor.tag}|${settingsFor.raiseFrom ?? ''}`}
              ollamaTag={settingsFor.tag}
              defaultNote={`해결 대화 ${formatContext(sessionContext)}, 플레이그라운드 8K`}
              raiseFrom={settingsFor.raiseFrom}
              onClose={() => setSettingsFor(null)}
            />
          )}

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
            {chat.generating ? (
              <button type="button" className="btn" onClick={chat.cancel}>
                멈추기
              </button>
            ) : (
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
            )}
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

// 비교 작업 진행 상황 (F4-4 받기 진행률). 테스트 진행률은 비교 카드가 보여 준다
function CompareStatus({
  step,
  pulls,
  onCancel,
}: {
  step: ChatCompareStep | null;
  pulls: InstalledPullProgress[];
  onCancel: () => void;
}) {
  return (
    <div className="rec-item" role="status">
      <div className="rec-head">
        <strong>
          {step === 'pull'
            ? '모델 받는 중'
            : step === 'test'
              ? '테스트하는 중'
              : '비교를 준비하는 중'}
        </strong>
        <button type="button" className="btn" onClick={onCancel}>
          취소
        </button>
      </div>
      {step === 'pull' &&
        pulls.map((p) => {
          const pct = pullPercent(p);
          return (
            <div key={p.ollamaTag}>
              <div className="nav-desc">
                {p.ollamaTag} ·{' '}
                {p.status === 'success'
                  ? '완료'
                  : p.totalBytes
                    ? `${pct}%`
                    : p.status}
              </div>
              <div
                className="usage-bar"
                role="progressbar"
                aria-label={`${p.ollamaTag} 받기 진행률`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
              >
                <span
                  className="usage-fill status-ok"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
    </div>
  );
}

// F5-6 "이어서 쓰기"가 보내는 사용자 메시지
const CONTINUE_TEXT = '이어서 계속 작성해 줘';

function MessageItem({
  message,
  problemSummary,
  selected,
  onTrace,
  onChoose,
  onCompare,
  comparing,
  onDecide,
  onRetry,
  onContinue,
  onRaiseLimit,
}: {
  message: ChatMessage;
  problemSummary: string | null;
  selected: boolean;
  onTrace: () => void;
  onChoose?: (ollamaTag: string) => void;
  onCompare?: (ollamaTags: string[]) => void;
  comparing: boolean;
  onDecide?: (runId: TestRunId) => void;
  onRetry?: () => void;
  onContinue?: () => void;
  // F5-6 "길이 제한 늘리기": 그 모델의 실행 설정(F4-6)을 문맥 길이를 늘린 값으로 연다
  onRaiseLimit?: () => void;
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

  const runId = message.kind === 'compare' ? parseRunId(message.content) : null;
  // 문맥 길이를 넘어 오래된 해결 메시지를 빼고 보냈으면 Main이 뺀 개수를 options에 남긴다(F5-4)
  const dropped = message.options?.droppedMessages;
  // 앱 카드(추천·비교·결정)는 provider가 null이고 추론 기록도 없다(shared/ipc.ts ChatMessage)
  const who =
    message.provider === 'ollama'
      ? `${message.model ?? '로컬 모델'} · 내 PC`
      : message.provider === 'gemini'
        ? 'Gemini'
        : 'FitLM';

  return (
    <div className={`msg msg-assistant ${selected ? 'is-selected' : ''}`}>
      <div className="msg-head">
        <span
          className={`chip ${message.provider === 'gemini' ? 'chip-primary' : 'chip-local'}`}
        >
          {who}
        </span>
        {message.provider && (
          <button type="button" className="link-btn" onClick={onTrace}>
            추론 기록
          </button>
        )}
      </div>
      {typeof dropped === 'number' && dropped > 0 && (
        <p className="nav-desc" role="note">
          앞 대화 일부({dropped}개)를 모델이 보지 못합니다. 문맥 길이를 넘어
          오래된 메시지부터 빼고 보냈어요.
        </p>
      )}
      {/* 카드 메시지의 content는 가리키는 id의 JSON이라 보여 주지 않는다(db-schema 6.8) */}
      {message.kind === 'text' && <MessageText text={message.content} />}
      {message.kind === 'recommendation' && message.recommendation && (
        <RecommendationCard
          recommendation={message.recommendation}
          onCompare={onCompare}
          onChoose={onCompare ? onChoose : undefined}
          comparing={comparing}
        />
      )}
      {runId !== null && <CompareCard runId={runId} onDecide={onDecide} />}
      {message.kind === 'decision' && message.decision && (
        <DecisionCard decision={message.decision} onChoose={onChoose} />
      )}
      {/* 앱은 생성 길이 한도를 보내지 않아 잘림 원인은 문맥 길이다(명세 F5-6) */}
      {message.finishReason === 'length' && (
        <p className="msg-error" role="note">
          답이 길이 제한으로 끊겼어요.
          {onContinue && (
            <>
              {' '}
              <button type="button" className="link-btn" onClick={onContinue}>
                이어서 쓰기
              </button>
            </>
          )}
          {onRaiseLimit && (
            <>
              {' '}
              <button type="button" className="link-btn" onClick={onRaiseLimit}>
                길이 제한 늘리기
              </button>
            </>
          )}
        </p>
      )}
      {message.error && (
        <p className="msg-error" role="alert">
          답을 받지 못했어요. {reasonText(message.error)}
          {onRetry && (
            <>
              {' '}
              <button type="button" className="link-btn" onClick={onRetry}>
                다시 시도
              </button>
            </>
          )}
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

// 비교 카드의 content는 { runId } JSON이다(db-schema 6.8). 형식이 다르면 카드를 그리지 않는다
function parseRunId(content: string): TestRunId | null {
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === 'object' &&
      parsed !== null &&
      'runId' in parsed &&
      typeof parsed.runId === 'number'
      ? parsed.runId
      : null;
  } catch {
    return null;
  }
}
