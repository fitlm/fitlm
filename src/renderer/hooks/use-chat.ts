import { useState } from 'react';
import type { FallbackReason, RecommendationResponse } from '../../shared/ipc';

// 기능명세서 8장 F5-1·F5-5의 모양 그대로 둔다.
// shortcut: chat:* 채널이 아직 src/shared/ipc.ts에 없어 렌더러에 임시로 정의했다. 백엔드가 채널을 추가하면 이 타입을 지우고 ipc.ts 타입을 import한다
export type ChatStage = 'consult' | 'compare' | 'solve';
export type ChatMessageKind =
  | 'text'
  | 'recommendation'
  | 'compare'
  | 'decision'
  | 'handoff';

export type ChatMessage = {
  id: number;
  sessionId: number;
  role: 'user' | 'assistant' | 'system';
  kind: ChatMessageKind;
  content: string;
  stage: ChatStage;
  provider: 'gemini' | 'ollama' | null;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  ttftMs: number | null;
  latencyMs: number | null;
  loadMs: number | null;
  tokensPerSec: number | null;
  finishReason: 'stop' | 'length' | 'cancelled' | 'error' | null;
  error: FallbackReason | 'OLLAMA_TIMEOUT' | 'OLLAMA_UNAVAILABLE' | null;
  createdAt: string;
  // kind가 recommendation일 때 카드에 그릴 추천 결과
  recommendation?: RecommendationResponse;
};

export type ChatIntake = {
  ready: boolean;
  title: string | null;
  purpose: string | null;
  language: string | null;
  contextLength: number;
  problemSummary: string | null;
};

export type ChatSessionSummary = {
  id: number;
  title: string;
  stage: ChatStage;
  chosenOllamaTag: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChatSessionDetail = ChatSessionSummary & {
  intake: ChatIntake | null;
  problemSummary: string | null;
  messages: ChatMessage[];
};

export const MESSAGE_MAX_LENGTH = 8000;

// ---- 임시 데이터 (백엔드 연결 전 화면 확인용) ----

let nextId = 100;
const now = () => new Date().toISOString();

function makeMessage(
  sessionId: number,
  stage: ChatStage,
  fields: Partial<ChatMessage> & Pick<ChatMessage, 'role' | 'content'>,
): ChatMessage {
  return {
    id: nextId++,
    sessionId,
    kind: 'text',
    stage,
    provider: null,
    model: null,
    promptTokens: null,
    completionTokens: null,
    ttftMs: null,
    latencyMs: null,
    loadMs: null,
    tokensPerSec: null,
    finishReason: null,
    error: null,
    createdAt: now(),
    ...fields,
  };
}

const MOCK_RECOMMENDATION: RecommendationResponse = {
  recommendationId: 1,
  source: 'gemini',
  fallbackReason: null,
  summary:
    '코드 리뷰처럼 긴 코드를 읽는 작업이라 문맥 길이와 코딩 성능을 함께 봤어요.',
  candidates: [
    {
      modelId: 'qwen2-5-coder-7b',
      model: 'Qwen2.5 Coder 7B',
      quantization: 'Q4_K_M',
      requiredBytes: 6_200_000_000,
      usagePct: 72.4,
      status: 'ok',
      languages: ['ko', 'en'],
      score: 1210,
      ollamaTag: 'qwen2.5-coder:7b',
      reason: '코딩 작업 점수가 높고 내 PC 메모리에 여유 있게 들어가요.',
    },
    {
      modelId: 'llama3-1-8b',
      model: 'Llama 3.1 8B',
      quantization: 'Q4_K_M',
      requiredBytes: 7_400_000_000,
      usagePct: 88.1,
      status: 'tight',
      languages: ['en'],
      score: 1175,
      ollamaTag: 'llama3.1:8b',
      reason:
        '범용 성능이 좋지만 메모리가 빠듯해 일부가 CPU로 넘어갈 수 있어요.',
    },
  ],
};

function initialSessions(): ChatSessionDetail[] {
  const solveId = 1;
  const consultId = 2;
  return [
    {
      id: consultId,
      title: '회사 회의록 요약하기',
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: now(),
      updatedAt: now(),
      intake: null,
      problemSummary: null,
      messages: [
        makeMessage(consultId, 'consult', {
          role: 'user',
          content: '매주 회의록을 요약하고 싶어요.',
        }),
        makeMessage(consultId, 'consult', {
          role: 'assistant',
          provider: 'gemini',
          model: 'gemini',
          content:
            '회의록은 주로 어떤 언어로 작성되나요? 한 번에 요약할 회의록 길이도 알려 주세요.',
          promptTokens: 412,
          completionTokens: 38,
          latencyMs: 1830,
          finishReason: 'stop',
        }),
      ],
    },
    {
      id: solveId,
      title: '파이썬 코드 리뷰',
      stage: 'solve',
      chosenOllamaTag: 'qwen2.5-coder:7b',
      createdAt: now(),
      updatedAt: now(),
      intake: null,
      problemSummary:
        '사용자는 파이썬 백엔드 코드의 리뷰를 원한다. 한국어로 설명을 원하고, 한 번에 300줄 정도를 다룬다.',
      messages: [
        makeMessage(solveId, 'consult', {
          role: 'user',
          content: '파이썬 코드 리뷰를 도와줄 모델이 필요해요.',
        }),
        makeMessage(solveId, 'compare', {
          role: 'assistant',
          kind: 'recommendation',
          provider: 'gemini',
          model: 'gemini',
          content: '내 PC에서 돌릴 수 있는 후보를 골랐어요.',
          recommendation: MOCK_RECOMMENDATION,
        }),
        makeMessage(solveId, 'solve', {
          role: 'system',
          kind: 'handoff',
          content: 'qwen2.5-coder:7b',
        }),
        makeMessage(solveId, 'solve', {
          role: 'user',
          content: '이 함수가 왜 느린지 봐 줄래?',
        }),
        makeMessage(solveId, 'solve', {
          role: 'assistant',
          provider: 'ollama',
          model: 'qwen2.5-coder:7b',
          content:
            '반복문 안에서 매번 리스트를 새로 만들고 있어요. 반복문 밖으로 빼면 빨라집니다.',
          promptTokens: 230,
          completionTokens: 41,
          ttftMs: 640,
          latencyMs: 2100,
          loadMs: 1200,
          tokensPerSec: 28.3,
          finishReason: 'stop',
        }),
      ],
    },
  ];
}

const MOCK_REPLY_MS = 800;

// shortcut: window.fitlm.chat 대신 메모리 안의 임시 데이터로 동작한다. chat:* 채널이 생기면 각 함수 안을 IPC 호출로 바꾸고, IpcResult ok:false를 error 상태로 넘긴다
export function useChat() {
  const [sessions, setSessions] =
    useState<ChatSessionDetail[]>(initialSessions);
  const [selectedId, setSelectedId] = useState<number | null>(1);
  const [busy, setBusy] = useState(false);

  const selected = sessions.find((s) => s.id === selectedId) ?? null;

  function update(
    id: number,
    change: (s: ChatSessionDetail) => ChatSessionDetail,
  ) {
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...change(s), updatedAt: now() } : s)),
    );
  }

  function createSession() {
    const id = nextId++;
    const session: ChatSessionDetail = {
      id,
      title: '새 대화',
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: now(),
      updatedAt: now(),
      intake: null,
      problemSummary: null,
      messages: [],
    };
    setSessions((prev) => [session, ...prev]);
    setSelectedId(id);
  }

  function deleteSession(id: number) {
    setSessions((prev) => prev.filter((s) => s.id !== id));
    if (selectedId === id) setSelectedId(null);
  }

  function send(text: string) {
    const trimmed = text.trim();
    if (!selected || busy || !trimmed || trimmed.length > MESSAGE_MAX_LENGTH)
      return;
    const { id, stage, chosenOllamaTag } = selected;
    const userCount =
      selected.messages.filter((m) => m.role === 'user').length + 1;

    update(id, (s) => ({
      ...s,
      // 제목은 첫 사용자 메시지 앞 30자 (F5-1)
      title: s.messages.length === 0 ? trimmed.slice(0, 30) : s.title,
      messages: [
        ...s.messages,
        makeMessage(id, stage, { role: 'user', content: trimmed }),
      ],
    }));
    setBusy(true);

    setTimeout(() => {
      const fromGemini = stage !== 'solve';
      const reply = makeMessage(id, stage, {
        role: 'assistant',
        provider: fromGemini ? 'gemini' : 'ollama',
        model: fromGemini ? 'gemini' : chosenOllamaTag,
        content: fromGemini
          ? '알겠어요. 필요한 정보를 정리했어요. 아래 버튼으로 모델 추천을 받아 보세요.'
          : '(임시 응답) 로컬 모델 답변이 여기에 스트리밍으로 표시됩니다.',
        promptTokens: 120,
        completionTokens: 32,
        ttftMs: fromGemini ? null : 500,
        latencyMs: 1500,
        tokensPerSec: fromGemini ? null : 25.1,
        finishReason: 'stop',
      });
      update(id, (s) => ({
        ...s,
        messages: [...s.messages, reply],
        // 임시: 사용자가 두 번 말하면 상담이 끝났다고 본다
        intake:
          fromGemini && userCount >= 2
            ? {
                ready: true,
                title: s.title,
                purpose: 'summarize',
                language: 'ko',
                contextLength: 8192,
                problemSummary: s.title,
              }
            : s.intake,
      }));
      setBusy(false);
    }, MOCK_REPLY_MS);
  }

  function requestRecommendation() {
    if (!selected) return;
    const { id } = selected;
    update(id, (s) => ({
      ...s,
      stage: 'compare',
      messages: [
        ...s.messages,
        makeMessage(id, 'compare', {
          role: 'assistant',
          kind: 'recommendation',
          provider: 'gemini',
          model: 'gemini',
          content: '내 PC에서 돌릴 수 있는 후보를 골랐어요.',
          recommendation: MOCK_RECOMMENDATION,
        }),
      ],
    }));
  }

  // 임시: 실제로는 설치 → 테스트 → 결정(F5-3)을 거친 뒤 startSolve를 부른다
  function startSolve(ollamaTag: string) {
    if (!selected) return;
    const { id } = selected;
    update(id, (s) => ({
      ...s,
      stage: 'solve',
      chosenOllamaTag: ollamaTag,
      problemSummary: s.problemSummary ?? s.intake?.problemSummary ?? null,
      messages: [
        ...s.messages,
        makeMessage(id, 'solve', {
          role: 'system',
          kind: 'handoff',
          content: ollamaTag,
        }),
      ],
    }));
  }

  return {
    sessions,
    selected,
    busy,
    select: setSelectedId,
    createSession,
    deleteSession,
    send,
    requestRecommendation,
    startSolve,
  };
}
