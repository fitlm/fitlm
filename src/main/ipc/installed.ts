import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { checkDiskSpaceForPull } from '../adapters/disk';
import { checkHfFileUpdate, parseHfRepoInput } from '../adapters/hf-hub';
import {
  resolveRealFilePath,
  sha256File,
  statFileForHash,
  statRegularFile,
} from '../adapters/local-file';
import { createOllamaClient } from '../adapters/ollama';
import { createOllamaRegistryClient } from '../adapters/ollama-registry';
import { createChatSessionRepository } from '../db/chat-session-repository';
import { createInstalledRepository } from '../db/installed-repository';
import { loadModels } from '../seed/models';
import { lookupHfFileSize } from '../services/hf-candidates';
import {
  createInstalledPull,
  createPullCompletedHook,
} from '../services/installed-pull';
import { createManualInstalled } from '../services/installed-manual';
import { createInstalledRemove } from '../services/installed-remove';
import { createInstalledUpdateCheck } from '../services/installed-update';
import { createOllamaUpdateCheck } from '../services/installed-update-ollama';
import { normalizeOllamaTag } from '../services/installed-sync';
import {
  scanInstalledModels,
  toCatalogVariants,
} from '../services/installed-scan';
import type { LocalModelLock } from '../services/local-model-lock';
import type { PullManager } from '../services/pull-manager';
import { IPC, type InstalledPullProgress } from '../../shared/ipc';
import { createHfLookupDeps } from './hf-lookup';
import { createInstalledHandlers } from './installed-handlers';

function broadcastPull(progress: InstalledPullProgress) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.installed.pullProgress, progress);
    }
  }
}

// pullManager는 챗봇 비교(F5-3)와 함께 쓰는 하나다(받기는 앱 전체에서 순서대로 한다).
// 받기가 끝나면 스캔하고 세션 표시를 남기는 후처리를 여기서 걸어 두므로, F5-3 경로도 같은 처리를 받는다.
// scanInBackground는 main.ts가 창을 만든 뒤 부른다.
// localModelLock은 테스트·해결 대화와 같이 쓰는 잠금이다. 생성 중인 모델은 지우지 않는다(F4-5).
export function registerInstalledIpc(
  db: DatabaseSync | null,
  pullManager: PullManager,
  localModelLock: LocalModelLock,
) {
  const client = createOllamaClient();
  const hfLookup = createHfLookupDeps();
  const repository = db ? createInstalledRepository(db) : null;
  const sessions = db ? createChatSessionRepository(db) : null;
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
    repository && sessions
      ? createInstalledPull({
          pull: pullManager,
          getVersion: client.getVersion,
          listInstalledTags: async () =>
            (await client.listModels()).map((m) => m.name),
          catalogFileSizes: new Map(
            loadModels().flatMap((m) =>
              m.variants.flatMap((v) =>
                v.ollamaTag
                  ? [
                      [
                        normalizeOllamaTag(v.ollamaTag),
                        v.fileSizeBytes,
                      ] as const,
                    ]
                  : [],
              ),
            ),
          ),
          // 후보 넓히기(F1-3) hf.co 태그도 크기를 찾아 디스크를 미리 확인한다
          getHfFileSize: (tag) => lookupHfFileSize(hfLookup, tag),
          checkDiskSpace: (bytes) => checkDiskSpaceForPull(bytes),
          sessionExists: (id) => sessions.getSession(id) !== null,
          onProgress: broadcastPull,
        })
      : null,
    repository
      ? {
          list: repository.listActive,
          service: createManualInstalled({
            findModelName: (modelId) =>
              loadModels().find((m) => m.id === modelId)?.name ?? null,
            statFile: statRegularFile,
            resolveRealPath: (filePath) => resolveRealFilePath(filePath),
            parseRepo: parseHfRepoInput,
            upsertManualHf: repository.upsertManualHf,
            getActiveById: repository.getActiveById,
            unregisterHf: (id) => repository.unregisterHf(id),
          }),
        }
      : null,
    repository && sessions
      ? createInstalledRemove({
          lock: localModelLock,
          isPulling: (tag) => pullManager.isPulling(tag),
          listModels: client.listModels,
          deleteModel: client.deleteModel,
          getSession: (id) => sessions.getSession(id),
          getActiveByTag: repository.getActiveByTag,
          markRemoved: (id) => repository.markRemoved(id),
        })
      : null,
    repository
      ? createInstalledUpdateCheck({
          getActiveById: repository.getActiveById,
          getHfFileHash: repository.getHfFileHash,
          saveHfFileHash: repository.saveHfFileHash,
          statFile: statFileForHash,
          hashFile: (filePath) => sha256File(filePath),
          checkHf: (input) => checkHfFileUpdate(input),
          checkOllama: createOllamaUpdateCheck({
            registry: createOllamaRegistryClient(),
            hasBlob: client.hasBlob,
            // Ollama는 Apple Silicon에서 list의 mlx 자식을 먼저 받는다. x64 앱이 Rosetta로 돌면
            // process.arch로는 알 수 없어 macOS 전체를 본다(Intel Mac은 크기를 잃지만 틀리지 않는다).
            listChildUnknown: process.platform === 'darwin',
          }),
        })
      : null,
  );
  if (repository) {
    pullManager.setCompletedHook(
      createPullCompletedHook({
        scan: async () => (await handlers.scan()).ok,
        markAddedBySession: repository.markAddedBySession,
      }),
    );
  }
  ipcMain.handle(IPC.installed.scan, () => handlers.scan());
  ipcMain.handle(IPC.installed.list, () => handlers.list());
  ipcMain.handle(IPC.installed.selectFile, (event) =>
    handlers.selectFile(async () => {
      const options = {
        properties: ['openFile' as const],
        filters: [{ name: 'GGUF', extensions: ['gguf'] }],
      };
      const parent = BrowserWindow.fromWebContents(event.sender);
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }),
  );
  ipcMain.handle(IPC.installed.create, (_event, raw: unknown) =>
    handlers.create(raw),
  );
  ipcMain.handle(IPC.installed.unregister, (_event, raw: unknown) =>
    handlers.unregister(raw),
  );
  ipcMain.handle(IPC.installed.checkUpdate, (_event, raw: unknown) =>
    handlers.checkUpdate(raw),
  );
  ipcMain.handle(IPC.installed.pull, (_event, raw: unknown) =>
    handlers.pull(raw),
  );
  ipcMain.handle(IPC.installed.pullCancel, (_event, raw: unknown) =>
    handlers.cancel(raw),
  );
  ipcMain.handle(IPC.installed.remove, (_event, raw: unknown) =>
    handlers.remove(raw),
  );
  return {
    scan: () => handlers.scan(),
    scanInBackground: () => handlers.scanInBackground(),
  };
}
