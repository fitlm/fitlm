// modelSettings:* 핸들러 본문(F4-6). electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import { InstalledNotFoundError } from '../services/installed-remove';
import { normalizeOllamaTag } from '../services/installed-sync';
import {
  ModelSettingsValidationError,
  type ModelSettingsService,
} from '../services/model-settings';
import type { IpcResult, ModelSettingsResponse } from '../../shared/ipc';
import { fail, ok } from './result';

function isOllamaTag(tag: string): boolean {
  try {
    normalizeOllamaTag(tag);
    return true;
  } catch {
    return false;
  }
}

const OllamaTagSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(isOllamaTag, 'Ollama 태그 형식이 아닙니다');

const GetInputSchema = z.strictObject({ ollamaTag: OllamaTagSchema });

// 범위(1,024~모델 상한)는 모델마다 달라 서비스가 검증한다
const SetInputSchema = z.strictObject({
  ollamaTag: OllamaTagSchema,
  settings: z.strictObject({
    numCtx: z.number().int().nullable().optional(),
  }),
});

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

// user.db를 열지 못했으면 service가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function createModelSettingsHandlers(
  service: Pick<ModelSettingsService, 'get' | 'set'> | null,
) {
  return {
    async get(raw: unknown): Promise<IpcResult<ModelSettingsResponse>> {
      const input = GetInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await service.get(input.data.ollamaTag));
      } catch (e) {
        log.error('모델 실행 설정 조회 실패', e);
        return fail('INTERNAL_ERROR', '실행 설정을 불러오지 못했습니다');
      }
    },

    async set(raw: unknown): Promise<IpcResult<ModelSettingsResponse>> {
      const input = SetInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await service.set(input.data));
      } catch (e) {
        if (
          e instanceof ModelSettingsValidationError ||
          e instanceof InstalledNotFoundError ||
          e instanceof OllamaError
        ) {
          return fail(e.code, e.message);
        }
        log.error('모델 실행 설정 저장 실패', e);
        return fail('INTERNAL_ERROR', '실행 설정을 저장하지 못했습니다');
      }
    },
  };
}
