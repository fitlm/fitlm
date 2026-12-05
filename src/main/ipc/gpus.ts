import { ipcMain } from 'electron';
import { loadGpus } from '../seed/gpus';
import { IPC } from '../../shared/ipc';
import { createGpusHandlers } from './gpus-handlers';

export function registerGpusIpc() {
  const handlers = createGpusHandlers(loadGpus);
  ipcMain.handle(IPC.gpus.list, (_event, raw: unknown) => handlers.list(raw));
}
