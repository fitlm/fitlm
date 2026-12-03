// installed_models 읽기·쓰기 저장소(F4-1·F4-2·F4-3).
import type { DatabaseSync } from 'node:sqlite';
import type {
  ExistingInstalledRecord,
  InstalledOllamaUpsert,
  InstalledRemovalMark,
} from '../services/installed-sync';
import { withTransaction } from './connection';
import { readNullableString, readNumber, readString, type Row } from './rows';

export type InstalledModelRecord = ExistingInstalledRecord<number, string>;

export type CreateManualInstalledInput = {
  modelId: string;
  model: string;
  filePath: string;
  quantization: string | null;
  revisionSha: string | null;
  sizeBytes: number;
  installedAt?: string;
};

export type OllamaSyncDiffInput = {
  upserts: readonly InstalledOllamaUpsert<string>[];
  removals: readonly InstalledRemovalMark<number>[];
};

export type InstalledRepository = {
  listActive: () => InstalledModelRecord[];
  listActiveBySource: (source: 'ollama' | 'hf') => InstalledModelRecord[];
  getById: (id: number) => InstalledModelRecord | null;
  getActiveById: (id: number) => InstalledModelRecord | null;
  createManualHf: (input: CreateManualInstalledInput) => InstalledModelRecord;
  applyOllamaSyncDiff: (diff: OllamaSyncDiffInput) => void;
  markRemoved: (id: number, removedAt?: string) => boolean;
};

const INSTALLED_COLUMNS = `id, model_id, model_name, source, ollama_tag, file_path,
  quantization, revision_sha, digest, size_bytes, installed_at, removed_at`;

function readSource(row: Row): 'ollama' | 'hf' {
  const source = readString(row, 'source');
  if (source !== 'ollama' && source !== 'hf') {
    throw new Error(`알 수 없는 installed_models.source: ${source}`);
  }
  return source;
}

function toInstalledModelRecord(row: Row): InstalledModelRecord {
  return {
    id: readNumber(row, 'id'),
    modelId: readNullableString(row, 'model_id'),
    model: readString(row, 'model_name'),
    ollamaTag: readNullableString(row, 'ollama_tag'),
    quantization: readNullableString(row, 'quantization'),
    revisionSha: readNullableString(row, 'revision_sha'),
    digest: readNullableString(row, 'digest'),
    installedAt: readString(row, 'installed_at'),
    source: readSource(row),
    sizeBytes: readNumber(row, 'size_bytes'),
    filePath: readNullableString(row, 'file_path'),
    removedAt: readNullableString(row, 'removed_at'),
  };
}

export function createInstalledRepository(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): InstalledRepository {
  const selectActive = db.prepare(
    `SELECT ${INSTALLED_COLUMNS}
       FROM installed_models
      WHERE removed_at IS NULL
      ORDER BY installed_at DESC, id DESC`,
  );
  const selectActiveBySource = db.prepare(
    `SELECT ${INSTALLED_COLUMNS}
       FROM installed_models
      WHERE removed_at IS NULL AND source = ?
      ORDER BY installed_at DESC, id DESC`,
  );
  const selectById = db.prepare(
    `SELECT ${INSTALLED_COLUMNS}
       FROM installed_models
      WHERE id = ?`,
  );
  const selectActiveById = db.prepare(
    `SELECT ${INSTALLED_COLUMNS}
       FROM installed_models
      WHERE id = ? AND removed_at IS NULL`,
  );
  const insertManualHf = db.prepare(
    `INSERT INTO installed_models (
       model_id, model_name, source, ollama_tag, file_path,
       quantization, revision_sha, digest, size_bytes, installed_at, removed_at
     ) VALUES (?, ?, 'hf', NULL, ?, ?, ?, NULL, ?, ?, NULL)`,
  );
  const markRemovedStmt = db.prepare(
    `UPDATE installed_models
        SET removed_at = ?
      WHERE id = ? AND removed_at IS NULL`,
  );
  const upsertOllamaStmt = db.prepare(
    `INSERT INTO installed_models (
       model_id, model_name, source, ollama_tag, file_path,
       quantization, revision_sha, digest, size_bytes, installed_at, removed_at
     ) VALUES (?, ?, 'ollama', ?, NULL, ?, NULL, ?, ?, ?, NULL)
     ON CONFLICT (ollama_tag) WHERE removed_at IS NULL AND source = 'ollama'
     DO UPDATE SET
       model_id = excluded.model_id,
       model_name = excluded.model_name,
       quantization = excluded.quantization,
       digest = excluded.digest,
       size_bytes = excluded.size_bytes`,
  );

  function getById(id: number): InstalledModelRecord | null {
    const row = selectById.get(id);
    return row ? toInstalledModelRecord(row) : null;
  }

  return {
    listActive() {
      return selectActive.all().map(toInstalledModelRecord);
    },

    listActiveBySource(source) {
      return selectActiveBySource.all(source).map(toInstalledModelRecord);
    },

    getById,

    getActiveById(id) {
      const row = selectActiveById.get(id);
      return row ? toInstalledModelRecord(row) : null;
    },

    createManualHf(input) {
      const installedAt = input.installedAt ?? now().toISOString();
      const { lastInsertRowid } = insertManualHf.run(
        input.modelId,
        input.model,
        input.filePath,
        input.quantization,
        input.revisionSha,
        input.sizeBytes,
        installedAt,
      );
      const created = getById(Number(lastInsertRowid));
      if (!created) {
        throw new Error(
          `방금 저장한 설치 모델을 찾지 못했습니다: id=${lastInsertRowid}`,
        );
      }
      return created;
    },

    applyOllamaSyncDiff(diff) {
      if (diff.removals.length === 0 && diff.upserts.length === 0) {
        return;
      }
      withTransaction(db, () => {
        // 부분 유일 인덱스(installed_models_active_tag) 충돌을 피하기 위해 삭제 마킹을 먼저 반영한다.
        for (const removal of diff.removals) {
          markRemovedStmt.run(removal.removedAt, removal.id);
        }
        // DO UPDATE에서 installed_at을 갱신하지 않아 최초 설치 시각을 보존한다.
        for (const upsert of diff.upserts) {
          upsertOllamaStmt.run(
            upsert.modelId,
            upsert.model,
            upsert.ollamaTag,
            upsert.quantization,
            upsert.digest,
            upsert.sizeBytes,
            upsert.installedAt,
          );
        }
      });
    },

    markRemoved(id, removedAt) {
      const result = markRemovedStmt.run(removedAt ?? now().toISOString(), id);
      return Number(result.changes) > 0;
    },
  };
}
