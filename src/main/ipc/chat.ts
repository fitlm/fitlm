import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, ipcMain } from 'electron';
import { createGeminiClient, GEMINI_DEFAULT_MODEL } from '../adapters/gemini';
import { createOllamaClient } from '../adapters/ollama';
import { checkDiskSpaceForPull } from '../adapters/disk';
import { createChatSessionRepository } from '../db/chat-session-repository';
import { createDecisionRepository } from '../db/decision-repository';
import { createHardwareProfileRepository } from '../db/hardware-profile-repository';
import { createRecommendationRepository } from '../db/recommendation-repository';
import { ChatCompareService } from '../services/chat-compare';
import type { TestRunner } from '../services/model-test-runner';
import { normalizeOllamaTag } from '../services/model-test-runner';
import type { PullManager } from '../services/pull-manager';
import { createChatCompareHandlers } from './chat-compare-handlers';
import { createRecommendationCreator } from './recommend';
import { loadGpus } from '../seed/gpus';
import { loadModels } from '../seed/models';
import { collectChoices } from '../services/chat-consult';
import { ChatService } from '../services/chat-service';
import type { GeminiKeyService } from '../services/gemini-key';
import { lookupHfFileSize } from '../services/hf-candidates';
import { createStoredHardwareReader } from '../services/hardware-resolve';
import type { LocalModelLock } from '../services/local-model-lock';
import {
  IPC,
  type ChatCompareProgress,
  type ChatSendChunk,
  type InstalledPullProgress,
} from '../../shared/ipc';
import { createChatHandlers } from './chat-handlers';
import { createHfLookupDeps } from './hf-lookup';

// 상담(F5-2)은 대화 기록을 함께 보내 응답이 길 수 있어 다른 Gemini 호출(30초)보다 길게 기다린다.
const CONSULT_TIMEOUT_MS = 60_000;

// 생성 도중 창을 닫았다 다시 열어도 새 창이 받도록 열린 창 전체에 보낸다.
function broadcast(channel: string, payload: unknown) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  }
}

const broadcastChunk = (chunk: ChatSendChunk) =>
  broadcast(IPC.chat.sendChunk, chunk);
const broadcastCompare = (progress: ChatCompareProgress) =>
  broadcast(IPC.chat.compareProgress, progress);
const broadcastPull = (progress: InstalledPullProgress) =>
  broadcast(IPC.installed.pullProgress, progress);

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
// gemini는 F1-9 키 서비스다. 키가 없으면 상담 세션을 만들 수 없다(GEMINI_NOT_CONFIGURED).
// localModelLock은 테스트(F1-6)와 같이 쓰는 로컬 모델 잠금, runner는 test:run과 같은 실행기다.
// modelNumCtx는 모델 실행 설정(F4-6)의 문맥 길이다. 저장한 값이 없으면 null.
export function registerChatIpc(
  db: DatabaseSync | null,
  gemini: GeminiKeyService | null,
  localModelLock: LocalModelLock,
  runner: TestRunner | null,
  pullManager: PullManager,
  modelNumCtx: (ollamaTag: string) => number | null,
) {
  let service: ChatService | null = null;
  let compare: ChatCompareService | null = null;
  if (db) {
    const ollama = createOllamaClient();
    const models = loadModels();
    const choices = collectChoices(models);
    const recommendations = createRecommendationRepository(db);
    const decisions = createDecisionRepository(db);
    const languagesById = new Map(models.map((m) => [m.id, m.languages]));
    const getRecommendation = (id: number) =>
      recommendations.getRecommendationResponse(
        id,
        (modelId) => languagesById.get(modelId) ?? [],
      );
    const fileSizeByTag = new Map(
      models.flatMap((m) =>
        m.variants.flatMap((v) =>
          v.ollamaTag
            ? [[normalizeOllamaTag(v.ollamaTag), v.fileSizeBytes] as const]
            : [],
        ),
      ),
    );
    const listInstalledModels = async () =>
      (await ollama.listModels()).map((m) => m.name);
    const hfLookup = createHfLookupDeps();
    const repo = createChatSessionRepository(db);
    service = new ChatService({
      repo,
      loadKey: async () => (await gemini?.loadKey()) ?? null,
      generateJson: createGeminiClient({ timeoutMs: CONSULT_TIMEOUT_MS })
        .generateJson,
      consultModel: GEMINI_DEFAULT_MODEL,
      getChoices: () => choices,
      listInstalledModels,
      chatStream: ollama.chatStream,
      localModelLock,
      onChunk: broadcastChunk,
      getRecommendation,
      getDecision: decisions.getDecision,
      modelNumCtx,
    });
    if (runner) {
      compare = new ChatCompareService({
        repo,
        createRecommendation: createRecommendationCreator(db, gemini),
        getStoredHardware: createStoredHardwareReader({
          getStored: createHardwareProfileRepository(db).get,
          loadCatalog: loadGpus,
        }),
        getRecommendation,
        listInstalledModels,
        // models.json에 없으면 후보 넓히기(F1-3)의 hf.co 태그인지 본다
        getFileSizeBytes: async (tag) =>
          fileSizeByTag.get(normalizeOllamaTag(tag)) ??
          (await lookupHfFileSize(hfLookup, tag)),
        checkDiskSpace: (bytes) => checkDiskSpaceForPull(bytes),
        // installed:pull(F4-4)과 같은 PullManager라서 받기가 앱 전체에서 순서대로 돈다
        pull: pullManager,
        runner,
        onPullProgress: broadcastPull,
        onProgress: broadcastCompare,
      });
    }
  }

  const handlers = createChatHandlers(service);
  const compareHandlers = createChatCompareHandlers(compare);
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
  ipcMain.handle(IPC.chat.recommend, (_event, raw: unknown) =>
    compareHandlers.recommend(raw),
  );
  ipcMain.handle(IPC.chat.startCompare, (_event, raw: unknown) =>
    compareHandlers.startCompare(raw),
  );
  ipcMain.handle(IPC.chat.startCompareCancel, (_event, raw: unknown) =>
    compareHandlers.cancelCompare(raw),
  );
}
