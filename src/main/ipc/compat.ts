import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createHardwareProfileReader } from '../db/hardware-profile-repository';
import { loadModels } from '../seed/models';
import { IPC } from '../../shared/ipc';
import { createCompatHandlers } from './compat-handlers';

// 모델 기준 데이터만으로도 판정할 수 있어 user.db가 없어도 등록한다.
// 그때는 저장된 사양이 없는 것과 같이 hardware를 직접 받아야 한다.
export function registerCompatIpc(db: DatabaseSync | null) {
  // F3-3이 수동 보정을 반영하는 읽기 함수로 바꿀 자리는 이 한 줄이다.
  const getStoredHardware = db
    ? createHardwareProfileReader(db).getStoredHardware
    : () => null;
  const handlers = createCompatHandlers({
    findModel: (modelId) => loadModels().find((m) => m.id === modelId) ?? null,
    getStoredHardware,
  });
  ipcMain.handle(IPC.compat.estimate, (_event, raw: unknown) =>
    handlers.estimate(raw),
  );
}
