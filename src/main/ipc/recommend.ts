import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, ipcMain } from 'electron';
import { createOllamaClient } from '../adapters/ollama';
import { createRecommendationRepository } from '../db/recommendation-repository';
import {
  createSettingsRepository,
  SETTING_KEYS,
} from '../db/settings-repository';
import { createTestRunRepository } from '../db/test-run-repository';
import { findLatestModelSummaries } from '../services/model-test-results';
import {
  pickExplainModel,
  RecommendationExplainer,
} from '../services/recommend-explain';
import { IPC, type ExplanationChunk } from '../../shared/ipc';
import { createRecommendHandlers } from './recommend-handlers';

function broadcastChunk(chunk: ExplanationChunk) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.recommend.explainChunk, chunk);
    }
  }
}

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function registerRecommendIpc(db: DatabaseSync | null) {
  let handlers = createRecommendHandlers(null);

  if (db) {
    const recommendations = createRecommendationRepository(db);
    const settings = createSettingsRepository(db);
    const testRuns = createTestRunRepository(db);
    const ollama = createOllamaClient();
    const explainer = new RecommendationExplainer({
      getRecommendation: recommendations.getRecommendation,
      findTestEvidence: (tags) => findLatestModelSummaries(testRuns, tags),
      resolveModel: async () =>
        pickExplainModel(
          settings.get(SETTING_KEYS.explainModel),
          await ollama.listModels(),
        ),
      generateStream: ollama.generateStream,
    });
    handlers = createRecommendHandlers({
      explainer,
      getRecommendation: recommendations.getRecommendation,
      onChunk: broadcastChunk,
    });
  }

  ipcMain.handle(IPC.recommend.explain, (_event, raw: unknown) =>
    handlers.explain(raw),
  );
  ipcMain.handle(IPC.recommend.explainCancel, (_event, raw: unknown) =>
    handlers.cancel(raw),
  );
}
