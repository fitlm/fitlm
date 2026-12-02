import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, ipcMain } from 'electron';
import { createGeminiClient } from '../adapters/gemini';
import { createOllamaClient } from '../adapters/ollama';
import { createDecisionRepository } from '../db/decision-repository';
import { createHardwareProfileReader } from '../db/hardware-profile-repository';
import { createLeaderboardRepository } from '../db/leaderboard-repository';
import { createRecommendationRepository } from '../db/recommendation-repository';
import {
  createSettingsRepository,
  SETTING_KEYS,
} from '../db/settings-repository';
import { createTestRunRepository } from '../db/test-run-repository';
import { loadModels } from '../seed/models';
import type { GeminiKeyService } from '../services/gemini-key';
import { latestScoresByModel } from '../services/leaderboard-service';
import { findLatestModelSummaries } from '../services/model-test-results';
import { createRecommendation } from '../services/recommend-create';
import { decideModel } from '../services/recommend-decide';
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
// gemini는 F1-9 키 서비스다. 키가 없거나 DB가 없으면 F1-8은 규칙으로 대체한다.
export function registerRecommendIpc(
  db: DatabaseSync | null,
  gemini: GeminiKeyService | null,
) {
  let handlers = createRecommendHandlers(null);

  if (db) {
    const recommendations = createRecommendationRepository(db);
    const settings = createSettingsRepository(db);
    const testRuns = createTestRunRepository(db);
    const ollama = createOllamaClient();
    const geminiClient = createGeminiClient();
    const decisions = createDecisionRepository(db);
    const leaderboard = createLeaderboardRepository(db);
    const hardwareProfile = createHardwareProfileReader(db);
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
      create: (request) =>
        createRecommendation(
          {
            models: loadModels(),
            getLeaderboardScores: () => latestScoresByModel(leaderboard),
            loadKey: () => gemini?.loadKey() ?? null,
            generateJson: geminiClient.generateJson,
            saveRecommendation: recommendations.saveRecommendation,
          },
          request,
        ),
      getStoredHardware: hardwareProfile.getStoredHardware,
      explainer,
      getRecommendation: recommendations.getRecommendation,
      onChunk: broadcastChunk,
      decide: (input) =>
        decideModel(
          {
            getRecommendation: recommendations.getRecommendation,
            getRun: testRuns.getRun,
            getResults: testRuns.getResults,
            loadKey: () => gemini?.loadKey() ?? null,
            generateJson: geminiClient.generateJson,
            saveDecision: decisions.saveDecision,
          },
          input,
        ),
    });
  }

  ipcMain.handle(IPC.recommend.create, (_event, raw: unknown) =>
    handlers.create(raw),
  );
  ipcMain.handle(IPC.recommend.explain, (_event, raw: unknown) =>
    handlers.explain(raw),
  );
  ipcMain.handle(IPC.recommend.explainCancel, (_event, raw: unknown) =>
    handlers.cancel(raw),
  );
  ipcMain.handle(IPC.recommend.decide, (_event, raw: unknown) =>
    handlers.decide(raw),
  );
}
