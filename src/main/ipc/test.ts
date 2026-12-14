import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, ipcMain } from 'electron';
import { createGeminiClient } from '../adapters/gemini';
import { createOllamaClient } from '../adapters/ollama';
import { createChatSessionRepository } from '../db/chat-session-repository';
import { createTestRunRepository } from '../db/test-run-repository';
import { log } from '../logger';
import type { GeminiKeyService } from '../services/gemini-key';
import type { LocalModelLock } from '../services/local-model-lock';
import { TestRunner } from '../services/model-test-runner';
import { getTestItems, loadTestItems } from '../seed/test-items';
import { IPC, type TestRunProgress } from '../../shared/ipc';
import { createTestHandlers } from './test-handlers';

function broadcastProgress(progress: TestRunProgress) {
  // 테스트 도중 창을 닫았다 다시 열어도 새 창이 진행률을 받도록 매번 열린 창 전체에 보낸다.
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.test.runProgress, progress);
    }
  }
}

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
// gemini는 F1-9 키 서비스다. 키가 없으면 맞춤 테스트 대신 기본 테스트로 한다(NO_KEY).
// localModelLock은 해결 대화(F5-4)와 같이 쓰는 로컬 모델 잠금이다.
export function registerTestIpc(
  db: DatabaseSync | null,
  gemini: GeminiKeyService | null,
  localModelLock: LocalModelLock,
): TestRunner | null {
  let handlers = createTestHandlers(null);
  let testRunner: TestRunner | null = null;

  if (db) {
    const repo = createTestRunRepository(
      db,
      undefined,
      (itemId) =>
        loadTestItems().find((item) => item.id === itemId)?.question ?? null,
    );
    const recovered = repo.failInterruptedRuns(new Date().toISOString());
    if (recovered > 0) {
      log.warn(`중단된 테스트 실행 ${recovered}개를 failed로 정리`);
    }

    const ollama = createOllamaClient();
    const runner = new TestRunner({
      listInstalledModels: async () =>
        (await ollama.listModels()).map((m) => m.name),
      getTestItems,
      // 스트리밍으로 받아 시간 제한을 토큰 사이 무응답 30초로 둔다. 전체 응답을 30초 안에 받게 하면
      // 생각(thinking)을 길게 하는 작은 모델의 문항이 끝나기 전에 OLLAMA_TIMEOUT이 된다(2026-12-12 실측)
      generate: (request) =>
        ollama.generateStream({ ...request, onChunk: () => {} }),
      loadModel: ollama.loadModel,
      store: repo,
      onProgress: broadcastProgress,
      localModelLock,
      custom: {
        loadKey: async () => (await gemini?.loadKey()) ?? null,
        getProblemSummary: createChatSessionRepository(db).getProblemSummary,
        generateJson: createGeminiClient().generateJson,
      },
    });
    handlers = createTestHandlers({ runner, queries: repo });
    testRunner = runner;
  }

  ipcMain.handle(IPC.test.run, (_event, raw: unknown) => handlers.run(raw));
  ipcMain.handle(IPC.test.runCancel, (_event, raw: unknown) =>
    handlers.cancel(raw),
  );
  ipcMain.handle(IPC.test.getResult, (_event, raw: unknown) =>
    handlers.getResult(raw),
  );
  ipcMain.handle(IPC.test.listRuns, () => handlers.listRuns());
  // 챗봇 비교(F5-3)도 같은 실행기를 써서 테스트가 한 번에 하나만 돈다
  return testRunner;
}
