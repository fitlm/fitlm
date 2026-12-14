// F4-6 모델 실행 설정 IPC 등록.
import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createOllamaClient } from '../adapters/ollama';
import { createModelSettingsRepository } from '../db/model-settings-repository';
import { loadModels } from '../seed/models';
import { ModelSettingsService } from '../services/model-settings';
import { IPC } from '../../shared/ipc';
import { createModelSettingsHandlers } from './model-settings-handlers';

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
// 돌려주는 함수로 해결 대화(F5-4)와 비교 플레이그라운드(F1-10)가 모델의 문맥 길이를 읽는다.
// 저장한 값이 없거나 user.db가 없으면 null이고, 부르는 쪽이 자기 기본값을 쓴다.
export function registerModelSettingsIpc(
  db: DatabaseSync | null,
): (ollamaTag: string) => number | null {
  const service = db
    ? new ModelSettingsService({
        repo: createModelSettingsRepository(db),
        loadModels,
        showModel: createOllamaClient().showModel,
      })
    : null;
  const handlers = createModelSettingsHandlers(service);
  ipcMain.handle(IPC.modelSettings.get, (_event, raw: unknown) =>
    handlers.get(raw),
  );
  ipcMain.handle(IPC.modelSettings.set, (_event, raw: unknown) =>
    handlers.set(raw),
  );
  return (ollamaTag) => service?.numCtxFor(ollamaTag) ?? null;
}
