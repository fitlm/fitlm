// F5-2 Gemini 상담. 사용자의 문제를 파악해 추천(F5-3)에 넘길 intake를 만든다.
// 보내는 것(기능명세 5장 "보내는 정보"): 앱 지시문 + 상담 단계 대화 + 용도·언어 선택지.
// 내 PC 요약은 상담에는 보내지 않고 F1-3에서 보낸다.
import { z } from 'zod';
import type { ChatIntake, ChatMessage } from '../../shared/ipc';

// 해결 대화의 num_ctx에는 다룰 글뿐 아니라 시스템 지시문·문제 요약·이전 대화·답이 함께 들어간다.
// Gemini는 글 길이만 어림해 작게 잡는 일이 많아(2026-12-12 실측: A4 두 장 → 3000) 8192보다 작게 두지 않는다.
export const CONSULT_CONTEXT_DEFAULT = 8192;
export const CONSULT_CONTEXT_MIN = 8192;
export const CONSULT_CONTEXT_MAX = 1_048_576;
export const PROBLEM_SUMMARY_MAX = 2000;
// 대화가 길면 첫 사용자 메시지와 최근 메시지만 보낸다
export const CONSULT_HISTORY_RECENT = 40;
// 제목이 없을 때 첫 사용자 메시지 앞부분
export const TITLE_FROM_MESSAGE_LENGTH = 30;
const TITLE_MAX = 60;

export type ConsultChoices = { purposes: string[]; languages: string[] };

export const CONSULT_SYSTEM_INSTRUCTION = [
  '당신은 사용자가 자기 PC에서 돌릴 로컬 LLM을 고르기 전에, 풀고 싶은 문제를 파악하는 상담자입니다.',
  '목표는 사용자의 문제를 이해하고 intake를 채우는 것입니다. 필요한 것(용도, 언어, 다룰 글의 길이)만 2~4턴 안에 짧게 물으세요.',
  '특정 모델 이름을 추천하거나 비교하지 마세요. 모델 추천은 앱이 사용자 PC에서 실행 가능한 후보 안에서 따로 합니다.',
  'reply는 사용자에게 보여 줄 답이고 사용자와 같은 언어로 씁니다.',
  'intake.purpose와 intake.language는 입력 JSON의 choices에 있는 값만 쓰고, 알 수 없으면 그 필드를 비워 두세요.',
  'intake.contextLength는 한 번에 다룰 입력 글과 답을 합한 길이를 토큰 수로 어림한 값입니다. 한국어는 글자 하나를 토큰 하나로 어림하세요. 모르면 8192로 두세요.',
  'intake.problemSummary는 로컬 모델에게 그대로 넘길 문제 요약입니다. 사용자의 목표·입력·원하는 출력 형식을 2,000자 이내로 쓰세요.',
  'intake.title은 대화 목록에 보일 짧은 제목(30자 이내)입니다.',
  '용도와 문제를 충분히 파악했으면 intake.ready를 true로 하고, reply 끝에 이 내용으로 모델을 추천받을 수 있다고 안내하세요.',
].join('\n');

export const CONSULT_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    intake: {
      type: 'object',
      properties: {
        ready: { type: 'boolean' },
        // 모르는 값은 필드를 빼서 보낸다(required에 없음)
        title: { type: 'string' },
        purpose: { type: 'string' },
        language: { type: 'string' },
        contextLength: { type: 'integer' },
        problemSummary: { type: 'string' },
      },
      required: ['ready'],
    },
  },
  required: ['reply', 'intake'],
} as const;

const optionalText = z
  .string()
  .nullish()
  .transform((v) => (v && v.trim() ? v.trim() : null));

export const ConsultReplySchema = z.object({
  reply: z.string().trim().min(1),
  intake: z.object({
    ready: z.boolean(),
    title: optionalText,
    purpose: optionalText,
    language: optionalText,
    contextLength: z.number().finite().nullish(),
    problemSummary: optionalText,
  }),
});

export type ConsultReply = z.infer<typeof ConsultReplySchema>;

// 선택지 밖의 용도·언어는 null로 바꾸고, 문맥 길이와 요약·제목 길이를 정해진 범위로 자른다(F5-2 응답 형식).
export function normalizeIntake(
  raw: ConsultReply['intake'],
  choices: ConsultChoices,
): ChatIntake {
  const inChoices = (value: string | null, list: string[]) =>
    value !== null && list.includes(value) ? value : null;
  const context =
    raw.contextLength === null || raw.contextLength === undefined
      ? CONSULT_CONTEXT_DEFAULT
      : Math.round(
          Math.min(
            CONSULT_CONTEXT_MAX,
            Math.max(CONSULT_CONTEXT_MIN, raw.contextLength),
          ),
        );
  return {
    ready: raw.ready,
    title: raw.title === null ? null : raw.title.slice(0, TITLE_MAX),
    purpose: inChoices(raw.purpose, choices.purposes),
    language: inChoices(raw.language, choices.languages),
    contextLength: context,
    problemSummary:
      raw.problemSummary === null
        ? null
        : raw.problemSummary.slice(0, PROBLEM_SUMMARY_MAX),
  };
}

/**
 * 세션이 실제로 쓸 문맥 길이. 최소값을 올리기 전(2026-12-12)에 저장된 intake는 더 작을 수 있어
 * 저장값을 그대로 쓰지 않고 여기서 한 번 더 맞춘다. intake가 없으면(바로 해결 단계) 기본값이다.
 */
export function chatContextLength(intake: ChatIntake | null): number {
  return Math.max(
    CONSULT_CONTEXT_MIN,
    intake?.contextLength ?? CONSULT_CONTEXT_DEFAULT,
  );
}

// 추천으로 넘길 수 있는 상태: 준비됐고 용도가 정해짐(F5-2)
export function isIntakeReady(intake: ChatIntake | null): boolean {
  return intake !== null && intake.ready && intake.purpose !== null;
}

// 실패·취소·생성 중인 답은 다음 요청에 넣지 않는다. 사용자 메시지는 모두 넣는다.
function isUsable(message: ChatMessage): boolean {
  if (message.kind !== 'text') return false;
  if (message.role === 'user') return true;
  return (
    message.role === 'assistant' &&
    message.finishReason === 'stop' &&
    message.error === null &&
    message.content.length > 0
  );
}

// 상담 단계 대화를 Gemini 입력으로 만든다. 길면 첫 사용자 메시지와 최근 40개만 보낸다.
export function buildConsultInput(
  consultMessages: ChatMessage[],
  choices: ConsultChoices,
): string {
  const usable = consultMessages.filter(isUsable);
  let kept = usable;
  if (usable.length > CONSULT_HISTORY_RECENT + 1) {
    const first = usable.find((m) => m.role === 'user');
    const recent = usable.slice(-CONSULT_HISTORY_RECENT);
    kept = first && !recent.includes(first) ? [first, ...recent] : recent;
  }
  return JSON.stringify({
    choices,
    messages: kept.map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      text: m.content,
    })),
  });
}

export function titleFromMessage(text: string): string {
  return text.trim().replace(/\s+/g, ' ').slice(0, TITLE_FROM_MESSAGE_LENGTH);
}

// models.json에 실제로 있는 용도·언어만 선택지로 준다. Gemini가 후보가 없는 값을 고르지 않게 한다.
export function collectChoices(
  models: { purposes: string[]; languages: string[] }[],
): ConsultChoices {
  const purposes = new Set<string>();
  const languages = new Set<string>();
  for (const m of models) {
    for (const p of m.purposes) purposes.add(p);
    for (const l of m.languages) languages.add(l);
  }
  return {
    purposes: [...purposes].sort(),
    languages: [...languages].sort(),
  };
}
