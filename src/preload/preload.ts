import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type ChatCompareProgress,
  type ChatSendChunk,
  type CompareSendChunk,
  type ExplanationChunk,
  type FitlmApi,
  type InstalledPullProgress,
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
    getCard: (input) => ipcRenderer.invoke(IPC.models.getCard, input),
  },
  ollama: {
    status: () => ipcRenderer.invoke(IPC.ollama.status),
    openDownload: () => ipcRenderer.invoke(IPC.ollama.openDownload),
    unload: (input) => ipcRenderer.invoke(IPC.ollama.unload, input),
    logs: (input) => ipcRenderer.invoke(IPC.ollama.logs, input),
  },
  gpus: {
    list: (input) => ipcRenderer.invoke(IPC.gpus.list, input),
  },
  dashboard: {
    start: (input) => ipcRenderer.invoke(IPC.dashboard.start, input),
    stop: () => ipcRenderer.invoke(IPC.dashboard.stop),
    usage: (input) => ipcRenderer.invoke(IPC.dashboard.usage, input),
    onMetrics: (callback) => {
      const listener = (_event: IpcRendererEvent, sample: ResourceSample) =>
        callback(sample);
      ipcRenderer.on(IPC.dashboard.metrics, listener);
      return () => {
        ipcRenderer.removeListener(IPC.dashboard.metrics, listener);
      };
    },
  },
  hardware: {
    detect: (input) => ipcRenderer.invoke(IPC.hardware.detect, input),
    saveOverride: (input) =>
      ipcRenderer.invoke(IPC.hardware.saveOverride, input),
    getConsent: () => ipcRenderer.invoke(IPC.hardware.getConsent),
    setConsent: (input) => ipcRenderer.invoke(IPC.hardware.setConsent, input),
  },
  compat: {
    estimate: (input) => ipcRenderer.invoke(IPC.compat.estimate, input),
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
  chat: {
    createSession: (input) => ipcRenderer.invoke(IPC.chat.createSession, input),
    listSessions: () => ipcRenderer.invoke(IPC.chat.listSessions),
    getSession: (input) => ipcRenderer.invoke(IPC.chat.getSession, input),
    deleteSession: (input) => ipcRenderer.invoke(IPC.chat.deleteSession, input),
    send: (input) => ipcRenderer.invoke(IPC.chat.send, input),
    cancelSend: (input) => ipcRenderer.invoke(IPC.chat.sendCancel, input),
    startSolve: (input) => ipcRenderer.invoke(IPC.chat.startSolve, input),
    recommend: (input) => ipcRenderer.invoke(IPC.chat.recommend, input),
    startCompare: (input) => ipcRenderer.invoke(IPC.chat.startCompare, input),
    cancelCompare: (input) =>
      ipcRenderer.invoke(IPC.chat.startCompareCancel, input),
    onCompareProgress: (callback) => {
      const listener = (
        _event: IpcRendererEvent,
        progress: ChatCompareProgress,
      ) => callback(progress);
      ipcRenderer.on(IPC.chat.compareProgress, listener);
      return () => {
        ipcRenderer.removeListener(IPC.chat.compareProgress, listener);
      };
    },
    onSendChunk: (callback) => {
      const listener = (_event: IpcRendererEvent, chunk: ChatSendChunk) =>
        callback(chunk);
      ipcRenderer.on(IPC.chat.sendChunk, listener);
      return () => {
        ipcRenderer.removeListener(IPC.chat.sendChunk, listener);
      };
    },
  },
  installed: {
    scan: () => ipcRenderer.invoke(IPC.installed.scan),
    list: () => ipcRenderer.invoke(IPC.installed.list),
    selectFile: () => ipcRenderer.invoke(IPC.installed.selectFile),
    create: (input) => ipcRenderer.invoke(IPC.installed.create, input),
    pull: (input) => ipcRenderer.invoke(IPC.installed.pull, input),
    cancel: (input) => ipcRenderer.invoke(IPC.installed.pullCancel, input),
    remove: (input) => ipcRenderer.invoke(IPC.installed.remove, input),
    unregister: (input) => ipcRenderer.invoke(IPC.installed.unregister, input),
    checkUpdate: (input) =>
      ipcRenderer.invoke(IPC.installed.checkUpdate, input),
    onPullProgress: (callback) => {
      const listener = (
        _event: IpcRendererEvent,
        progress: InstalledPullProgress,
      ) => callback(progress);
      ipcRenderer.on(IPC.installed.pullProgress, listener);
      return () => {
        ipcRenderer.removeListener(IPC.installed.pullProgress, listener);
      };
    },
  },
  modelSettings: {
    get: (input) => ipcRenderer.invoke(IPC.modelSettings.get, input),
    set: (input) => ipcRenderer.invoke(IPC.modelSettings.set, input),
  },
  compare: {
    send: (input) => ipcRenderer.invoke(IPC.compare.send, input),
    cancel: (input) => ipcRenderer.invoke(IPC.compare.sendCancel, input),
    onSendChunk: (callback) => {
      const listener = (_event: IpcRendererEvent, chunk: CompareSendChunk) =>
        callback(chunk);
      ipcRenderer.on(IPC.compare.sendChunk, listener);
      return () => {
        ipcRenderer.removeListener(IPC.compare.sendChunk, listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld('fitlm', api);
