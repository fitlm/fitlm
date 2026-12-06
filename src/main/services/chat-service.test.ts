import { beforeEach, describe, expect, it } from 'vitest';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import {
  createChatSessionRepository,
  type ChatSessionRepository,
} from '../db/chat-session-repository';
import { IN_MEMORY, openUserDb } from '../db/connection';
import type { ChatSendChunk } from '../../shared/ipc';
import {
  ChatBusyError,
  ChatModelNotInstalledError,
  ChatService,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
  GeminiNotConfiguredError,
  type ChatServiceDeps,
} from './chat-service';

const CHOICES = { purposes: ['coding', 'general'], languages: ['en', 'ko'] };
const NOW = new Date('2026-12-05T00:00:00.000Z');

type Reply = {
  reply: string;
  intake: Record<string, unknown>;
};

const READY_REPLY: Reply = {
  reply: '정리했어요. 이 내용으로 모델을 추천받을 수 있어요.',
  intake: {
    ready: true,
    title: '회의록 요약',
    purpose: 'general',
    language: 'ko',
    contextLength: 8192,
    problemSummary: '한국어 회의록을 세 줄로 요약',
  },
};

describe('ChatService', () => {
  let repo: ChatSessionRepository;
  let chunks: ChatSendChunk[];
  let requests: GeminiJsonRequest<unknown>[];

  beforeEach(async () => {
    repo = createChatSessionRepository(await openUserDb(IN_MEMORY));
    chunks = [];
    requests = [];
  });

  // generate는 Gemini 응답(또는 예외)을 정한다. 실제 어댑터처럼 parse로 검증한다.
  function service(
    overrides: Partial<ChatServiceDeps> & {
      generate?: (req: GeminiJsonRequest<unknown>) => Promise<unknown>;
    } = {},
  ) {
    const { generate, ...rest } = overrides;
    let clock = 0;
    return new ChatService({
      repo,
      loadKey: () => 'AIzaKEY',
      generateJson: async <T>(req: GeminiJsonRequest<T>) => {
        requests.push(req);
        return req.parse(await (generate ?? (async () => READY_REPLY))(req));
      },
      consultModel: 'gemini-3.8-flash',
      getChoices: () => CHOICES,
      listInstalledModels: async () => ['qwen3:8b'],
      onChunk: (c) => chunks.push(c),
      now: () => NOW,
      // 한 번 읽을 때마다 400ms가 흐른 것처럼
      monotonicNow: () => (clock += 400),
      ...rest,
    });
  }

  describe('세션 만들기·목록·삭제 (F5-1)', () => {
    it('태그 없이 만들면 상담 단계 세션', async () => {
      const session = await service().createSession({});

      expect(session).toMatchObject({
        stage: 'consult',
        title: '',
        chosenOllamaTag: null,
        messages: [],
      });
    });

    it('Gemini 키가 없으면 상담 세션을 만들지 않는다', async () => {
      await expect(
        service({ loadKey: () => null }).createSession({}),
      ).rejects.toBeInstanceOf(GeminiNotConfiguredError);
      expect(repo.listSessions()).toEqual([]);
    });

    it('설치된 태그로 만들면 해결 단계로 시작하고 구분선을 남긴다', async () => {
      // llama3.1과 llama3.1:latest처럼 표기가 달라도 같은 모델로 본다
      const session = await service({
        listInstalledModels: async () => ['qwen3:8b', 'gemma4:latest'],
        loadKey: () => null,
      }).createSession({ ollamaTag: 'gemma4' });

      expect(session).toMatchObject({
        stage: 'solve',
        chosenOllamaTag: 'gemma4',
        messages: [
          {
            role: 'system',
            kind: 'handoff',
            stage: 'solve',
            content: '여기부터 gemma4가 답합니다 (내 PC에서만 처리)',
          },
        ],
      });
    });

    it('설치되지 않은 태그면 TEST_MODEL_NOT_INSTALLED', async () => {
      await expect(
        service().createSession({ ollamaTag: 'phi4:14b' }),
      ).rejects.toBeInstanceOf(ChatModelNotInstalledError);
    });

    it('없는 세션은 조회·삭제·취소 모두 SESSION_NOT_FOUND', () => {
      const chat = service();

      expect(() => chat.getSession(9)).toThrow(ChatSessionNotFoundError);
      expect(() => chat.deleteSession(9)).toThrow(ChatSessionNotFoundError);
      expect(() => chat.cancelSend(9)).toThrow(ChatSessionNotFoundError);
    });
  });

  describe('상담 보내기 (F5-2·F5-5)', () => {
    it('사용자 메시지와 빈 답을 먼저 저장하고 id를 바로 돌려준다', async () => {
      const chat = service();
      const { id } = await chat.createSession({});

      const sent = chat.send({
        sessionId: id,
        text: '  회의록 요약하고 싶어요 ',
      });
      const before = chat.getSession(id);

      expect(before.messages).toMatchObject([
        {
          id: sent.userMessageId,
          role: 'user',
          content: '회의록 요약하고 싶어요',
        },
        {
          id: sent.assistantMessageId,
          role: 'assistant',
          content: '',
          provider: 'gemini',
          model: 'gemini-3.8-flash',
          finishReason: null,
        },
      ]);
      // 첫 사용자 메시지 앞 30자를 처음 제목으로
      expect(before.title).toBe('회의록 요약하고 싶어요');
      await sent.done;
    });

    it('답과 측정값을 저장하고 done 조각 하나로 보낸다', async () => {
      const chat = service();
      const { id } = await chat.createSession({});

      const sent = chat.send({ sessionId: id, text: '회의록 요약' });
      await sent.done;

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({
        sessionId: id,
        messageId: sent.assistantMessageId,
        text: READY_REPLY.reply,
        done: true,
        message: {
          content: READY_REPLY.reply,
          finishReason: 'stop',
          error: null,
          latencyMs: 400,
        },
      });
    });

    it('intake가 준비되면 세션의 intake·문제 요약·제목을 갱신한다', async () => {
      const chat = service();
      const { id } = await chat.createSession({});

      await chat.send({ sessionId: id, text: '회의록 요약' }).done;

      expect(chat.getSession(id)).toMatchObject({
        title: '회의록 요약',
        intake: READY_REPLY.intake,
        problemSummary: '한국어 회의록을 세 줄로 요약',
      });
    });

    it('intake가 준비되지 않았으면 세션 intake를 바꾸지 않는다', async () => {
      const chat = service({
        generate: async () => ({
          reply: '어떤 언어로 쓰나요?',
          intake: { ready: false, purpose: 'general' },
        }),
      });
      const { id } = await chat.createSession({});

      await chat.send({ sessionId: id, text: '요약하고 싶어요' }).done;

      expect(chat.getSession(id)).toMatchObject({
        intake: null,
        problemSummary: null,
      });
    });

    it('선택지와 이전 대화를 보내고, 방금 만든 빈 답은 보내지 않는다', async () => {
      const chat = service({
        generate: async () => ({
          reply: '어떤 언어인가요?',
          intake: { ready: false },
        }),
      });
      const { id } = await chat.createSession({});

      await chat.send({ sessionId: id, text: '첫 질문' }).done;
      await chat.send({ sessionId: id, text: '한국어요' }).done;

      expect(JSON.parse(requests[1]!.input)).toEqual({
        choices: CHOICES,
        messages: [
          { role: 'user', text: '첫 질문' },
          { role: 'assistant', text: '어떤 언어인가요?' },
          { role: 'user', text: '한국어요' },
        ],
      });
    });

    it('Gemini 오류는 IPC 오류가 아니라 답 메시지의 error로 남긴다', async () => {
      const chat = service({
        generate: async () => {
          throw new GeminiError('RATE_LIMITED', '한도');
        },
      });
      const { id } = await chat.createSession({});

      const sent = chat.send({ sessionId: id, text: '질문' });
      await sent.done;

      expect(chunks[0]?.message).toMatchObject({
        content: '',
        finishReason: 'error',
        error: 'RATE_LIMITED',
      });
    });

    it('응답 형식이 다르면 BAD_RESPONSE', async () => {
      const chat = service({
        generate: async () => ({ wrong: true }),
      });
      const { id } = await chat.createSession({});

      await chat.send({ sessionId: id, text: '질문' }).done;

      // 가짜 generateJson은 parse 예외를 그대로 던지므로 서비스가 BAD_RESPONSE로 남긴다
      expect(chunks[0]?.message).toMatchObject({ error: 'BAD_RESPONSE' });
    });

    it('보내는 사이에 키를 지웠으면 NO_KEY로 남긴다', async () => {
      let key: string | null = 'AIzaKEY';
      const chat = service({ loadKey: () => key });
      const { id } = await chat.createSession({});
      key = null;

      await chat.send({ sessionId: id, text: '질문' }).done;

      expect(chunks[0]?.message).toMatchObject({ error: 'NO_KEY' });
      expect(requests).toHaveLength(0);
    });

    it('생성 중에 다시 보내면 CHAT_BUSY, 끝나면 다시 보낼 수 있다', async () => {
      let release: () => void = () => {};
      const chat = service({
        generate: () =>
          new Promise((resolve) => {
            release = () => resolve(READY_REPLY);
          }),
      });
      const { id } = await chat.createSession({});

      const first = chat.send({ sessionId: id, text: '첫째' });
      expect(() => chat.send({ sessionId: id, text: '둘째' })).toThrow(
        ChatBusyError,
      );
      release();
      await first.done;

      expect(() => chat.send({ sessionId: id, text: '셋째' })).not.toThrow();
    });

    it('취소하면 응답을 버리고 cancelled로 남긴다', async () => {
      const chat = service({
        generate: (req) =>
          new Promise((_resolve, reject) => {
            req.signal?.addEventListener('abort', () =>
              reject(new GeminiError('TIMEOUT', '중단')),
            );
          }),
      });
      const { id } = await chat.createSession({});

      const sent = chat.send({ sessionId: id, text: '질문' });
      chat.cancelSend(id);
      await sent.done;

      expect(chunks[0]?.message).toMatchObject({
        content: '',
        finishReason: 'cancelled',
        error: null,
      });
    });

    it('생성 중에 세션을 지우면 멈추고 아무것도 보내지 않는다', async () => {
      const chat = service({
        generate: (req) =>
          new Promise((_resolve, reject) => {
            req.signal?.addEventListener('abort', () =>
              reject(new GeminiError('TIMEOUT', '중단')),
            );
          }),
      });
      const { id } = await chat.createSession({});

      const sent = chat.send({ sessionId: id, text: '질문' });
      chat.deleteSession(id);
      await sent.done;

      expect(chunks).toEqual([]);
      expect(chat.listSessions()).toEqual([]);
    });

    it('상담 단계가 아니면 CHAT_STAGE_INVALID', async () => {
      const chat = service();
      const { id } = await chat.createSession({ ollamaTag: 'qwen3:8b' });

      expect(() => chat.send({ sessionId: id, text: '안녕' })).toThrow(
        ChatStageInvalidError,
      );
    });
  });
});
