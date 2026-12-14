// F1-10 비교 플레이그라운드 IPC 등록.
import { BrowserWindow, ipcMain } from 'electron';
import { createOllamaClient } from '../adapters/ollama';
import { ComparePlayground } from '../services/compare-playground';
import type { LocalModelLock } from '../services/local-model-lock';
import { IPC, type CompareSendChunk } from '../../shared/ipc';
import { createCompareHandlers } from './compare-handlers';

// 생성 도중 창을 닫았다 다시 열어도 새 창이 받도록 열린 창 전체에 보낸다.
function broadcastChunk(chunk: CompareSendChunk) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.compare.sendChunk, chunk);
    }
  }
}

// localModelLock은 테스트(F1-6)·해결 대화(F5-4)와 같이 쓰는 로컬 모델 잠금이다.
// modelNumCtx는 모델 실행 설정(F4-6)의 문맥 길이다. 저장한 값이 없으면 null.
export function registerCompareIpc(
  localModelLock: LocalModelLock,
  modelNumCtx: (ollamaTag: string) => number | null,
) {
  const ollama = createOllamaClient();
  const handlers = createCompareHandlers(
    new ComparePlayground({
      listInstalledModels: async () =>
        (await ollama.listModels()).map((m) => m.name),
      chatStream: ollama.chatStream,
      localModelLock,
      onChunk: broadcastChunk,
      modelNumCtx,
    }),
  );
  ipcMain.handle(IPC.compare.send, (_event, input) => handlers.send(input));
  ipcMain.handle(IPC.compare.sendCancel, (_event, input) =>
    handlers.cancel(input),
  );
}
