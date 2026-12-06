// F5-4 해결 대화. Ollama /api/chat에 보낼 메시지·옵션을 만드는 순수 로직이다.
import type { OllamaChatMessage } from '../adapters/ollama';
import type { ChatMessage } from '../../shared/ipc';

// 세션 intake가 없을 때(바로 해결 단계로 만든 세션) 쓰는 문맥 길이(F5-4)
export const SOLVE_DEFAULT_NUM_CTX = 4096;

// 문맥 넘침 어림용. 영어는 글자 4개, 한국어는 글자 1~2개가 토큰 하나쯤이라 그 사이 값을 쓴다.
const CHARS_PER_TOKEN = 2;

const SOLVE_INSTRUCTION =
  '당신은 사용자의 PC에서 실행되는 AI 어시스턴트입니다. 사용자의 문제 해결을 돕습니다. 사용자가 쓴 언어로 답하세요.';

// 상담 대화 전체가 아니라 문제 요약만 넘긴다(F5-4 "넘겨주는 것").
export function buildSolveInstruction(problemSummary: string | null): string {
  const summary = problemSummary?.trim();
  if (!summary) return SOLVE_INSTRUCTION;
  return `${SOLVE_INSTRUCTION}\n\n상담 단계에서 정리한 사용자의 문제:\n${summary}`;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// 해결 대화에 다시 보낼 메시지. 구분선·카드, 생성 중이거나 실패·취소한 답은 뺀다.
function isUsable(message: ChatMessage): boolean {
  if (message.kind !== 'text') return false;
  if (message.role === 'user') return true;
  if (message.role !== 'assistant') return false;
  return (
    message.content.length > 0 &&
    (message.finishReason === 'stop' || message.finishReason === 'length')
  );
}

function hasTokenCounts(
  message: ChatMessage,
): message is ChatMessage & { promptTokens: number; completionTokens: number } {
  return message.promptTokens !== null && message.completionTokens !== null;
}

// 앞 요청에서 이미 빼고 보낸 메시지 수. options.droppedMessages에 남겨 둔다.
function droppedBefore(message: ChatMessage): number {
  const value = message.options?.droppedMessages;
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : 0;
}

export type SolveRequest = {
  messages: OllamaChatMessage[];
  // 문맥 길이를 넘을 것 같아 빼고 보낸 오래된 메시지 수
  droppedMessages: number;
};

// 문맥 넘침(F5-4): 직전 답의 prompt_eval_count + eval_count에 새 메시지를 더해 어림하고,
// num_ctx를 넘으면 시스템 지시문은 두고 오래된 해결 단계 메시지부터 뺀다.
// 직전 답이 없으면 글자 수로 모두 어림한다. 새 메시지는 빼지 않는다.
// 직전 요청에서 뺀 메시지는 계속 뺀다(options.droppedMessages).
export function buildSolveRequest(input: {
  problemSummary: string | null;
  // 이 세션의 해결 단계 메시지(새 사용자 메시지와 지금 만드는 답은 빼고)
  history: ChatMessage[];
  text: string;
  numCtx: number;
}): SolveRequest {
  const system = buildSolveInstruction(input.problemSummary);
  const history = input.history.filter(isUsable);

  let lastMeasured = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message?.role === 'assistant' && hasTokenCounts(message)) {
      lastMeasured = i;
      break;
    }
  }
  const measured = history[lastMeasured];
  const alreadyDropped =
    measured && hasTokenCounts(measured) ? droppedBefore(measured) : 0;

  // 메시지 하나를 뺐을 때 줄어드는 어림 토큰
  const cost = (message: ChatMessage): number => {
    if (message.role === 'assistant' && message.completionTokens !== null) {
      return message.completionTokens;
    }
    return estimateTokens(message.content);
  };

  let total = estimateTokens(input.text);
  if (measured && hasTokenCounts(measured)) {
    total += measured.promptTokens + measured.completionTokens;
    for (const later of history.slice(lastMeasured + 1)) {
      total += estimateTokens(later.content);
    }
  } else {
    total += estimateTokens(system);
    for (const message of history) total += cost(message);
  }

  // 한 번 뺀 메시지는 다시 넣지 않는다. 직전 prompt_eval_count에 그 메시지가 들어 있지 않기 때문이다.
  let dropped = Math.min(alreadyDropped, history.length);
  while (total > input.numCtx && dropped < history.length) {
    const oldest = history[dropped];
    if (oldest) total -= cost(oldest);
    dropped++;
  }

  const kept = history.slice(dropped).map(
    (message): OllamaChatMessage => ({
      role: message.role === 'user' ? 'user' : 'assistant',
      content: message.content,
    }),
  );
  return {
    messages: [
      { role: 'system', content: system },
      ...kept,
      { role: 'user', content: input.text },
    ],
    droppedMessages: dropped,
  };
}
