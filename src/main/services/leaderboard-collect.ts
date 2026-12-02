// F2-1 스냅샷 수집. 출처·기준 데이터·저장소는 주입받아 네트워크·DB 없이 테스트한다.
import { createHash } from 'node:crypto';
import type {
  LeaderboardRawEntry,
  LeaderboardSource,
} from '../adapters/leaderboard-source';
import type { Snapshot } from '../../shared/ipc';
import { entryKey, type LeaderboardEntry } from './leaderboard-service';

export type ModelCatalogEntry = {
  id: string;
  hfRepoId: string | null;
  arenaNames: string[];
};

export type SnapshotWriter = {
  // 같은 출처의 가장 최근 스냅샷 해시. 없으면 null.
  latestContentHash: (source: string) => string | null;
  saveSnapshot: (input: {
    source: string;
    fetchedAt: string;
    contentHash: string;
    entries: LeaderboardEntry[];
  }) => Snapshot;
};

export type CollectResult = Snapshot | { created: false };

export class LeaderboardEmptyError extends Error {
  constructor(source: string) {
    super(`리더보드 항목이 비어 있음: ${source}`);
    this.name = 'LeaderboardEmptyError';
  }
}

export function normalizeModelName(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// hfRepoId가 있으면 저장소로, 없으면 기준 데이터의 arenaNames(리더보드 표시 이름)로 찾는다.
export function createModelMatcher(catalog: ModelCatalogEntry[]) {
  const byRepo = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const model of catalog) {
    if (model.hfRepoId) {
      byRepo.set(model.hfRepoId.trim().toLowerCase(), model.id);
    }
    for (const name of model.arenaNames) {
      byName.set(normalizeModelName(name), model.id);
    }
  }
  return (entry: LeaderboardRawEntry): string | null => {
    const repo = entry.hfRepoId?.trim().toLowerCase();
    if (repo && byRepo.has(repo)) return byRepo.get(repo) ?? null;
    return byName.get(normalizeModelName(entry.model)) ?? null;
  };
}

// 받은 순서가 달라도 내용이 같으면 같은 해시가 나오도록 비교 키 순으로 정렬해 만든다.
export function contentHash(entries: LeaderboardRawEntry[]): string {
  const canonical = entries
    .map((e) => [entryKey(e), e.model, e.score] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function normalizeEntries(raw: LeaderboardRawEntry[]): LeaderboardRawEntry[] {
  return raw.flatMap((e) => {
    const model = e.model.trim();
    if (!model || !Number.isFinite(e.score)) return [];
    const hfRepoId = e.hfRepoId?.trim() || null;
    return [{ model, hfRepoId, score: e.score }];
  });
}

export async function collectSnapshot(deps: {
  source: LeaderboardSource;
  catalog: ModelCatalogEntry[];
  writer: SnapshotWriter;
  now?: () => Date;
  signal?: AbortSignal;
}): Promise<CollectResult> {
  const entries = normalizeEntries(await deps.source.fetchEntries(deps.signal));
  // 출처 장애로 빈 목록이 오면 "모든 모델이 사라짐"으로 기록되므로 저장하지 않는다.
  if (entries.length === 0) throw new LeaderboardEmptyError(deps.source.id);

  const hash = contentHash(entries);
  if (deps.writer.latestContentHash(deps.source.id) === hash) {
    return { created: false };
  }

  const match = createModelMatcher(deps.catalog);
  return deps.writer.saveSnapshot({
    source: deps.source.id,
    fetchedAt: (deps.now ?? (() => new Date()))().toISOString(),
    contentHash: hash,
    entries: entries.map((e) => ({ ...e, modelId: match(e) })),
  });
}
