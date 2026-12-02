export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

export const IPC = {
  ollama: {
    status: 'ollama:status',
    openDownload: 'ollama:openDownload',
  },
  leaderboard: {
    listSnapshots: 'leaderboard:listSnapshots',
    diff: 'leaderboard:diff',
  },
} as const;

// 엔티티 ID 타입(integer vs string)은 기능명세 미결 사항이라 둘 다 받는다.
// docs/db-schema.md 3장 ID 규칙이 합의되면 좁힌다.
export type EntityId = number | string;

// F2-1·F2-2
export type Snapshot = {
  id: EntityId;
  source: string;
  fetchedAt: string;
  modelCount: number;
};

// F2-3
export type ScoreEntry = {
  modelId: EntityId | null;
  model: string;
  score: number;
};

export type ScoreChange = {
  modelId: EntityId | null;
  model: string;
  before: number;
  after: number;
  delta: number;
};

export type SnapshotRef = Pick<Snapshot, 'id' | 'fetchedAt'>;

export type LeaderboardDiffInput = {
  from?: EntityId;
  to?: EntityId;
};

export type LeaderboardDiffResponse = {
  from: SnapshotRef;
  to: SnapshotRef;
  added: ScoreEntry[];
  removed: ScoreEntry[];
  changed: ScoreChange[];
};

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
  leaderboard: {
    listSnapshots: () => Promise<IpcResult<{ items: Snapshot[] }>>;
    // 인자를 생략하면 최신 두 스냅샷을 비교한다.
    diff: (
      input?: LeaderboardDiffInput,
    ) => Promise<IpcResult<LeaderboardDiffResponse>>;
  };
};
