import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type ExplanationChunk,
  type FitlmApi,
  type ResourceSample,
  type TestRunProgress,
} from '../shared/ipc';

const api: FitlmApi = {
  settings: {
    get: (input) => ipcRenderer.invoke(IPC.settings.get, input),
    set: (input) => ipcRenderer.invoke(IPC.settings.set, input),
  },
  gemini: {
    status: () => ipcRenderer.invoke(IPC.gemini.status),
    setKey: (input) => ipcRenderer.invoke(IPC.gemini.setKey, input),
    clearKey: () => ipcRenderer.invoke(IPC.gemini.clearKey),
  },
  models: {
    list: (input) => ipcRenderer.invoke(IPC.models.list, input),
    get: (input) => ipcRenderer.invoke(IPC.models.get, input),
  },
  ollama: {
    status: () => ipcRenderer.invoke(IPC.ollama.status),
    openDownload: () => ipcRenderer.invoke(IPC.ollama.openDownload),
  },
  gpus: {
    list: (input) => ipcRenderer.invoke(IPC.gpus.list, input),
  },
  dashboard: {
    start: (input) => ipcRenderer.invoke(IPC.dashboard.start, input),
    stop: () => ipcRenderer.invoke(IPC.dashboard.stop),
    onMetrics: (callback) => {
      const listener = (_event: IpcRendererEvent, sample: ResourceSample) =>
        callback(sample);
      ipcRenderer.on(IPC.dashboard.metrics, listener);
      return () => {
        ipcRenderer.removeListener(IPC.dashboard.metrics, listener);
      };
    },
  },
  leaderboard: {
    fetch: () => ipcRenderer.invoke(IPC.leaderboard.fetch),
    listSnapshots: () => ipcRenderer.invoke(IPC.leaderboard.listSnapshots),
    diff: (input) => ipcRenderer.invoke(IPC.leaderboard.diff, input),
  },
  recommend: {
    create: (input) => ipcRenderer.invoke(IPC.recommend.create, input),
    explain: (input) => ipcRenderer.invoke(IPC.recommend.explain, input),
    cancelExplain: (input) =>
      ipcRenderer.invoke(IPC.recommend.explainCancel, input),
    decide: (input) => ipcRenderer.invoke(IPC.recommend.decide, input),
    onExplainChunk: (callback) => {
      const listener = (_event: IpcRendererEvent, chunk: ExplanationChunk) =>
        callback(chunk);
      ipcRenderer.on(IPC.recommend.explainChunk, listener);
      return () => {
        ipcRenderer.removeListener(IPC.recommend.explainChunk, listener);
      };
    },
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
