import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createGeminiClient } from '../adapters/gemini';
import {
  createSettingsRepository,
  SETTING_KEYS,
} from '../db/settings-repository';
import { createSafeStorageCipher } from '../secure/safe-storage-cipher';
import {
  createGeminiKeyService,
  type GeminiKeyService,
} from '../services/gemini-key';
import { IPC } from '../../shared/ipc';
import { createGeminiHandlers } from './gemini-handlers';

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
// 돌려주는 서비스는 F1-3·F1-8에서 Gemini를 부를 때 await loadKey()로 키를 꺼내 쓴다.
export function registerGeminiIpc(
  db: DatabaseSync | null,
): GeminiKeyService | null {
  let service: GeminiKeyService | null = null;
  if (db) {
    const settings = createSettingsRepository(db);
    const client = createGeminiClient();
    service = createGeminiKeyService({
      cipher: createSafeStorageCipher(),
      store: {
        get: () => settings.get(SETTING_KEYS.geminiApiKey),
        set: (cipherText) =>
          settings.set(SETTING_KEYS.geminiApiKey, cipherText),
        delete: () => settings.delete(SETTING_KEYS.geminiApiKey),
      },
      verifyKey: client.verifyKey,
    });
  }

  const handlers = createGeminiHandlers(service);
  ipcMain.handle(IPC.gemini.status, () => handlers.status());
  ipcMain.handle(IPC.gemini.setKey, (_event, raw: unknown) =>
    handlers.setKey(raw),
  );
  ipcMain.handle(IPC.gemini.clearKey, () => handlers.clearKey());
  return service;
}
