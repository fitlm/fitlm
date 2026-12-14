// 모델 실행 설정 저장소(기능명세 F4-6, docs/db-schema.md 6.9).
import type { DatabaseSync } from 'node:sqlite';
import { normalizeOllamaTag } from '../services/installed-sync';
import { withTransaction } from './connection';
import { readNullableNumber, readString, type Row } from './rows';

export type ModelSettingsRecord = {
  // 처음 저장한 표기 그대로다. 대소문자·:latest만 다른 태그로 다시 저장해도 바뀌지 않는다.
  ollamaTag: string;
  numCtx: number | null;
  updatedAt: string;
};

// 없는 키는 그대로 두고, null인 키는 기본값으로 되돌린다(NULL 저장).
export type ModelSettingsPatch = {
  numCtx?: number | null;
};

export type ModelSettingsRepository = {
  // 대소문자·:latest만 다른 태그도 같은 행으로 찾는다. 없으면 null.
  get: (ollamaTag: string) => ModelSettingsRecord | null;
  // 행이 없으면 만든다. 모든 값이 NULL이 되어도 행은 남긴다(db-schema 6.9).
  update: (ollamaTag: string, patch: ModelSettingsPatch) => ModelSettingsRecord;
};

function toRecord(row: Row): ModelSettingsRecord {
  return {
    ollamaTag: readString(row, 'ollama_tag'),
    numCtx: readNullableNumber(row, 'num_ctx'),
    updatedAt: readString(row, 'updated_at'),
  };
}

export function createModelSettingsRepository(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): ModelSettingsRepository {
  const selectAll = db.prepare(
    'SELECT ollama_tag, num_ctx, updated_at FROM model_settings',
  );
  const insert = db.prepare(
    'INSERT INTO model_settings (ollama_tag, num_ctx, updated_at) VALUES (?, ?, ?)',
  );
  const updateStmt = db.prepare(
    'UPDATE model_settings SET num_ctx = ?, updated_at = ? WHERE ollama_tag = ?',
  );

  // 정규화 비교는 SQL로 못 해서 읽은 뒤 비교한다(installed-repository와 같음). 설정한 모델 수만큼만 행이 있다.
  function get(ollamaTag: string): ModelSettingsRecord | null {
    const wanted = normalizeOllamaTag(ollamaTag);
    for (const row of selectAll.all()) {
      if (normalizeOllamaTag(readString(row, 'ollama_tag')) === wanted) {
        return toRecord(row);
      }
    }
    return null;
  }

  return {
    get,

    update(ollamaTag, patch) {
      return withTransaction(db, () => {
        const existing = get(ollamaTag);
        const updatedAt = now().toISOString();
        if (existing) {
          const numCtx =
            patch.numCtx === undefined ? existing.numCtx : patch.numCtx;
          updateStmt.run(numCtx, updatedAt, existing.ollamaTag);
          return { ollamaTag: existing.ollamaTag, numCtx, updatedAt };
        }
        const tag = ollamaTag.trim();
        const numCtx = patch.numCtx ?? null;
        insert.run(tag, numCtx, updatedAt);
        return { ollamaTag: tag, numCtx, updatedAt };
      });
    },
  };
}
