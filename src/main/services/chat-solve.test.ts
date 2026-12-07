import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import {
  buildSolveInstruction,
  buildSolveRequest,
  estimateTokens,
} from './chat-solve';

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
    stage: 'solve',
    content,
    provider: role === 'assistant' ? 'ollama' : null,
    model: role === 'assistant' ? 'qwen3:8b' : null,
    promptTokens: null,
    completionTokens: null,
    ttftMs: null,
    latencyMs: null,
    loadMs: null,
    tokensPerSec: null,
    options: null,
    finishReason: 'stop',
    error: null,
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

// 글자 2개 = 1토큰 어림이라 n토큰짜리 글
const tokens = (n: number) => 'a'.repeat(n * 2);

describe('buildSolveInstruction', () => {
  it('문제 요약이 있으면 지시문 뒤에 붙인다', () => {
    expect(buildSolveInstruction('회의록 요약')).toContain(
      '상담 단계에서 정리한 사용자의 문제:\n회의록 요약',
    );
    expect(buildSolveInstruction('  ')).not.toContain('상담 단계');
    expect(buildSolveInstruction(null)).not.toContain('상담 단계');
  });
});

describe('estimateTokens', () => {
  it('글자 2개를 1토큰으로 어림한다', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(2);
  });
});

describe('buildSolveRequest', () => {
  it('시스템 지시문 + 해결 단계 대화 + 새 메시지를 보낸다', () => {
    const request = buildSolveRequest({
      problemSummary: '요약',
      history: [
        message(1, 'system', '여기부터 qwen3:8b가 답합니다', {
          kind: 'handoff',
        }),
        message(2, 'user', '질문 1'),
        message(3, 'assistant', '답 1'),
      ],
      text: '질문 2',
      numCtx: 4096,
    });

    expect(request).toEqual({
      messages: [
        { role: 'system', content: buildSolveInstruction('요약') },
        { role: 'user', content: '질문 1' },
        { role: 'assistant', content: '답 1' },
        { role: 'user', content: '질문 2' },
      ],
      droppedMessages: 0,
    });
  });

  it('실패·취소·생성 중인 답은 다시 보내지 않는다', () => {
    const request = buildSolveRequest({
      problemSummary: null,
      history: [
        message(1, 'user', '질문 1'),
        message(2, 'assistant', '반쯤', { finishReason: 'cancelled' }),
        message(3, 'user', '질문 2'),
        message(4, 'assistant', '', {
          finishReason: 'error',
          error: 'OLLAMA_TIMEOUT',
        }),
        message(5, 'assistant', '', { finishReason: null }),
        message(6, 'assistant', '끊긴 답', { finishReason: 'length' }),
      ],
      text: '질문 3',
      numCtx: 4096,
    });

    expect(request.messages.slice(1).map((m) => m.content)).toEqual([
      '질문 1',
      '질문 2',
      '끊긴 답',
      '질문 3',
    ]);
  });

  it('직전 답의 토큰 수 + 새 메시지가 num_ctx를 넘으면 오래된 메시지부터 뺀다', () => {
    const history = [
      message(1, 'user', tokens(300)),
      message(2, 'assistant', 'x', { completionTokens: 400 }),
      message(3, 'user', tokens(100)),
      // 직전 요청: 프롬프트 900토큰 + 답 100토큰 = 1,000
      message(4, 'assistant', 'y', {
        promptTokens: 900,
        completionTokens: 100,
      }),
    ];

    // 1,000 + 새 메시지 50 = 1,050 > 1,024 → 300토큰짜리 첫 메시지만 빼면 750
    const request = buildSolveRequest({
      problemSummary: null,
      history,
      text: tokens(50),
      numCtx: 1024,
    });

    expect(request.droppedMessages).toBe(1);
    expect(request.messages.map((m) => m.role)).toEqual([
      'system',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);

    // 넘지 않으면 그대로 보낸다
    expect(
      buildSolveRequest({
        problemSummary: null,
        history,
        text: tokens(10),
        numCtx: 1024,
      }).droppedMessages,
    ).toBe(0);
  });

  it('직전 요청에서 뺀 메시지는 계속 뺀다', () => {
    const request = buildSolveRequest({
      problemSummary: null,
      history: [
        message(1, 'user', tokens(300)),
        message(2, 'assistant', 'x', { completionTokens: 400 }),
        message(3, 'user', '짧은 질문'),
        message(4, 'assistant', '짧은 답', {
          promptTokens: 500,
          completionTokens: 10,
          options: { num_ctx: 1024, droppedMessages: 1 },
        }),
      ],
      text: '다음 질문',
      numCtx: 1024,
    });

    expect(request.droppedMessages).toBe(1);
    expect(request.messages[1]).toEqual({ role: 'assistant', content: 'x' });
  });

  it('측정값이 없으면 글자 수로 어림하고, 새 메시지는 빼지 않는다', () => {
    const request = buildSolveRequest({
      problemSummary: null,
      history: [message(1, 'user', tokens(800)), message(2, 'user', '짧게')],
      text: tokens(2000),
      numCtx: 1024,
    });

    expect(request.droppedMessages).toBe(2);
    expect(request.messages).toHaveLength(2);
    expect(request.messages[1]?.content).toBe(tokens(2000));
  });
});
