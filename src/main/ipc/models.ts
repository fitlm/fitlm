import { ipcMain } from 'electron';
import { loadModels } from '../seed/models';
import { IPC } from '../../shared/ipc';
import { createModelsHandlers } from './models-handlers';

export function registerModelsIpc() {
  const handlers = createModelsHandlers(loadModels);
  ipcMain.handle(IPC.models.list, (_event, raw: unknown) => handlers.list(raw));
  ipcMain.handle(IPC.models.get, (_event, raw: unknown) => handlers.get(raw));
}
