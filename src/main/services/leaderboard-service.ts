// F2-3 두 스냅샷 비교. DB와 IPC가 아직 없어 저장소는 인자로 주입받는다.
// 응답 타입은 IPC 연결 시 src/shared/ipc.ts로 옮긴다.

// 엔티티 ID 타입(integer vs string)은 기능명세 미결 사항이라 둘 다 받는다.
export type EntityId = number | string;

export type Snapshot = {
  id: EntityId;
  source: string;
  fetchedAt: string;
  modelCount: number;
};

export type LeaderboardEntry = {
  modelId: EntityId | null;
  model: string;
  hfRepoId: string | null;
  score: number;
};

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

export type LeaderboardDiffResponse = {
  from: SnapshotRef;
  to: SnapshotRef;
  added: ScoreEntry[];
  removed: ScoreEntry[];
  changed: ScoreChange[];
};

export type LeaderboardDiffInput = {
  from?: EntityId;
  to?: EntityId;
};

export type LeaderboardRepository = {
  listSnapshots: () => Promise<Snapshot[]>;
  getEntries: (snapshotId: EntityId) => Promise<LeaderboardEntry[]>;
};

export class SnapshotNotFoundError extends Error {
  readonly code = 'SNAPSHOT_NOT_FOUND';

  constructor(message: string) {
    super(message);
    this.name = 'SnapshotNotFoundError';
  }
}

// 점수 출처가 미정이라 단위를 모른다. 부동소수점 뺄셈 오차(0.1 + 0.2 등)가
// '변동'으로 잡히지 않게 소수 6자리에서 반올림해 비교한다.
const SCORE_DECIMALS = 1e6;

function roundScore(value: number): number {
  const rounded = Math.round(value * SCORE_DECIMALS) / SCORE_DECIMALS;
  // -0이 화면에 '-0'으로 보이지 않게 한다.
  return rounded === 0 ? 0 : rounded;
}

// 비교 키는 hfRepoId, 없으면 모델명이다(명세 F2-3).
// Hugging Face 저장소 이름은 대소문자를 구분하지 않으므로 소문자로 맞춘다.
export function entryKey(entry: Pick<LeaderboardEntry, 'model' | 'hfRepoId'>) {
  const repo = entry.hfRepoId?.trim();
  if (repo) return `hf:${repo.toLowerCase()}`;
  return `name:${entry.model.trim()}`;
}

function assertFiniteScore(entry: LeaderboardEntry) {
  if (!Number.isFinite(entry.score)) {
    throw new RangeError(`점수가 유한한 수가 아님: ${entry.model}`);
  }
}

// 한 스냅샷에 같은 키가 여러 번 있으면(정밀도별 중복 등록 등) 최고 점수만 남긴다.
function indexByKey(entries: LeaderboardEntry[]) {
  const map = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    assertFiniteScore(entry);
    const key = entryKey(entry);
    const existing = map.get(key);
    if (!existing || entry.score > existing.score) map.set(key, entry);
  }
  return map;
}

function toScoreEntry(entry: LeaderboardEntry): ScoreEntry {
  return { modelId: entry.modelId, model: entry.model, score: entry.score };
}

function byScoreDesc(a: ScoreEntry, b: ScoreEntry) {
  return b.score - a.score || a.model.localeCompare(b.model);
}

function byDeltaMagnitudeDesc(a: ScoreChange, b: ScoreChange) {
  return (
    Math.abs(b.delta) - Math.abs(a.delta) || a.model.localeCompare(b.model)
  );
}

export function diffEntries(
  fromEntries: LeaderboardEntry[],
  toEntries: LeaderboardEntry[],
): Pick<LeaderboardDiffResponse, 'added' | 'removed' | 'changed'> {
  const before = indexByKey(fromEntries);
  const after = indexByKey(toEntries);

  const added: ScoreEntry[] = [];
  const removed: ScoreEntry[] = [];
  const changed: ScoreChange[] = [];

  for (const [key, next] of after) {
    const prev = before.get(key);
    if (!prev) {
      added.push(toScoreEntry(next));
      continue;
    }
    const delta = roundScore(next.score - prev.score);
    if (delta === 0) continue;
    changed.push({
      // 번들 DB 매칭은 최신 스냅샷 기준이 정확하므로 to 쪽을 우선한다.
      modelId: next.modelId ?? prev.modelId,
      model: next.model,
      before: prev.score,
      after: next.score,
      delta,
    });
  }
  for (const [key, prev] of before) {
    if (!after.has(key)) removed.push(toScoreEntry(prev));
  }

  added.sort(byScoreDesc);
  removed.sort(byScoreDesc);
  changed.sort(byDeltaMagnitudeDesc);
  return { added, removed, changed };
}

function newestFirst(a: Snapshot, b: Snapshot) {
  if (a.fetchedAt !== b.fetchedAt) return a.fetchedAt < b.fetchedAt ? 1 : -1;
  return String(b.id).localeCompare(String(a.id), undefined, {
    numeric: true,
  });
}

// from·to를 생략하면 최신 두 개, to만 주면 그 직전 스냅샷과,
// from만 주면 최신 스냅샷과 비교한다.
export function resolveSnapshotPair(
  snapshots: Snapshot[],
  input: LeaderboardDiffInput,
): { from: Snapshot; to: Snapshot } {
  const sorted = [...snapshots].sort(newestFirst);
  const find = (id: EntityId) => {
    const found = sorted.find((s) => s.id === id);
    if (!found) throw new SnapshotNotFoundError(`snapshotId=${id}`);
    return found;
  };

  const to = input.to === undefined ? sorted[0] : find(input.to);
  if (!to) throw new SnapshotNotFoundError('스냅샷이 없습니다');

  if (input.from !== undefined) return { from: find(input.from), to };

  const older = sorted[sorted.indexOf(to) + 1];
  if (!older) {
    throw new SnapshotNotFoundError('비교할 이전 스냅샷이 없습니다');
  }
  return { from: older, to };
}

export async function diffSnapshots(
  repo: LeaderboardRepository,
  input: LeaderboardDiffInput = {},
): Promise<LeaderboardDiffResponse> {
  const { from, to } = resolveSnapshotPair(await repo.listSnapshots(), input);
  const [fromEntries, toEntries] = await Promise.all([
    repo.getEntries(from.id),
    repo.getEntries(to.id),
  ]);
  return {
    from: { id: from.id, fetchedAt: from.fetchedAt },
    to: { id: to.id, fetchedAt: to.fetchedAt },
    ...diffEntries(fromEntries, toEntries),
  };
}
