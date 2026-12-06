import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, ipcMain } from 'electron';
import { createGeminiClient, GEMINI_DEFAULT_MODEL } from '../adapters/gemini';
import { createOllamaClient } from '../adapters/ollama';
import { createChatSessionRepository } from '../db/chat-session-repository';
import { loadModels } from '../seed/models';
import { collectChoices } from '../services/chat-consult';
import { ChatService } from '../services/chat-service';
import type { GeminiKeyService } from '../services/gemini-key';
import type { LocalModelLock } from '../services/local-model-lock';
import { IPC, type ChatSendChunk } from '../../shared/ipc';
import { createChatHandlers } from './chat-handlers';

// 상담(F5-2)은 대화 기록을 함께 보내 응답이 길 수 있어 다른 Gemini 호출(30초)보다 길게 기다린다.
const CONSULT_TIMEOUT_MS = 60_000;

function broadcastChunk(chunk: ChatSendChunk) {
  // 생성 도중 창을 닫았다 다시 열어도 새 창이 받도록 열린 창 전체에 보낸다.
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.chat.sendChunk, chunk);
    }
  }
}

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
// gemini는 F1-9 키 서비스다. 키가 없으면 상담 세션을 만들 수 없다(GEMINI_NOT_CONFIGURED).
// localModelLock은 테스트(F1-6)와 같이 쓰는 로컬 모델 잠금이다.
export function registerChatIpc(
  db: DatabaseSync | null,
  gemini: GeminiKeyService | null,
  localModelLock: LocalModelLock,
) {
  let service: ChatService | null = null;
  if (db) {
    const ollama = createOllamaClient();
    const choices = collectChoices(loadModels());
    service = new ChatService({
      repo: createChatSessionRepository(db),
      loadKey: () => gemini?.loadKey() ?? null,
      generateJson: createGeminiClient({ timeoutMs: CONSULT_TIMEOUT_MS })
        .generateJson,
      consultModel: GEMINI_DEFAULT_MODEL,
      getChoices: () => choices,
      listInstalledModels: async () =>
        (await ollama.listModels()).map((m) => m.name),
      chatStream: ollama.chatStream,
      localModelLock,
      onChunk: broadcastChunk,
    });
  }

  const handlers = createChatHandlers(service);
  ipcMain.handle(IPC.chat.createSession, (_event, raw: unknown) =>
    handlers.createSession(raw),
  );
  ipcMain.handle(IPC.chat.listSessions, () => handlers.listSessions());
  ipcMain.handle(IPC.chat.getSession, (_event, raw: unknown) =>
    handlers.getSession(raw),
  );
  ipcMain.handle(IPC.chat.deleteSession, (_event, raw: unknown) =>
    handlers.deleteSession(raw),
  );
  ipcMain.handle(IPC.chat.send, (_event, raw: unknown) => handlers.send(raw));
  ipcMain.handle(IPC.chat.sendCancel, (_event, raw: unknown) =>
    handlers.cancelSend(raw),
  );
  ipcMain.handle(IPC.chat.startSolve, (_event, raw: unknown) =>
    handlers.startSolve(raw),
  );
}
