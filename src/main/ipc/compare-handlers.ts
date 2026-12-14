// compare:* 핸들러 본문(F1-10). electron을 import하지 않아 IPC 없이 테스트한다.
// 결과를 저장하지 않으므로 user.db 없이도 동작한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import type { ComparePlayground } from '../services/compare-playground';
import { LocalModelBusyError } from '../services/local-model-lock';
import {
  normalizeOllamaTag,
  TestModelNotInstalledError,
} from '../services/model-test-runner';
import type { IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const PROMPT_MAX_CHARS = 8000;

const OllamaTagSchema = z.string().trim().min(1).max(200);

export const CompareSendInputSchema = z
  .strictObject({
    modelTags: z.tuple([OllamaTagSchema, OllamaTagSchema]),
    prompt: z.string().trim().min(1).max(PROMPT_MAX_CHARS),
    system: z.string().trim().max(PROMPT_MAX_CHARS).optional(),
  })
  .refine(
    (input) =>
      normalizeOllamaTag(input.modelTags[0]) !==
      normalizeOllamaTag(input.modelTags[1]),
    { message: '서로 다른 두 모델을 골라야 합니다', path: ['modelTags'] },
  )
  // 빈 시스템 지시문은 보내지 않는다
  .transform((input) => ({
    ...input,
    system: input.system ? input.system : undefined,
  }));

const CompareCancelInputSchema = z.strictObject({
  compareId: z.string().min(1).max(100),
});

export function createCompareHandlers(
  playground: Pick<ComparePlayground, 'send' | 'cancel'>,
) {
  return {
    async send(raw: unknown): Promise<IpcResult<{ compareId: string }>> {
      const input = CompareSendInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      try {
        return ok(await playground.send(input.data));
      } catch (e) {
        if (
          e instanceof TestModelNotInstalledError ||
          e instanceof LocalModelBusyError ||
          e instanceof OllamaError
        ) {
          return fail(e.code, e.message);
        }
        log.error('비교 플레이그라운드 시작 실패', e);
        return fail('INTERNAL_ERROR', '비교를 시작하지 못했습니다');
      }
    },

    async cancel(raw: unknown): Promise<IpcResult<null>> {
      const input = CompareCancelInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      playground.cancel(input.data.compareId);
      return ok(null);
    },
  };
}
