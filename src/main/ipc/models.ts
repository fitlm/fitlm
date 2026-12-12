import path from 'node:path';
import { app, ipcMain } from 'electron';
import { fetchHfModelCardInfo } from '../adapters/hf-hub';
import { createModelCardCache } from '../adapters/model-card-cache';
import { createOllamaClient } from '../adapters/ollama';
import { loadModels } from '../seed/models';
import { IPC } from '../../shared/ipc';
import { createModelsHandlers } from './models-handlers';

export function registerModelsIpc() {
  const ollama = createOllamaClient();
  const handlers = createModelsHandlers(loadModels, {
    cache: createModelCardCache(
      path.join(app.getPath('userData'), 'cache', 'model-cards'),
    ),
    fetchHfCard: (repoId) => fetchHfModelCardInfo(repoId),
    listOllamaModels: ollama.listModels,
    showOllamaModel: ollama.showModel,
  });
  ipcMain.handle(IPC.models.list, (_event, raw: unknown) => handlers.list(raw));
  ipcMain.handle(IPC.models.get, (_event, raw: unknown) => handlers.get(raw));
  ipcMain.handle(IPC.models.getCard, (_event, raw: unknown) =>
    handlers.getCard(raw),
  );
}
