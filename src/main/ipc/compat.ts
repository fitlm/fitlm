import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createHardwareProfileRepository } from '../db/hardware-profile-repository';
import { loadGpus } from '../seed/gpus';
import { loadModels } from '../seed/models';
import { createStoredHardwareReader } from '../services/hardware-resolve';
import { isHfModelId, lookupHfModel } from '../services/hf-candidates';
import { IPC } from '../../shared/ipc';
import { createCompatHandlers } from './compat-handlers';
import { createHfLookupDeps } from './hf-lookup';

// 모델 기준 데이터만으로도 판정할 수 있어 user.db가 없어도 등록한다.
// 그때는 저장된 사양이 없는 것과 같이 hardware를 직접 받아야 한다.
export function registerCompatIpc(db: DatabaseSync | null) {
  // 수동 보정(F3-3)은 서비스 함수가 읽을 때 반영한다.
  const getStoredHardware = db
    ? createStoredHardwareReader({
        getStored: createHardwareProfileRepository(db).get,
        loadCatalog: loadGpus,
      })
    : () => null;
  const hfLookup = createHfLookupDeps();
  const handlers = createCompatHandlers({
    // 기준 데이터에 없는 hf: id는 후보 넓히기(F1-3) 캐시·저장소 조회로 찾는다(모델 상세 F1-2와 같다)
    findModel: async (modelId) =>
      loadModels().find((m) => m.id === modelId) ??
      (isHfModelId(modelId) ? lookupHfModel(hfLookup, modelId) : null),
    getStoredHardware,
  });
  ipcMain.handle(IPC.compat.estimate, (_event, raw: unknown) =>
    handlers.estimate(raw),
  );
}
