import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import {
  ChatBusyError,
  ChatModelNotInstalledError,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
  GeminiNotConfiguredError,
} from '../services/chat-service';
import { LocalModelBusyError } from '../services/local-model-lock';
import type { ChatSessionDetail } from '../../shared/ipc';
import { createChatHandlers, type ChatHandlerService } from './chat-handlers';

const SESSION: ChatSessionDetail = {
  id: 3,
  title: '',
  stage: 'consult',
  chosenOllamaTag: null,
  createdAt: '2026-12-05T00:00:00.000Z',
  updatedAt: '2026-12-05T00:00:00.000Z',
  intake: null,
  problemSummary: null,
  recommendationId: null,
  runId: null,
  decisionId: null,
  messages: [],
};

// 핸들러가 쓰는 메서드만 갖춘 가짜. 호출된 입력을 남긴다.
function fakeService(overrides: Partial<ChatHandlerService> = {}) {
  const calls: unknown[] = [];
  const service: ChatHandlerService = {
    createSession: async (input) => {
      calls.push(input);
      return SESSION;
    },
    listSessions: () => [SESSION],
    getSession: () => SESSION,
    deleteSession: (id) => {
      calls.push(id);
    },
    send: (input) => {
      calls.push(input);
      return {
        userMessageId: 1,
        assistantMessageId: 2,
        done: Promise.resolve(),
      };
    },
    cancelSend: () => {},
    startSolve: async (input) => {
      calls.push(input);
      return { ...SESSION, stage: 'solve', chosenOllamaTag: input.ollamaTag };
    },
    ...overrides,
  };
  return { service, calls };
}

describe('chat 핸들러', () => {
  it('세션을 만들고 입력이 없어도 상담 세션 요청으로 본다', async () => {
    const { service, calls } = fakeService();
    const handlers = createChatHandlers(service);

    await expect(handlers.createSession(undefined)).resolves.toEqual({
      ok: true,
      data: SESSION,
    });
    await handlers.createSession({ ollamaTag: ' qwen3:8b ' });
    expect(calls).toEqual([{}, { ollamaTag: 'qwen3:8b' }]);
  });

  it('보내기는 메시지 id 둘만 돌려주고 글은 앞뒤 공백을 지운다', async () => {
    const { service, calls } = fakeService();

    await expect(
      createChatHandlers(service).send({ sessionId: 3, text: ' 안녕 ' }),
    ).resolves.toEqual({
      ok: true,
      data: { userMessageId: 1, assistantMessageId: 2 },
    });
    expect(calls).toEqual([{ sessionId: 3, text: '안녕' }]);
  });

  it('해결 단계 시작은 태그 앞뒤 공백을 지우고 세션을 돌려준다', async () => {
    const { service, calls } = fakeService();

    await expect(
      createChatHandlers(service).startSolve({
        sessionId: 3,
        ollamaTag: ' qwen3:8b ',
      }),
    ).resolves.toMatchObject({
      ok: true,
      data: { stage: 'solve', chosenOllamaTag: 'qwen3:8b' },
    });
    expect(calls).toEqual([{ sessionId: 3, ollamaTag: 'qwen3:8b' }]);
  });

  it.each([
    ['startSolve', { sessionId: 3, ollamaTag: ' ' }],
    ['startSolve', { sessionId: 3 }],
    ['send', { sessionId: 3, text: '   ' }],
    ['send', { sessionId: 3, text: 'a'.repeat(8001) }],
    ['send', { sessionId: 0, text: '안녕' }],
    ['send', { sessionId: 3, text: '안녕', extra: 1 }],
    ['getSession', { sessionId: 'a' }],
    ['deleteSession', undefined],
    ['cancelSend', {}],
    ['createSession', { ollamaTag: '' }],
  ] as const)('%s 잘못된 입력 %j는 VALIDATION_ERROR', async (method, raw) => {
    const { service } = fakeService();

    await expect(
      createChatHandlers(service)[method](raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it.each([
    [new ChatSessionNotFoundError(3), 'SESSION_NOT_FOUND'],
    [new ChatBusyError(3), 'CHAT_BUSY'],
    [new ChatStageInvalidError('단계'), 'CHAT_STAGE_INVALID'],
    [new GeminiNotConfiguredError(), 'GEMINI_NOT_CONFIGURED'],
    [new ChatModelNotInstalledError('x'), 'TEST_MODEL_NOT_INSTALLED'],
    [new LocalModelBusyError('test'), 'LOCAL_MODEL_BUSY'],
    [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    [new Error('예상 못 함'), 'INTERNAL_ERROR'],
  ])('서비스 예외 %s → %s', async (error, code) => {
    const { service } = fakeService({
      createSession: async () => {
        throw error;
      },
      send: () => {
        throw error;
      },
      startSolve: async () => {
        throw error;
      },
    });
    const handlers = createChatHandlers(service);

    await expect(handlers.createSession({})).resolves.toMatchObject({
      ok: false,
      code,
    });
    await expect(
      handlers.send({ sessionId: 3, text: '안녕' }),
    ).resolves.toMatchObject({ ok: false, code });
    await expect(
      handlers.startSolve({ sessionId: 3, ollamaTag: 'qwen3:8b' }),
    ).resolves.toMatchObject({ ok: false, code });
  });

  it('DB를 열지 못했으면 모두 INTERNAL_ERROR', async () => {
    const handlers = createChatHandlers(null);

    for (const res of await Promise.all([
      handlers.createSession({}),
      handlers.listSessions(),
      handlers.getSession({ sessionId: 1 }),
      handlers.deleteSession({ sessionId: 1 }),
      handlers.send({ sessionId: 1, text: '안녕' }),
      handlers.cancelSend({ sessionId: 1 }),
      handlers.startSolve({ sessionId: 1, ollamaTag: 'qwen3:8b' }),
    ])) {
      expect(res).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    }
  });
});
