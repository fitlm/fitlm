export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

export const IPC = {
  ollama: {
    status: 'ollama:status',
    openDownload: 'ollama:openDownload',
  },
} as const;

// F1-5: running이 false일 때 installed로 '꺼짐'과 '미설치'를 구분한다.
export type OllamaStatus = {
  installed: boolean;
  running: boolean;
  version?: string;
};

export type FitlmApi = {
  ollama: {
    status: () => Promise<IpcResult<OllamaStatus>>;
    openDownload: () => Promise<IpcResult<null>>;
  };
};
