// chat:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import { LocalModelBusyError } from '../services/local-model-lock';
import {
  CHAT_TEXT_MAX,
  ChatBusyError,
  ChatModelNotInstalledError,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
  GeminiNotConfiguredError,
  type ChatService,
} from '../services/chat-service';
import type {
  ChatSendResponse,
  ChatSessionDetail,
  ChatSessionSummary,
  IpcResult,
} from '../../shared/ipc';
import { fail, ok } from './result';

const CreateSessionInputSchema = z.strictObject({
  ollamaTag: z.string().trim().min(1).optional(),
});

const SessionIdInputSchema = z.strictObject({
  sessionId: z.number().int().positive(),
});

const StartSolveInputSchema = z.strictObject({
  sessionId: z.number().int().positive(),
  ollamaTag: z.string().trim().min(1),
});

const SendInputSchema = z.strictObject({
  sessionId: z.number().int().positive(),
  text: z.string().trim().min(1).max(CHAT_TEXT_MAX),
});

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

// 핸들러가 부르는 서비스 메서드만. 테스트에서 가짜로 바꿀 수 있게 한다.
export type ChatHandlerService = Pick<
  ChatService,
  | 'createSession'
  | 'listSessions'
  | 'getSession'
  | 'deleteSession'
  | 'send'
  | 'cancelSend'
  | 'startSolve'
>;

// 서비스 예외를 명세 11장 에러 코드로 바꾼다. 모르는 예외는 INTERNAL_ERROR로 감싼다.
function toError(e: unknown, action: string): IpcResult<never> {
  if (
    e instanceof ChatSessionNotFoundError ||
    e instanceof ChatBusyError ||
    e instanceof ChatStageInvalidError ||
    e instanceof GeminiNotConfiguredError ||
    e instanceof ChatModelNotInstalledError ||
    e instanceof LocalModelBusyError ||
    e instanceof OllamaError
  ) {
    return fail(e.code, e.message);
  }
  log.error(`${action} 실패`, e);
  return fail('INTERNAL_ERROR', `${action}에 실패했습니다`);
}

export function createChatHandlers(service: ChatHandlerService | null) {
  return {
    async createSession(raw: unknown): Promise<IpcResult<ChatSessionDetail>> {
      const input = CreateSessionInputSchema.safeParse(raw ?? {});
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await service.createSession(input.data));
      } catch (e) {
        return toError(e, '대화 만들기');
      }
    },

    async listSessions(): Promise<IpcResult<{ items: ChatSessionSummary[] }>> {
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok({ items: service.listSessions() });
      } catch (e) {
        return toError(e, '대화 목록 조회');
      }
    },

    async getSession(raw: unknown): Promise<IpcResult<ChatSessionDetail>> {
      const input = SessionIdInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(service.getSession(input.data.sessionId));
      } catch (e) {
        return toError(e, '대화 조회');
      }
    },

    async deleteSession(raw: unknown): Promise<IpcResult<null>> {
      const input = SessionIdInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        service.deleteSession(input.data.sessionId);
        return ok(null);
      } catch (e) {
        return toError(e, '대화 삭제');
      }
    },

    async send(raw: unknown): Promise<IpcResult<ChatSendResponse>> {
      const input = SendInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        const { userMessageId, assistantMessageId } = service.send(input.data);
        return ok({ userMessageId, assistantMessageId });
      } catch (e) {
        return toError(e, '메시지 보내기');
      }
    },

    async cancelSend(raw: unknown): Promise<IpcResult<null>> {
      const input = SessionIdInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        service.cancelSend(input.data.sessionId);
        return ok(null);
      } catch (e) {
        return toError(e, '생성 취소');
      }
    },

    async startSolve(raw: unknown): Promise<IpcResult<ChatSessionDetail>> {
      const input = StartSolveInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await service.startSolve(input.data));
      } catch (e) {
        return toError(e, '해결 단계 시작');
      }
    },
  };
}
