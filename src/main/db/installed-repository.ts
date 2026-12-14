// installed_models 읽기·쓰기 저장소(F4-1~F4-5).
import type { DatabaseSync } from 'node:sqlite';
import type {
  ExistingInstalledRecord,
  InstalledOllamaUpsert,
  InstalledRemovalMark,
} from '../services/installed-sync';
import { normalizeOllamaTag } from '../services/installed-sync';
import { withTransaction } from './connection';
import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
  type Row,
} from './rows';

export type InstalledModelRecord = ExistingInstalledRecord<number, string> & {
  // F4-4가 비교 세션과 함께 새로 받은 모델만 값이 있다(docs/db-schema.md 6.8)
  addedBySessionId: number | null;
  // 수동 등록(F4-2)한 파일을 받은 Hugging Face 저장소(owner/repo). 새 버전 확인(F4-3)이 쓴다.
  // 사용자가 알려 주지 않았거나 Ollama 행이면 null.
  hfRepoId: string | null;
};

export type CreateManualInstalledInput = {
  modelId: string;
  model: string;
  filePath: string;
  quantization: string | null;
  revisionSha: string | null;
  sizeBytes: number;
  // 호출자가 owner/repo로 정리한 값. 모르면 null
  hfRepoId: string | null;
  installedAt?: string;
};

// 로컬 파일 sha256 캐시. sizeBytes·mtimeMs는 해시를 낸 시점의 파일 값이고, 둘 다 지금 파일과 같을 때만 sha256을 다시 쓴다.
export type HfFileHashCache = {
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
};

export type ManualHfUpsertResult = {
  record: InstalledModelRecord;
  // 같은 파일의 활성 행이 없어 새로 만들었으면 true, 기존 행을 고쳤으면 false
  created: boolean;
};

export type OllamaSyncDiffInput = {
  upserts: readonly InstalledOllamaUpsert<string, number>[];
  removals: readonly InstalledRemovalMark<number>[];
};

export type InstalledRepository = {
  listActive: () => InstalledModelRecord[];
  listActiveBySource: (source: 'ollama' | 'hf') => InstalledModelRecord[];
  getById: (id: number) => InstalledModelRecord | null;
  getActiveById: (id: number) => InstalledModelRecord | null;
  // 활성 ollama 행 중 태그가 같은 것(대소문자·:latest 무시). 없으면 null.
  // 같은 태그의 활성 행이 여럿이면(예전 대소문자 중복) 가장 최근 설치 행이다. 삭제(F4-5)는 null이 될 때까지 되풀이해 모두 찍는다.
  getActiveByTag: (ollamaTag: string) => InstalledModelRecord | null;
  // 수동 등록(F4-2). filePath가 같은 활성 hf 행이 있으면 id·installed_at은 두고 나머지를 입력으로 덮는다.
  // filePath는 서비스가 실제 경로로 푼 값이다.
  upsertManualHf: (input: CreateManualInstalledInput) => ManualHfUpsertResult;
  // 활성 hf 행에 removed_at만 찍는다(등록 해제, F4-2). ollama 행·이미 뺀 행·없는 id면 false.
  unregisterHf: (id: number, removedAt?: string) => boolean;
  // 활성 hf 행의 sha256 캐시. 행이 없거나 빠졌거나 ollama 행이거나 캐시 컬럼 셋 중 하나라도 비었으면 null.
  getHfFileHash: (id: number) => HfFileHashCache | null;
  // 활성 hf 행에 캐시를 덮어쓴다. 맞는 행이 없으면 false(해시를 내는 동안 등록이 해제됐을 수 있다).
  saveHfFileHash: (id: number, cache: HfFileHashCache) => boolean;
  applyOllamaSyncDiff: (diff: OllamaSyncDiffInput) => void;
  markRemoved: (id: number, removedAt?: string) => boolean;
  // 활성 ollama 행 중 태그가 같은 것(대소문자·:latest 무시)에 세션 id를 남긴다.
  // 이미 표시된 행이나 맞는 행이 없으면 false.
  markAddedBySession: (ollamaTag: string, sessionId: number) => boolean;
};

const INSTALLED_COLUMNS = `id, model_id, model_name, source, ollama_tag, file_path,
  quantization, revision_sha, digest, size_bytes, installed_at, removed_at,
  added_by_session_id, hf_repo_id`;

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
    addedBySessionId: readNullableNumber(row, 'added_by_session_id'),
    hfRepoId: readNullableString(row, 'hf_repo_id'),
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
  const selectActiveHfIdByPath = db.prepare(
    `SELECT id FROM installed_models
      WHERE file_path = ? AND removed_at IS NULL AND source = 'hf'`,
  );
  // ON CONFLICT의 WHERE는 부분 유일 인덱스 installed_models_active_file(0004)의 WHERE와 항 순서까지 같아야 한다.
  // lastInsertRowid는 갱신 경로에서 앞선 INSERT 값이 남으므로 RETURNING으로 id를 받는다.
  // file_sha256 계열은 DO UPDATE에서 건드리지 않는다. 같은 파일을 다시 등록해도 크기·수정 시각이 같으면 해시가 유효하고,
  // 파일이 바뀌었으면 캐시를 쓰는 쪽이 크기·수정 시각 불일치로 무효로 본다.
  const upsertManualHfStmt = db.prepare(
    `INSERT INTO installed_models (
       model_id, model_name, source, ollama_tag, file_path,
       quantization, revision_sha, digest, size_bytes, installed_at, removed_at,
       hf_repo_id
     ) VALUES (?, ?, 'hf', NULL, ?, ?, ?, NULL, ?, ?, NULL, ?)
     ON CONFLICT (file_path) WHERE removed_at IS NULL AND source = 'hf'
     DO UPDATE SET
       model_id = excluded.model_id,
       model_name = excluded.model_name,
       quantization = excluded.quantization,
       revision_sha = excluded.revision_sha,
       size_bytes = excluded.size_bytes,
       hf_repo_id = excluded.hf_repo_id
     RETURNING id`,
  );
  // markRemoved와 달리 출처를 거른다. ollama 행은 Ollama에서 지워야 하므로(F4-5) 여기서 빼지 않는다.
  const unregisterHfStmt = db.prepare(
    `UPDATE installed_models
        SET removed_at = ?
      WHERE id = ? AND source = 'hf' AND removed_at IS NULL`,
  );
  const selectHfFileHash = db.prepare(
    `SELECT file_sha256, file_sha256_size_bytes, file_sha256_mtime_ms
       FROM installed_models
      WHERE id = ? AND source = 'hf' AND removed_at IS NULL`,
  );
  const saveHfFileHashStmt = db.prepare(
    `UPDATE installed_models
        SET file_sha256 = ?, file_sha256_size_bytes = ?, file_sha256_mtime_ms = ?
      WHERE id = ? AND source = 'hf' AND removed_at IS NULL`,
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

  // 기존 활성 행을 id로 갱신한다. 대소문자만 다른 원문 태그도 새 값으로 바꾼다.
  const updateActiveOllamaStmt = db.prepare(
    `UPDATE installed_models
        SET model_id = ?, model_name = ?, ollama_tag = ?,
            quantization = ?, digest = ?, size_bytes = ?
      WHERE id = ? AND source = 'ollama' AND removed_at IS NULL`,
  );

  const selectActiveOllamaTags = db.prepare(
    `SELECT id, ollama_tag FROM installed_models
      WHERE removed_at IS NULL AND source = 'ollama' AND added_by_session_id IS NULL`,
  );
  const markSessionStmt = db.prepare(
    `UPDATE installed_models
        SET added_by_session_id = ?
      WHERE id = ? AND removed_at IS NULL AND added_by_session_id IS NULL`,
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

    getActiveByTag(ollamaTag) {
      // 정규화 비교는 SQL로 못 하므로 markAddedBySession처럼 읽은 뒤 비교한다.
      const wanted = normalizeOllamaTag(ollamaTag);
      for (const row of selectActiveBySource.all('ollama')) {
        const tag = readNullableString(row, 'ollama_tag');
        if (tag !== null && normalizeOllamaTag(tag) === wanted) {
          return toInstalledModelRecord(row);
        }
      }
      return null;
    },

    upsertManualHf(input) {
      const installedAt = input.installedAt ?? now().toISOString();
      // changes는 INSERT와 DO UPDATE 모두 1이라 새로 만들었는지 알 수 없다. 같은 트랜잭션에서 먼저 찾는다.
      return withTransaction(db, () => {
        const created =
          selectActiveHfIdByPath.get(input.filePath) === undefined;
        const row = upsertManualHfStmt.get(
          input.modelId,
          input.model,
          input.filePath,
          input.quantization,
          input.revisionSha,
          input.sizeBytes,
          installedAt,
          input.hfRepoId,
        );
        const record = row ? getById(readNumber(row, 'id')) : null;
        if (!record) {
          throw new Error('방금 저장한 설치 모델을 찾지 못했습니다');
        }
        return { record, created };
      });
    },

    unregisterHf(id, removedAt) {
      const result = unregisterHfStmt.run(removedAt ?? now().toISOString(), id);
      return Number(result.changes) > 0;
    },

    getHfFileHash(id) {
      const row = selectHfFileHash.get(id);
      if (!row) return null;
      const sha256 = readNullableString(row, 'file_sha256');
      const sizeBytes = readNullableNumber(row, 'file_sha256_size_bytes');
      const mtimeMs = readNullableNumber(row, 'file_sha256_mtime_ms');
      // 셋이 한 묶음이라 하나라도 비면 어느 파일 상태의 해시인지 알 수 없다.
      if (sha256 === null || sizeBytes === null || mtimeMs === null) {
        return null;
      }
      return { sha256, sizeBytes, mtimeMs };
    },

    saveHfFileHash(id, cache) {
      const result = saveHfFileHashStmt.run(
        cache.sha256,
        cache.sizeBytes,
        cache.mtimeMs,
        id,
      );
      return Number(result.changes) > 0;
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
        // installed_at은 UPDATE·DO UPDATE 모두 갱신하지 않아 최초 설치 시각을 보존한다.
        for (const upsert of diff.upserts) {
          // 유일 인덱스는 원문 태그를 비교하므로, 대소문자만 다른 기존 행은 충돌 없이 새 행이 된다.
          // 그래서 기존 행이 있으면 id로 먼저 갱신한다.
          if (upsert.existingId !== undefined) {
            const updated = updateActiveOllamaStmt.run(
              upsert.modelId,
              upsert.model,
              upsert.ollamaTag,
              upsert.quantization,
              upsert.digest,
              upsert.sizeBytes,
              upsert.existingId,
            );
            if (Number(updated.changes) > 0) {
              continue;
            }
            // 그 사이 행이 사라졌어도 Ollama에는 있으므로 아래에서 새로 넣는다.
          }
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

    markAddedBySession(ollamaTag, sessionId) {
      const wanted = normalizeOllamaTag(ollamaTag);
      for (const row of selectActiveOllamaTags.all()) {
        const tag = readNullableString(row, 'ollama_tag');
        if (tag === null || normalizeOllamaTag(tag) !== wanted) continue;
        const result = markSessionStmt.run(sessionId, readNumber(row, 'id'));
        return Number(result.changes) > 0;
      }
      return false;
    },

    markRemoved(id, removedAt) {
      const result = markRemovedStmt.run(removedAt ?? now().toISOString(), id);
      return Number(result.changes) > 0;
    },
  };
}
