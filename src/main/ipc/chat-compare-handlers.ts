// chat:recommend·chat:startCompare 핸들러 본문(F5-3). electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import {
  ChatCompareInputError,
  DiskSpaceInsufficientError,
  type ChatCompareService,
} from '../services/chat-compare';
import {
  ChatBusyError,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
} from '../services/chat-service';
import type { IpcResult, RecommendationResponse } from '../../shared/ipc';
import { HardwareInputSchema } from './recommend-handlers';
import { fail, ok } from './result';

const RecommendInputSchema = z.strictObject({
  sessionId: z.number().int().positive(),
  limit: z.number().int().min(1).max(20).optional(),
  hardware: HardwareInputSchema.optional(),
});

const StartCompareInputSchema = z.strictObject({
  sessionId: z.number().int().positive(),
  // 이번 추천 후보 중 1~2개
  ollamaTags: z.array(z.string().trim().min(1)).min(1).max(2),
});

const CancelInputSchema = z.strictObject({
  jobId: z.string().min(1),
});

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export type ChatCompareHandlerService = Pick<
  ChatCompareService,
  'recommend' | 'startCompare' | 'cancelCompare'
>;

function toError(e: unknown, action: string): IpcResult<never> {
  if (
    e instanceof ChatSessionNotFoundError ||
    e instanceof ChatStageInvalidError ||
    e instanceof ChatBusyError ||
    e instanceof ChatCompareInputError ||
    e instanceof DiskSpaceInsufficientError ||
    e instanceof OllamaError
  ) {
    return fail(e.code, e.message);
  }
  log.error(`${action} 실패`, e);
  return fail('INTERNAL_ERROR', `${action}에 실패했습니다`);
}

export function createChatCompareHandlers(
  service: ChatCompareHandlerService | null,
) {
  return {
    async recommend(raw: unknown): Promise<IpcResult<RecommendationResponse>> {
      const input = RecommendInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await service.recommend(input.data));
      } catch (e) {
        return toError(e, '상담 내용으로 추천');
      }
    },

    async startCompare(raw: unknown): Promise<IpcResult<{ jobId: string }>> {
      const input = StartCompareInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        const { jobId } = await service.startCompare(input.data);
        return ok({ jobId });
      } catch (e) {
        return toError(e, '모델 비교 시작');
      }
    },

    // 이미 끝났거나 모르는 jobId여도 성공으로 돌려준다(취소할 것이 없음).
    async cancelCompare(raw: unknown): Promise<IpcResult<null>> {
      const input = CancelInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        service.cancelCompare(input.data.jobId);
        return ok(null);
      } catch (e) {
        return toError(e, '모델 비교 취소');
      }
    },
  };
}
