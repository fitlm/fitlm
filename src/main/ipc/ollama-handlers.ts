// ollama:unload 핸들러 본문(F6-2). electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { OllamaLogUnavailableError } from '../adapters/ollama-logs';
import { log } from '../logger';
import {
  LocalModelBusyError,
  type LocalModelLock,
} from '../services/local-model-lock';
import type { IpcResult, OllamaLogs } from '../../shared/ipc';
import { fail, ok } from './result';

const UnloadInputSchema = z.strictObject({
  ollamaTag: z.string().trim().min(1),
});

// 커서는 앱이 만든 값이라 길 이유가 없다. 이상한 값은 형식 검사에서 막는다.
const LogsInputSchema = z.strictObject({
  fromOffset: z.string().min(1).max(1_000).optional(),
});

export type OllamaHandlerDeps = {
  lock: Pick<LocalModelLock, 'holderUsing'>;
  unload: (ollamaTag: string) => Promise<void>;
  readLogs: (fromOffset?: string) => Promise<OllamaLogs>;
};

export function createOllamaHandlers(deps: OllamaHandlerDeps) {
  return {
    async logs(raw: unknown): Promise<IpcResult<OllamaLogs>> {
      const input = LogsInputSchema.safeParse(raw ?? {});
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      try {
        return ok(await deps.readLogs(input.data.fromOffset));
      } catch (e) {
        if (e instanceof OllamaLogUnavailableError) {
          return fail(e.code, e.message);
        }
        log.error('Ollama 로그 읽기 실패', e);
        return fail('INTERNAL_ERROR', 'Ollama 로그를 읽지 못했습니다');
      }
    },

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
