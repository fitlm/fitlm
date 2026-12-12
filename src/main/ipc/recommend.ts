import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { app, BrowserWindow, ipcMain } from 'electron';
import { createGeminiClient } from '../adapters/gemini';
import { createHfCandidateCache } from '../adapters/hf-candidate-cache';
import { createHfSearchClient } from '../adapters/hf-search';
import { createOllamaClient } from '../adapters/ollama';
import { createDecisionRepository } from '../db/decision-repository';
import { createHardwareProfileRepository } from '../db/hardware-profile-repository';
import { createLeaderboardRepository } from '../db/leaderboard-repository';
import { createRecommendationRepository } from '../db/recommendation-repository';
import {
  createSettingsRepository,
  SETTING_KEYS,
} from '../db/settings-repository';
import { createTestRunRepository } from '../db/test-run-repository';
import { loadGpus } from '../seed/gpus';
import { loadModels } from '../seed/models';
import type { GeminiKeyService } from '../services/gemini-key';
import { createStoredHardwareReader } from '../services/hardware-resolve';
import { expandWithHf } from '../services/hf-candidates';
import { latestScoresByModel } from '../services/leaderboard-service';
import { findLatestModelSummaries } from '../services/model-test-results';
import {
  createRecommendation,
  type RecommendRequest,
} from '../services/recommend-create';
import { recordDecision } from '../services/chat-compare';
import { ChatSessionNotFoundError } from '../services/chat-service';
import { createChatSessionRepository } from '../db/chat-session-repository';
import { decideModel } from '../services/recommend-decide';
import {
  pickExplainModel,
  RecommendationExplainer,
} from '../services/recommend-explain';
import {
  IPC,
  type ExplanationChunk,
  type RecommendationResponse,
} from '../../shared/ipc';
import { createRecommendHandlers } from './recommend-handlers';

function broadcastChunk(chunk: ExplanationChunk) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.recommend.explainChunk, chunk);
    }
  }
}

// F1-3 추천 만들기. recommend:create와 챗봇 chat:recommend(F5-3)가 같이 쓴다.
export function createRecommendationCreator(
  db: DatabaseSync,
  gemini: GeminiKeyService | null,
): (request: RecommendRequest) => Promise<RecommendationResponse> {
  const recommendations = createRecommendationRepository(db);
  const leaderboard = createLeaderboardRepository(db);
  const geminiClient = createGeminiClient();
  // 추천을 기다리게 하지 않도록 Ollama가 꺼져 있으면 빨리 포기한다(대시보드와 같은 1.5초).
  const ollama = createOllamaClient({ timeoutMs: 1_500 });
  const hfSearch = createHfSearchClient();
  const hfCache = createHfCandidateCache(
    path.join(app.getPath('userData'), 'cache', 'hf-candidates'),
  );
  return (request) =>
    createRecommendation(
      {
        models: loadModels(),
        expandCandidates: (expand) =>
          expandWithHf(
            { client: hfSearch, cache: hfCache, catalog: loadModels() },
            expand,
          ),
        getLeaderboardScores: () => latestScoresByModel(leaderboard),
        loadKey: async () => (await gemini?.loadKey()) ?? null,
        generateJson: geminiClient.generateJson,
        saveRecommendation: recommendations.saveRecommendation,
        listInstalledTags: async () =>
          (await ollama.listModels()).map((m) => m.name),
      },
      request,
    );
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
    const getStoredHardware = createStoredHardwareReader({
      getStored: createHardwareProfileRepository(db).get,
      loadCatalog: loadGpus,
    });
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
    const chatSessions = createChatSessionRepository(db);
    handlers = createRecommendHandlers({
      create: createRecommendationCreator(db, gemini),
      getStoredHardware,
      explainer,
      getRecommendation: recommendations.getRecommendation,
      onChunk: broadcastChunk,
      decide: async ({ sessionId, ...input }) => {
        if (sessionId !== undefined && !chatSessions.getSession(sessionId)) {
          throw new ChatSessionNotFoundError(sessionId);
        }
        const saved: { id: number | null } = { id: null };
        const response = await decideModel(
          {
            getRecommendation: recommendations.getRecommendation,
            getRun: testRuns.getRun,
            getResults: testRuns.getResults,
            loadKey: async () => (await gemini?.loadKey()) ?? null,
            generateJson: geminiClient.generateJson,
            saveDecision: (decision) => {
              saved.id = decisions.saveDecision(decision);
            },
          },
          input,
        );
        // 챗봇 비교 단계(F5-3)에서 불렀으면 결정을 세션에 남긴다
        if (sessionId !== undefined && saved.id !== null) {
          recordDecision(
            chatSessions,
            sessionId,
            saved.id,
            new Date().toISOString(),
          );
        }
        return response;
      },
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
