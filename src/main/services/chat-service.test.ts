import { beforeEach, describe, expect, it } from 'vitest';
import {
  GeminiError,
  type GeminiJsonRequest,
  type GeminiUsage,
} from '../adapters/gemini';
import {
  OllamaError,
  type OllamaChatResult,
  type OllamaChatStreamRequest,
} from '../adapters/ollama';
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
import { buildSolveInstruction } from './chat-solve';
import { LocalModelBusyError, LocalModelLock } from './local-model-lock';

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
  let lock: LocalModelLock;

  beforeEach(async () => {
    repo = createChatSessionRepository(await openUserDb(IN_MEMORY));
    chunks = [];
    requests = [];
    usage = { promptTokens: 40, completionTokens: 12 };
    lock = new LocalModelLock();
  });

  // generate는 Gemini 응답(또는 예외)을 정한다. 실제 어댑터처럼 parse로 검증한다.
  // 가짜 Gemini가 알릴 토큰 사용량. 테스트마다 beforeEach에서 되돌린다
  let usage: GeminiUsage;

  function service(
    overrides: Partial<ChatServiceDeps> & {
      generate?: (req: GeminiJsonRequest<unknown>) => Promise<unknown>;
    } = {},
  ) {
    const { generate, ...rest } = overrides;
    let clock = 0;
    return new ChatService({
      repo,
      loadKey: async () => 'AIzaKEY',
      generateJson: async <T>(req: GeminiJsonRequest<T>) => {
        requests.push(req);
        const parsed = req.parse(
          await (generate ?? (async () => READY_REPLY))(req),
        );
        req.onUsage?.(usage);
        return parsed;
      },
      consultModel: 'gemini-3.8-flash',
      getChoices: () => CHOICES,
      listInstalledModels: async () => ['qwen3:8b'],
      chatStream: async () => {
        throw new Error('chatStream을 정하지 않음');
      },
      localModelLock: lock,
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
        service({ loadKey: async () => null }).createSession({}),
      ).rejects.toBeInstanceOf(GeminiNotConfiguredError);
      expect(repo.listSessions()).toEqual([]);
    });

    it('설치된 태그로 만들면 해결 단계로 시작하고 구분선을 남긴다', async () => {
      // llama3.1과 llama3.1:latest처럼 표기가 달라도 같은 모델로 본다
      const session = await service({
        listInstalledModels: async () => ['qwen3:8b', 'gemma4:latest'],
        loadKey: async () => null,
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

  describe('카드 메시지 (F5-3)', () => {
    it('getSession이 카드 content의 id로 추천·결정 내용을 채운다', async () => {
      const recommendation = {
        recommendationId: 12,
        source: 'rule' as const,
        fallbackReason: null,
        summary: null,
        candidates: [],
      };
      const decision = {
        recommendationId: 12,
        runId: 5,
        source: 'rule' as const,
        fallbackReason: null,
        chosen: { ollamaTag: 'qwen3:8b', modelId: null },
        reason: '빠름',
        ranking: [],
      };
      const chat = service({
        getRecommendation: (id) => (id === 12 ? recommendation : null),
        getDecision: (id) => (id === 3 ? decision : null),
      });
      const { id } = await chat.createSession({});
      const card = (
        kind: 'recommendation' | 'decision' | 'compare',
        content: string,
      ) =>
        repo.addMessage({
          sessionId: id,
          role: 'assistant',
          kind,
          stage: 'compare',
          content,
          provider: null,
          model: null,
          finishReason: 'stop',
          createdAt: NOW.toISOString(),
        });
      card('recommendation', '{"recommendationId":12}');
      card('decision', '{"decisionId":3}');
      card('compare', '{"runId":5}');
      // 지워졌거나 깨진 id는 내용 없이 둔다
      card('recommendation', '{"recommendationId":99}');
      card('decision', '깨짐');

      const [rec, dec, cmp, missing, broken] = chat.getSession(id).messages;

      expect(rec?.recommendation).toEqual(recommendation);
      expect(dec?.decision).toEqual(decision);
      expect(cmp).not.toHaveProperty('recommendation');
      expect(cmp).not.toHaveProperty('decision');
      expect(missing).not.toHaveProperty('recommendation');
      expect(broken).not.toHaveProperty('decision');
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

    it('Gemini 토큰 사용량을 답 메시지에 남긴다(F5-5)', async () => {
      usage = { promptTokens: 321, completionTokens: 54 };
      const chat = service();
      const { id } = await chat.createSession({});

      await chat.send({ sessionId: id, text: '회의록 요약' }).done;

      expect(chunks.at(-1)?.message).toMatchObject({
        provider: 'gemini',
        finishReason: 'stop',
        promptTokens: 321,
        completionTokens: 54,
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
      const chat = service({ loadKey: async () => key });
      const { id } = await chat.createSession({});
      key = null;

      await chat.send({ sessionId: id, text: '질문' }).done;

      expect(chunks[0]?.message).toMatchObject({ error: 'NO_KEY' });
      expect(requests).toHaveLength(0);
    });

    it('생성 중에 다시 보내면 CHAT_BUSY, 끝나면 다시 보낼 수 있다', async () => {
      let release: () => void = () => {};
      let markCalled: () => void = () => {};
      // 키를 비동기로 읽은 뒤에 Gemini를 부르므로, 불린 것을 기다렸다가 응답을 돌려준다
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      const chat = service({
        generate: () =>
          new Promise((resolve) => {
            release = () => resolve(READY_REPLY);
            markCalled();
          }),
      });
      const { id } = await chat.createSession({});

      const first = chat.send({ sessionId: id, text: '첫째' });
      expect(() => chat.send({ sessionId: id, text: '둘째' })).toThrow(
        ChatBusyError,
      );
      await called;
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

    it('비교 단계에서는 CHAT_STAGE_INVALID', async () => {
      const chat = service();
      const { id } = await chat.createSession({});
      repo.updateSession(id, { stage: 'compare' }, NOW.toISOString());

      expect(() => chat.send({ sessionId: id, text: '안녕' })).toThrow(
        ChatStageInvalidError,
      );
    });
  });
  describe('해결 단계 (F5-4)', () => {
    const RESULT: OllamaChatResult = {
      content: '반복문 밖으로 빼세요.',
      doneReason: 'stop',
      promptEvalCount: 120,
      evalCount: 40,
      evalDurationNs: 2e9,
      loadDurationNs: 1.5e9,
    };

    // 조각을 차례로 보내고 RESULT를 돌려주는 가짜 Ollama
    function streaming(
      pieces: string[],
      result: OllamaChatResult = RESULT,
      seen: OllamaChatStreamRequest[] = [],
    ) {
      return async (req: OllamaChatStreamRequest) => {
        seen.push(req);
        for (const piece of pieces) req.onChunk(piece);
        return result;
      };
    }

    // 상담을 마치고(intake 준비) 해결 단계로 넘어온 세션
    async function solveSession(chat: ChatService) {
      const { id } = await chat.createSession({});
      await chat.send({ sessionId: id, text: '회의록 요약' }).done;
      await chat.startSolve({ sessionId: id, ollamaTag: 'qwen3:8b' });
      chunks.length = 0;
      return id;
    }

    it('startSolve는 단계를 바꾸고 문제 요약을 넘기며 구분선을 남긴다', async () => {
      const chat = service();
      const { id } = await chat.createSession({});
      await chat.send({ sessionId: id, text: '회의록 요약' }).done;

      const session = await chat.startSolve({
        sessionId: id,
        ollamaTag: ' qwen3:8b ',
      });

      expect(session).toMatchObject({
        stage: 'solve',
        chosenOllamaTag: 'qwen3:8b',
        problemSummary: '한국어 회의록을 세 줄로 요약',
      });
      expect(session.messages.at(-1)).toMatchObject({
        role: 'system',
        kind: 'handoff',
        stage: 'solve',
        content: '여기부터 qwen3:8b가 답합니다 (내 PC에서만 처리)',
      });
    });

    it('해결 중에 다시 부르면 모델을 바꾸고 구분선을 하나 더 남긴다', async () => {
      const chat = service({
        listInstalledModels: async () => ['qwen3:8b', 'gemma4:latest'],
      });
      const id = await solveSession(chat);

      const session = await chat.startSolve({
        sessionId: id,
        ollamaTag: 'gemma4',
      });

      expect(session.chosenOllamaTag).toBe('gemma4');
      expect(session.messages.filter((m) => m.kind === 'handoff')).toHaveLength(
        2,
      );
    });

    it('startSolve: 설치되지 않은 모델, 없는 세션, 생성 중인 세션', async () => {
      let release: () => void = () => {};
      const chat = service({
        generate: () =>
          new Promise((resolve) => {
            release = () => resolve(READY_REPLY);
          }),
      });
      const { id } = await chat.createSession({});

      await expect(
        chat.startSolve({ sessionId: id, ollamaTag: 'phi4:14b' }),
      ).rejects.toBeInstanceOf(ChatModelNotInstalledError);
      await expect(
        chat.startSolve({ sessionId: 99, ollamaTag: 'qwen3:8b' }),
      ).rejects.toBeInstanceOf(ChatSessionNotFoundError);

      const sent = chat.send({ sessionId: id, text: '질문' });
      await expect(
        chat.startSolve({ sessionId: id, ollamaTag: 'qwen3:8b' }),
      ).rejects.toBeInstanceOf(ChatBusyError);
      release();
      await sent.done;
    });

    it('요약을 시스템 지시문에 넣고 num_ctx는 intake 문맥 길이로 보낸다', async () => {
      const seen: OllamaChatStreamRequest[] = [];
      const chat = service({ chatStream: streaming([], RESULT, seen) });
      const id = await solveSession(chat);

      await chat.send({ sessionId: id, text: '이 함수 봐 줘' }).done;
      await chat.send({ sessionId: id, text: '더 빠르게?' }).done;

      expect(seen[1]).toMatchObject({
        model: 'qwen3:8b',
        options: { num_ctx: 8192 },
        messages: [
          {
            role: 'system',
            content: buildSolveInstruction('한국어 회의록을 세 줄로 요약'),
          },
          // 상담 대화는 넘기지 않는다
          { role: 'user', content: '이 함수 봐 줘' },
          { role: 'assistant', content: RESULT.content },
          { role: 'user', content: '더 빠르게?' },
        ],
      });
    });

    it('모델 실행 설정(F4-6)의 문맥 길이가 있으면 세션 값보다 먼저 쓴다', async () => {
      const seen: OllamaChatStreamRequest[] = [];
      const asked: string[] = [];
      let saved: number | null = 2048;
      const chat = service({
        chatStream: streaming([], RESULT, seen),
        modelNumCtx: (tag) => {
          asked.push(tag);
          return saved;
        },
      });
      const id = await solveSession(chat);

      await chat.send({ sessionId: id, text: '이 함수 봐 줘' }).done;
      saved = null;
      await chat.send({ sessionId: id, text: '더 빠르게?' }).done;

      expect(asked).toEqual(['qwen3:8b', 'qwen3:8b']);
      expect(seen.map((r) => r.options)).toEqual([
        { num_ctx: 2048 },
        { num_ctx: 8192 },
      ]);
    });

    it('바로 해결 단계로 만든 세션은 num_ctx 8,192', async () => {
      const seen: OllamaChatStreamRequest[] = [];
      const chat = service({ chatStream: streaming([], RESULT, seen) });
      const { id } = await chat.createSession({ ollamaTag: 'qwen3:8b' });

      await chat.send({ sessionId: id, text: '안녕' }).done;

      expect(seen[0]?.options).toEqual({ num_ctx: 8192 });
      expect(seen[0]?.messages[0]).toEqual({
        role: 'system',
        content: buildSolveInstruction(null),
      });
    });

    it('토큰 조각을 보내고 끝나면 측정값을 저장한다', async () => {
      const chat = service({
        chatStream: streaming(['반복문 ', '밖으로 빼세요.']),
      });
      const id = await solveSession(chat);

      const sent = chat.send({ sessionId: id, text: '이 함수 봐 줘' });
      await sent.done;

      expect(chunks.map((c) => [c.text, c.done])).toEqual([
        ['반복문 ', false],
        ['밖으로 빼세요.', false],
        ['', true],
      ]);
      expect(chunks.at(-1)?.message).toEqual(
        expect.objectContaining({
          id: sent.assistantMessageId,
          stage: 'solve',
          provider: 'ollama',
          model: 'qwen3:8b',
          content: '반복문 밖으로 빼세요.',
          promptTokens: 120,
          completionTokens: 40,
          loadMs: 1500,
          tokensPerSec: 20,
          options: { num_ctx: 8192 },
          finishReason: 'stop',
          error: null,
          // 시작 400, 첫 조각 800, 끝 1200
          ttftMs: 400,
          latencyMs: 800,
        }),
      );
    });

    it('done_reason이 length면 finishReason length', async () => {
      const chat = service({
        chatStream: streaming(['끊긴'], { ...RESULT, doneReason: 'length' }),
      });
      const id = await solveSession(chat);

      await chat.send({ sessionId: id, text: '길게 써 줘' }).done;

      expect(chunks.at(-1)?.message?.finishReason).toBe('length');
    });

    it('생성하는 동안 로컬 모델을 잠그고 끝나면 푼다', async () => {
      let finishStream: () => void = () => {};
      const chat = service({
        chatStream: () =>
          new Promise((resolve) => {
            finishStream = () => resolve(RESULT);
          }),
      });
      const id = await solveSession(chat);

      const sent = chat.send({ sessionId: id, text: '질문' });
      expect(lock.holder).toBe('solve');
      expect(lock.holderUsing('qwen3:8b')).toBe('solve');
      finishStream();
      await sent.done;

      expect(lock.holder).toBeNull();
    });

    it('테스트가 생성 중이면 LOCAL_MODEL_BUSY이고 아무것도 저장하지 않는다', async () => {
      const chat = service({ chatStream: streaming([]) });
      const id = await solveSession(chat);
      const before = chat.getSession(id).messages.length;
      lock.acquire('test');

      expect(() => chat.send({ sessionId: id, text: '질문' })).toThrow(
        LocalModelBusyError,
      );
      expect(chat.getSession(id).messages).toHaveLength(before);
    });

    it('취소하면 받은 데까지 저장하고 cancelled', async () => {
      const chat = service({
        chatStream: (req) =>
          new Promise((_resolve, reject) => {
            req.onChunk('받은 ');
            req.onChunk('데까지');
            req.signal?.addEventListener('abort', () =>
              reject(req.signal?.reason),
            );
          }),
      });
      const id = await solveSession(chat);

      const sent = chat.send({ sessionId: id, text: '질문' });
      chat.cancelSend(id);
      await sent.done;

      expect(chunks.at(-1)?.message).toMatchObject({
        content: '받은 데까지',
        finishReason: 'cancelled',
        error: null,
      });
      expect(lock.holder).toBeNull();
    });

    it.each(['OLLAMA_TIMEOUT', 'OLLAMA_UNAVAILABLE'] as const)(
      '%s면 받은 데까지 저장하고 error로 남긴다',
      async (code) => {
        const chat = service({
          chatStream: async (req) => {
            req.onChunk('일부');
            throw new OllamaError(code, '실패');
          },
        });
        const id = await solveSession(chat);

        await chat.send({ sessionId: id, text: '질문' }).done;

        expect(chunks.at(-1)?.message).toMatchObject({
          content: '일부',
          finishReason: 'error',
          error: code,
        });
      },
    );

    it('생성 중에 세션을 지우면 멈추고 잠금을 푼다', async () => {
      const chat = service({
        chatStream: (req) =>
          new Promise((_resolve, reject) => {
            req.signal?.addEventListener('abort', () =>
              reject(req.signal?.reason),
            );
          }),
      });
      const id = await solveSession(chat);

      const sent = chat.send({ sessionId: id, text: '질문' });
      chat.deleteSession(id);
      await sent.done;

      expect(chunks).toEqual([]);
      expect(lock.holder).toBeNull();
    });
  });
});
