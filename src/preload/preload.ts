import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type FitlmApi } from '../shared/ipc';

const api: FitlmApi = {
  ollama: {
    status: () => ipcRenderer.invoke(IPC.ollama.status),
    openDownload: () => ipcRenderer.invoke(IPC.ollama.openDownload),
  },
};

contextBridge.exposeInMainWorld('fitlm', api);
