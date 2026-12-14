import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import {
  buildConsultInput,
  chatContextLength,
  collectChoices,
  CONSULT_HISTORY_RECENT,
  isIntakeReady,
  normalizeIntake,
  titleFromMessage,
} from './chat-consult';

const CHOICES = { purposes: ['coding', 'general'], languages: ['en', 'ko'] };

function message(
  id: number,
  role: ChatMessage['role'],
  content: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    sessionId: 1,
    role,
    kind: 'text',
    stage: 'consult',
    content,
    provider: role === 'assistant' ? 'gemini' : null,
    model: null,
    promptTokens: null,
    completionTokens: null,
    ttftMs: null,
    latencyMs: null,
    loadMs: null,
    tokensPerSec: null,
    options: null,
    finishReason: 'stop',
    error: null,
    createdAt: '2026-12-03T00:00:00.000Z',
    ...overrides,
  };
}

describe('normalizeIntake', () => {
  const raw = {
    ready: true,
    title: '회의록',
    purpose: 'general',
    language: 'ko',
    contextLength: 16000,
    problemSummary: '요약',
  };

  it('선택지 안의 값은 그대로 둔다', () => {
    expect(normalizeIntake(raw, CHOICES)).toEqual(raw);
  });

  it('선택지 밖의 용도·언어는 null로 바꾼다', () => {
    expect(
      normalizeIntake({ ...raw, purpose: 'roleplay', language: 'fr' }, CHOICES),
    ).toMatchObject({ purpose: null, language: null });
  });

  it.each([
    [null, 8192],
    [undefined, 8192],
    // Gemini가 글 길이만 어림해 작게 준 값(2026-12-12 실측 3000)
    [3000, 8192],
    [100, 8192],
    [5_000_000, 1_048_576],
    [20000.4, 20000],
  ])('문맥 길이 %s → %s', (contextLength, expected) => {
    expect(
      normalizeIntake({ ...raw, contextLength }, CHOICES).contextLength,
    ).toBe(expected);
  });

  it('문제 요약은 2,000자, 제목은 60자로 자른다', () => {
    const intake = normalizeIntake(
      { ...raw, problemSummary: 'a'.repeat(2500), title: 'b'.repeat(80) },
      CHOICES,
    );

    expect(intake.problemSummary).toHaveLength(2000);
    expect(intake.title).toHaveLength(60);
  });
});

describe('isIntakeReady', () => {
  const base = normalizeIntake(
    {
      ready: true,
      title: null,
      purpose: 'general',
      language: null,
      contextLength: null,
      problemSummary: null,
    },
    CHOICES,
  );

  it('ready이고 용도가 있어야 추천으로 넘길 수 있다', () => {
    expect(isIntakeReady(base)).toBe(true);
    expect(isIntakeReady({ ...base, ready: false })).toBe(false);
    expect(isIntakeReady({ ...base, purpose: null })).toBe(false);
    expect(isIntakeReady(null)).toBe(false);
  });
});

describe('buildConsultInput', () => {
  it('선택지와 대화를 보내고, 실패·취소·생성 중인 답과 카드는 뺀다', () => {
    const input = JSON.parse(
      buildConsultInput(
        [
          message(1, 'user', '회의록 요약하고 싶어요'),
          message(2, 'assistant', '', {
            finishReason: 'error',
            error: 'TIMEOUT',
          }),
          message(3, 'user', '다시 물어볼게요'),
          message(4, 'assistant', '어떤 언어인가요?'),
          message(5, 'assistant', '', { finishReason: null }),
          message(6, 'assistant', '{"recommendationId":1}', {
            kind: 'recommendation',
          }),
        ],
        CHOICES,
      ),
    );

    expect(input).toEqual({
      choices: CHOICES,
      messages: [
        { role: 'user', text: '회의록 요약하고 싶어요' },
        { role: 'user', text: '다시 물어볼게요' },
        { role: 'assistant', text: '어떤 언어인가요?' },
      ],
    });
  });

  it('대화가 길면 첫 사용자 메시지와 최근 40개만 보낸다', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      message(i + 1, i % 2 === 0 ? 'user' : 'assistant', `m${i + 1}`),
    );

    const texts = JSON.parse(buildConsultInput(many, CHOICES)).messages.map(
      (m: { text: string }) => m.text,
    );

    expect(texts).toHaveLength(CONSULT_HISTORY_RECENT + 1);
    expect(texts[0]).toBe('m1');
    expect(texts[1]).toBe('m21');
    expect(texts.at(-1)).toBe('m60');
  });
});

describe('titleFromMessage', () => {
  it('공백을 정리하고 앞 30자를 쓴다', () => {
    expect(titleFromMessage('  회의록을\n\n요약하고   싶어요  ')).toBe(
      '회의록을 요약하고 싶어요',
    );
    expect(titleFromMessage('가'.repeat(40))).toHaveLength(30);
  });
});

describe('collectChoices', () => {
  it('기준 데이터의 용도·언어를 중복 없이 정렬해 모은다', () => {
    expect(
      collectChoices([
        { purposes: ['general', 'coding'], languages: ['ko', 'en'] },
        { purposes: ['general'], languages: ['en', 'ja'] },
      ]),
    ).toEqual({
      purposes: ['coding', 'general'],
      languages: ['en', 'ja', 'ko'],
    });
  });
});

describe('chatContextLength', () => {
  const intake = (contextLength: number) => ({
    ready: true,
    title: null,
    purpose: 'general',
    language: 'ko',
    contextLength,
    problemSummary: null,
  });

  it('intake가 없으면(바로 해결 단계) 8192', () => {
    expect(chatContextLength(null)).toBe(8192);
  });

  it('최소값을 올리기 전에 저장된 작은 값도 8192로 올린다', () => {
    expect(chatContextLength(intake(3000))).toBe(8192);
    expect(chatContextLength(intake(4096))).toBe(8192);
  });

  it('더 큰 값은 그대로 쓴다', () => {
    expect(chatContextLength(intake(32768))).toBe(32768);
  });
});
