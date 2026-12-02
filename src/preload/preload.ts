import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type FitlmApi, type TestRunProgress } from '../shared/ipc';

const api: FitlmApi = {
  models: {
    list: (input) => ipcRenderer.invoke(IPC.models.list, input),
    get: (input) => ipcRenderer.invoke(IPC.models.get, input),
  },
  ollama: {
    status: () => ipcRenderer.invoke(IPC.ollama.status),
    openDownload: () => ipcRenderer.invoke(IPC.ollama.openDownload),
  },
  leaderboard: {
    fetch: () => ipcRenderer.invoke(IPC.leaderboard.fetch),
    listSnapshots: () => ipcRenderer.invoke(IPC.leaderboard.listSnapshots),
    diff: (input) => ipcRenderer.invoke(IPC.leaderboard.diff, input),
  },
  test: {
    run: (input) => ipcRenderer.invoke(IPC.test.run, input),
    cancel: (input) => ipcRenderer.invoke(IPC.test.runCancel, input),
    getResult: (input) => ipcRenderer.invoke(IPC.test.getResult, input),
    listRuns: () => ipcRenderer.invoke(IPC.test.listRuns),
    onRunProgress: (callback) => {
      // 렌더러에 IpcRendererEvent(sender 포함)를 넘기지 않도록 값만 전달한다.
      const listener = (_event: IpcRendererEvent, progress: TestRunProgress) =>
        callback(progress);
      ipcRenderer.on(IPC.test.runProgress, listener);
      return () => {
        ipcRenderer.removeListener(IPC.test.runProgress, listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld('fitlm', api);
