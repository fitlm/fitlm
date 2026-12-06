// ollama:unload 핸들러 본문(F6-2). electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import {
  LocalModelBusyError,
  type LocalModelLock,
} from '../services/local-model-lock';
import type { IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const UnloadInputSchema = z.strictObject({
  ollamaTag: z.string().trim().min(1),
});

export type OllamaHandlerDeps = {
  lock: Pick<LocalModelLock, 'holderUsing'>;
  unload: (ollamaTag: string) => Promise<void>;
};

export function createOllamaHandlers(deps: OllamaHandlerDeps) {
  return {
    // 테스트·해결 대화가 이 모델로 생성 중이면 LOCAL_MODEL_BUSY
    async unload(raw: unknown): Promise<IpcResult<null>> {
      const input = UnloadInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      const { ollamaTag } = input.data;
      try {
        const holder = deps.lock.holderUsing(ollamaTag);
        if (holder) throw new LocalModelBusyError(holder);
        await deps.unload(ollamaTag);
        return ok(null);
      } catch (e) {
        if (e instanceof LocalModelBusyError || e instanceof OllamaError) {
          return fail(e.code, e.message);
        }
        log.error('모델 내리기 실패', e);
        return fail('INTERNAL_ERROR', '모델을 메모리에서 내리지 못했습니다');
      }
    },
  };
}
