import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createOllamaClient } from '../adapters/ollama';
import { createInstalledRepository } from '../db/installed-repository';
import { loadModels } from '../seed/models';
import {
  scanInstalledModels,
  toCatalogVariants,
} from '../services/installed-scan';
import { IPC } from '../../shared/ipc';
import { createInstalledHandlers } from './installed-handlers';

// 시작 스캔을 돌려줄 수 있도록 scanInBackground를 반환한다(main.ts가 창을 만든 뒤 부른다).
export function registerInstalledIpc(db: DatabaseSync | null) {
  const client = createOllamaClient();
  const repository = db ? createInstalledRepository(db) : null;
  const handlers = createInstalledHandlers(
    repository
      ? () =>
          scanInstalledModels({
            listModels: client.listModels,
            loadCatalogVariants: () => toCatalogVariants(loadModels()),
            repository,
            now: () => new Date(),
          })
      : null,
  );
  ipcMain.handle(IPC.installed.scan, () => handlers.scan());
  return { scanInBackground: () => handlers.scanInBackground() };
}
