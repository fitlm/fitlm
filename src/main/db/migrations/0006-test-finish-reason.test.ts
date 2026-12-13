import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../connection';
import { MIGRATIONS } from './index';

const T = '2026-12-03T00:00:00.000Z';

function openAt(version: number) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, version));
  return db;
}

function insertResult(db: DatabaseSync, itemId: string, error: string | null) {
  db.prepare(
    `INSERT INTO test_results (run_id, item_id, ollama_tag, error, created_at)
     VALUES (1, ?, 'm', ?, ?)`,
  ).run(itemId, error, T);
}

describe('0006-test-finish-reason: 테스트 응답이 끝난 이유', () => {
  it('예전 행은 모름(NULL)이고 타임아웃 행만 error로 채운다', () => {
    const db = openAt(5);
    db.prepare(
      `INSERT INTO test_runs (id, purpose, model_tags_json, item_ids_json, status, started_at)
       VALUES (1, 'general', '["m"]', '["a","b"]', 'done', ?)`,
    ).run(T);
    insertResult(db, 'a', null);
    insertResult(db, 'b', 'OLLAMA_TIMEOUT');

    migrate(db, MIGRATIONS);

    expect(
      db
        .prepare('SELECT item_id, finish_reason FROM test_results ORDER BY id')
        .all()
        .map((r) => ({ ...r })),
    ).toEqual([
      { item_id: 'a', finish_reason: null },
      { item_id: 'b', finish_reason: 'error' },
    ]);
    expect(() =>
      db.prepare("UPDATE test_results SET finish_reason = 'cancelled'").run(),
    ).toThrow(/CHECK/);
  });
});
