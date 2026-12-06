import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import {
  ChatCompareInputError,
  DiskSpaceInsufficientError,
} from '../services/chat-compare';
import {
  ChatBusyError,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
} from '../services/chat-service';
import type { RecommendationResponse } from '../../shared/ipc';
import {
  createChatCompareHandlers,
  type ChatCompareHandlerService,
} from './chat-compare-handlers';

const RECOMMENDATION: RecommendationResponse = {
  recommendationId: 12,
  source: 'rule',
  fallbackReason: 'NO_KEY',
  summary: null,
  candidates: [],
};

function fakeService(overrides: Partial<ChatCompareHandlerService> = {}) {
  const calls: unknown[] = [];
  const service: ChatCompareHandlerService = {
    recommend: async (input) => {
      calls.push(input);
      return RECOMMENDATION;
    },
    startCompare: async (input) => {
      calls.push(input);
      return { jobId: 'job-1', done: Promise.resolve() };
    },
    cancelCompare: (jobId) => {
      calls.push(jobId);
      return false;
    },
    ...overrides,
  };
  return { service, calls };
}

describe('chat 비교 핸들러', () => {
  it('추천은 서비스 응답을 그대로 돌려준다', async () => {
    const { service, calls } = fakeService();

    await expect(
      createChatCompareHandlers(service).recommend({ sessionId: 3, limit: 2 }),
    ).resolves.toEqual({ ok: true, data: RECOMMENDATION });
    expect(calls).toEqual([{ sessionId: 3, limit: 2 }]);
  });

  it('비교 시작은 jobId만 돌려주고 태그 공백을 지운다', async () => {
    const { service, calls } = fakeService();

    await expect(
      createChatCompareHandlers(service).startCompare({
        sessionId: 3,
        ollamaTags: [' qwen3:8b ', 'gemma4:e4b'],
      }),
    ).resolves.toEqual({ ok: true, data: { jobId: 'job-1' } });
    expect(calls).toEqual([
      { sessionId: 3, ollamaTags: ['qwen3:8b', 'gemma4:e4b'] },
    ]);
  });

  it('모르는 jobId 취소도 성공', async () => {
    const { service } = fakeService();

    await expect(
      createChatCompareHandlers(service).cancelCompare({ jobId: 'x' }),
    ).resolves.toEqual({ ok: true, data: null });
  });

  it.each([
    ['recommend', { sessionId: 0 }],
    ['recommend', { sessionId: 3, limit: 21 }],
    ['recommend', { sessionId: 3, hardware: { availableBytes: 1 } }],
    ['startCompare', { sessionId: 3, ollamaTags: [] }],
    ['startCompare', { sessionId: 3, ollamaTags: ['a', 'b', 'c'] }],
    ['startCompare', { sessionId: 3, ollamaTags: [' '] }],
    ['cancelCompare', { jobId: '' }],
    ['cancelCompare', undefined],
  ] as const)('%s 잘못된 입력 %j는 VALIDATION_ERROR', async (method, raw) => {
    const { service } = fakeService();

    await expect(
      createChatCompareHandlers(service)[method](raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it.each([
    [new ChatSessionNotFoundError(3), 'SESSION_NOT_FOUND'],
    [new ChatStageInvalidError('단계'), 'CHAT_STAGE_INVALID'],
    [new ChatBusyError(3), 'CHAT_BUSY'],
    [new ChatCompareInputError('후보 밖'), 'VALIDATION_ERROR'],
    [new DiskSpaceInsufficientError(10, 1), 'DISK_SPACE_INSUFFICIENT'],
    [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    [new Error('예상 못 함'), 'INTERNAL_ERROR'],
  ])('서비스 예외 %s → %s', async (error, code) => {
    const { service } = fakeService({
      recommend: async () => {
        throw error;
      },
      startCompare: async () => {
        throw error;
      },
    });
    const handlers = createChatCompareHandlers(service);

    await expect(handlers.recommend({ sessionId: 3 })).resolves.toMatchObject({
      ok: false,
      code,
    });
    await expect(
      handlers.startCompare({ sessionId: 3, ollamaTags: ['qwen3:8b'] }),
    ).resolves.toMatchObject({ ok: false, code });
  });

  it('DB를 열지 못했으면 모두 INTERNAL_ERROR', async () => {
    const handlers = createChatCompareHandlers(null);

    for (const res of await Promise.all([
      handlers.recommend({ sessionId: 1 }),
      handlers.startCompare({ sessionId: 1, ollamaTags: ['qwen3:8b'] }),
      handlers.cancelCompare({ jobId: 'x' }),
    ])) {
      expect(res).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    }
  });
});
