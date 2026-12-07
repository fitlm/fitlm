import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createSettingsRepository } from '../db/settings-repository';
import { IPC } from '../../shared/ipc';
import { createSettingsHandlers } from './settings-handlers';

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function registerSettingsIpc(db: DatabaseSync | null) {
  const handlers = createSettingsHandlers(
    db ? createSettingsRepository(db) : null,
  );
  ipcMain.handle(IPC.settings.get, (_event, raw: unknown) => handlers.get(raw));
  ipcMain.handle(IPC.settings.set, (_event, raw: unknown) => handlers.set(raw));
}
