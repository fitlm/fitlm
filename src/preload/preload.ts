import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type FitlmApi } from '../shared/ipc';

const api: FitlmApi = {
  ollama: {
    status: () => ipcRenderer.invoke(IPC.ollama.status),
    openDownload: () => ipcRenderer.invoke(IPC.ollama.openDownload),
  },
  leaderboard: {
    listSnapshots: () => ipcRenderer.invoke(IPC.leaderboard.listSnapshots),
    diff: (input) => ipcRenderer.invoke(IPC.leaderboard.diff, input),
  },
};

contextBridge.exposeInMainWorld('fitlm', api);
