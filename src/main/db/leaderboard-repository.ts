import type { DatabaseSync } from 'node:sqlite';
import type {
  EntityId,
  LeaderboardEntry,
  LeaderboardRepository,
  Snapshot,
} from '../services/leaderboard-service';
import { readNullableString, readNumber, readString, type Row } from './rows';

function toSnapshot(row: Row): Snapshot {
  return {
    id: readNumber(row, 'id'),
    source: readString(row, 'source'),
    fetchedAt: readString(row, 'fetched_at'),
    modelCount: readNumber(row, 'model_count'),
  };
}

function toEntry(row: Row): LeaderboardEntry {
  return {
    modelId: readNullableString(row, 'model_id'),
    model: readString(row, 'model_name'),
    hfRepoId: readNullableString(row, 'hf_repo_id'),
    score: readNumber(row, 'score'),
  };
}

export function createLeaderboardRepository(
  db: DatabaseSync,
): LeaderboardRepository {
  const listSnapshots = db.prepare(
    `SELECT id, source, fetched_at, model_count
       FROM leaderboard_snapshots
      ORDER BY fetched_at DESC, id DESC`,
  );
  const getEntries = db.prepare(
    `SELECT model_id, model_name, hf_repo_id, score
       FROM leaderboard_entries
      WHERE snapshot_id = ?
      ORDER BY id`,
  );

  return {
    listSnapshots: async () => listSnapshots.all().map(toSnapshot),
    getEntries: async (snapshotId: EntityId) => {
      // 스냅샷 id는 정수다(docs/db-schema.md 3장). 문자열 id는 존재할 수 없다.
      if (typeof snapshotId !== 'number') return [];
      return getEntries.all(snapshotId).map(toEntry);
    },
  };
}
