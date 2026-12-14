import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { probeNativeHardware } from '../adapters/hardware-native';
import {
  readBasicSystemHardware,
  readSystemHardware,
} from '../adapters/system-info';
import { createHardwareProfileRepository } from '../db/hardware-profile-repository';
import {
  createSettingsRepository,
  SETTING_KEYS,
} from '../db/settings-repository';
import { loadGpus } from '../seed/gpus';
import { createHardwareDetector } from '../services/hardware-detect';
import { IPC } from '../../shared/ipc';
import { createHardwareHandlers } from './hardware-handlers';

// 시작 감지를 돌려줄 수 있도록 detectInBackground를 반환한다(main.ts가 창을 만든 뒤 부른다).
export function registerHardwareIpc(db: DatabaseSync | null) {
  const handlers = createHardwareHandlers(
    db
      ? createHardwareDetector({
          readSystem: () => readSystemHardware(),
          probeNative: () => probeNativeHardware(),
          // 기준 데이터(SeedGpu)가 카탈로그 항목 모양을 그대로 갖고 있어 변환 없이 넘긴다.
          loadCatalog: loadGpus,
          readFallbackSystem: () => readBasicSystemHardware(),
          repository: createHardwareProfileRepository(db),
          consent: createConsentStore(db),
        })
      : null,
  );
  ipcMain.handle(IPC.hardware.detect, (_event, raw: unknown) =>
    handlers.detect(raw),
  );
  ipcMain.handle(IPC.hardware.saveOverride, (_event, raw: unknown) =>
    handlers.saveOverride(raw),
  );
  ipcMain.handle(IPC.hardware.getConsent, () => handlers.getConsent());
  ipcMain.handle(IPC.hardware.setConsent, (_event, raw: unknown) =>
    handlers.setConsent(raw),
  );
  return { detectInBackground: handlers.detectInBackground };
}

// 저장값이 boolean이 아니면(손상) 아직 묻지 않은 것으로 보고 다시 묻는다.
function createConsentStore(db: DatabaseSync) {
  const settings = createSettingsRepository(db);
  return {
    get() {
      const value = settings.get(SETTING_KEYS.hardwareConsent);
      return typeof value === 'boolean' ? value : null;
    },
    set(granted: boolean) {
      settings.set(SETTING_KEYS.hardwareConsent, granted);
    },
  };
}
