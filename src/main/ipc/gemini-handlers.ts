// gemini:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
// 키 원문이 응답·로그·오류 메시지에 섞이지 않도록 주의한다.
import { z } from 'zod';
import { GeminiError } from '../adapters/gemini';
import { log } from '../logger';
import {
  SecureStorageUnavailableError,
  type GeminiKeyService,
} from '../services/gemini-key';
import type { GeminiStatus, IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const SetKeyInputSchema = z.strictObject({
  apiKey: z.string().trim().min(1).max(512),
});

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

function toSetKeyError(e: unknown): IpcResult<never> {
  if (e instanceof SecureStorageUnavailableError) {
    return fail(e.code, 'OS 보안 저장소를 쓸 수 없어 키를 저장하지 못했습니다');
  }
  if (e instanceof GeminiError) {
    switch (e.reason) {
      case 'KEY_INVALID':
        return fail('GEMINI_KEY_INVALID', 'Gemini가 키를 거부했습니다');
      case 'OFFLINE':
      case 'TIMEOUT':
        return fail('NETWORK_UNAVAILABLE', 'Gemini에 연결하지 못했습니다');
      case 'RATE_LIMITED':
        return fail('UPSTREAM_RATE_LIMITED', 'Gemini 요청 한도를 넘었습니다');
      case 'BAD_RESPONSE':
        break;
    }
  }
  // 예외 객체만 남기고 입력값은 남기지 않는다.
  log.error('Gemini 키 저장 실패', e);
  return fail('INTERNAL_ERROR', 'Gemini 키를 저장하지 못했습니다');
}

export function createGeminiHandlers(service: GeminiKeyService | null) {
  return {
    async status(): Promise<IpcResult<GeminiStatus>> {
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await service.status());
      } catch (e) {
        log.error('Gemini 키 상태 조회 실패', e);
        return fail('INTERNAL_ERROR', 'Gemini 키 상태를 확인하지 못했습니다');
      }
    },

    async setKey(raw: unknown): Promise<IpcResult<null>> {
      const input = SetKeyInputSchema.safeParse(raw);
      if (!input.success) {
        // zod 메시지에 값이 섞이지 않도록 고정 문구만 돌려준다.
        return fail('VALIDATION_ERROR', 'apiKey는 1~512자 문자열이어야 합니다');
      }
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        await service.setKey(input.data.apiKey);
        return ok(null);
      } catch (e) {
        return toSetKeyError(e);
      }
    },

    async clearKey(): Promise<IpcResult<null>> {
      if (!service) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        service.clearKey();
        return ok(null);
      } catch (e) {
        log.error('Gemini 키 삭제 실패', e);
        return fail('INTERNAL_ERROR', 'Gemini 키를 지우지 못했습니다');
      }
    },
  };
}
