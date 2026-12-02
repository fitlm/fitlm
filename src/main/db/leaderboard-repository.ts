import type { DatabaseSync } from 'node:sqlite';
import type { SnapshotWriter } from '../services/leaderboard-collect';
import type {
  EntityId,
  LeaderboardEntry,
  LeaderboardRepository,
  Snapshot,
} from '../services/leaderboard-service';
import { withTransaction } from './connection';
import { readNullableString, readNumber, readString, type Row } from './rows';

export type LeaderboardStore = LeaderboardRepository & SnapshotWriter;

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
): LeaderboardStore {
  const latestHash = db.prepare(
    `SELECT content_hash FROM leaderboard_snapshots
      WHERE source = ? ORDER BY fetched_at DESC, id DESC LIMIT 1`,
  );
  const insertSnapshot = db.prepare(
    `INSERT INTO leaderboard_snapshots (source, fetched_at, content_hash, model_count)
     VALUES (?, ?, ?, ?)`,
  );
  const insertEntry = db.prepare(
    `INSERT INTO leaderboard_entries (snapshot_id, model_id, model_name, hf_repo_id, score)
     VALUES (?, ?, ?, ?, ?)`,
  );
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

    latestContentHash(source) {
      const row = latestHash.get(source);
      return row ? readString(row, 'content_hash') : null;
    },

    // 항목이 수백 개라 트랜잭션 하나로 묶어 Main 프로세스 점유를 줄이고, 중간 실패 시 반쪽 스냅샷을 남기지 않는다.
    saveSnapshot({ source, fetchedAt, contentHash, entries }) {
      return withTransaction(db, () => {
        const id = Number(
          insertSnapshot.run(source, fetchedAt, contentHash, entries.length)
            .lastInsertRowid,
        );
        for (const e of entries) {
          insertEntry.run(
            id,
            e.modelId === null ? null : String(e.modelId),
            e.model,
            e.hfRepoId,
            e.score,
          );
        }
        return { id, source, fetchedAt, modelCount: entries.length };
      });
    },
  };
}
