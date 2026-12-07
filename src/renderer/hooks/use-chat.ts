import { useEffect, useState } from 'react';
import type {
  ChatSessionDetail,
  ChatSessionId,
  ChatSessionSummary,
  TestRunId,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// Main의 CHAT_TEXT_MAX와 같은 값. 넘으면 Main이 VALIDATION_ERROR를 돌려준다
export const MESSAGE_MAX_LENGTH = 8000;

export function useChat() {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [selected, setSelected] = useState<ChatSessionDetail | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 답이 생성 중인 메시지는 finishReason이 null이다. 세션을 다시 열어도 생성 중임을 알 수 있다
  const generating =
    selected?.messages.some(
      (m) => m.role === 'assistant' && m.finishReason === null,
    ) ?? false;
  const busy = pending || generating;

  useEffect(() => {
    void (async () => {
      const res = await window.fitlm.chat.listSessions();
      if (!res.ok) return setError(errorMessage(res.code));
      setSessions(res.data.items);
      const first = res.data.items[0];
      if (first) await openSession(first.id);
    })();

    return window.fitlm.chat.onSendChunk((chunk) => {
      if (chunk.done) {
        // 상담 답이 끝나면 Main이 intake·제목을 바꾸므로 세션을 통째로 다시 읽는다
        void reloadSession(chunk.sessionId);
        void refreshList();
        return;
      }
      setSelected((s) =>
        s?.id === chunk.sessionId
          ? {
              ...s,
              messages: s.messages.map((m) =>
                m.id === chunk.messageId
                  ? { ...m, content: m.content + chunk.text }
                  : m,
              ),
            }
          : s,
      );
    });
  }, []);

  async function refreshList() {
    const res = await window.fitlm.chat.listSessions();
    if (res.ok) setSessions(res.data.items);
    else setError(errorMessage(res.code));
  }

  async function openSession(sessionId: ChatSessionId) {
    const res = await window.fitlm.chat.getSession({ sessionId });
    if (res.ok) return setSelected(res.data);
    setError(errorMessage(res.code));
    if (res.code === 'SESSION_NOT_FOUND') {
      setSelected(null);
      await refreshList();
    }
  }

  // 기다리는 사이 사용자가 다른 세션을 골랐으면 덮어쓰지 않는다
  async function reloadSession(sessionId: ChatSessionId) {
    const res = await window.fitlm.chat.getSession({ sessionId });
    if (!res.ok) return setError(errorMessage(res.code));
    setSelected((s) => (s?.id === sessionId ? res.data : s));
  }

  async function select(sessionId: ChatSessionId) {
    setError(null);
    await openSession(sessionId);
  }

  async function createSession() {
    setError(null);
    const res = await window.fitlm.chat.createSession({});
    if (!res.ok) return setError(errorMessage(res.code));
    setSelected(res.data);
    await refreshList();
  }

  async function deleteSession(sessionId: ChatSessionId) {
    setError(null);
    const res = await window.fitlm.chat.deleteSession({ sessionId });
    if (!res.ok) return setError(errorMessage(res.code));
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    setSelected((s) => (s?.id === sessionId ? null : s));
  }

  // 사용자 메시지가 저장되면 true. 답은 onSendChunk로 따로 온다
  async function send(text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (!selected || busy || !trimmed || trimmed.length > MESSAGE_MAX_LENGTH)
      return false;
    const sessionId = selected.id;
    setError(null);
    setPending(true);
    const res = await window.fitlm.chat.send({ sessionId, text: trimmed });
    // shortcut: 아래 다시 읽기가 끝나기 전에 온 해결 대화 조각은 화면에서 빠질 수 있고 done 때 맞춰진다, 답 앞부분이 비어 보이면 조각을 messageId별로 모아 두기
    if (res.ok) await reloadSession(sessionId);
    else setError(errorMessage(res.code));
    setPending(false);
    return res.ok;
  }

  // 마지막 답이 실패했을 때 직전 사용자 메시지를 다시 보낸다(F5-2). 재시도 채널이 없어 메시지가 한 번 더 저장된다
  async function retry() {
    const text = selected?.messages.findLast((m) => m.role === 'user')?.content;
    if (text) await send(text);
  }

  // 생성 중인 답을 멈춘다. Main이 메시지를 cancelled로 끝내고 done 조각을 보낸다
  async function cancel() {
    if (!selected) return;
    const res = await window.fitlm.chat.cancelSend({ sessionId: selected.id });
    if (!res.ok) setError(errorMessage(res.code));
  }

  async function requestRecommendation() {
    if (!selected) return;
    const sessionId = selected.id;
    setError(null);
    setPending(true);
    const res = await window.fitlm.chat.recommend({ sessionId });
    if (res.ok) {
      await reloadSession(sessionId);
      await refreshList();
    } else
      setError(
        // 저장된 PC 사양이 없을 때도 VALIDATION_ERROR가 온다(shared/ipc.ts chat.recommend)
        res.code === 'VALIDATION_ERROR'
          ? 'PC 사양을 아직 확인하지 못했어요. 설정 > 내 PC에서 "다시 감지"를 눌러 주세요.'
          : errorMessage(res.code),
      );
    setPending(false);
  }

  // 테스트 결과로 최종 모델을 정한다(F1-8). 결정 카드는 Main이 대화에 남긴다
  async function decide(runId: TestRunId) {
    if (!selected || selected.recommendationId === null) return;
    const { id: sessionId, recommendationId } = selected;
    setError(null);
    setPending(true);
    const res = await window.fitlm.recommend.decide({
      recommendationId,
      runId,
      sessionId,
    });
    if (res.ok) await reloadSession(sessionId);
    else setError(errorMessage(res.code));
    setPending(false);
  }

  async function startSolve(ollamaTag: string) {
    if (!selected) return;
    setError(null);
    const res = await window.fitlm.chat.startSolve({
      sessionId: selected.id,
      ollamaTag,
    });
    if (!res.ok) return setError(errorMessage(res.code));
    setSelected(res.data);
    await refreshList();
  }

  return {
    sessions,
    selected,
    busy,
    generating,
    error,
    select,
    createSession,
    deleteSession,
    send,
    cancel,
    retry,
    requestRecommendation,
    decide,
    startSolve,
    reloadSession,
  };
}
