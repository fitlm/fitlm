import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../connection';
import { MIGRATIONS } from './index';

const T = '2026-12-03T00:00:00.000Z';
const REMOVED = '2026-12-04T00:00:00.000Z';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function openAt(version: number) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, version));
  return db;
}

function insertHf(db: DatabaseSync, id: number, filePath: string) {
  db.prepare(
    `INSERT INTO installed_models (id, model_name, source, file_path, size_bytes, installed_at)
     VALUES (?, 'M', 'hf', ?, 1, ?)`,
  ).run(id, filePath, T);
}

function rows(db: DatabaseSync) {
  return db
    .prepare(
      'SELECT id, source, file_path, removed_at FROM installed_models ORDER BY id',
    )
    .all();
}

describe('0004-hf-active-file: 같은 파일의 활성 hf 행 정리', () => {
  it('같은 경로의 활성 hf 행 중 id가 가장 큰 것만 남기고 나머지에 removed_at을 찍는다', () => {
    const db = openAt(3);
    insertHf(db, 1, '/models/a.gguf');
    insertHf(db, 2, '/models/a.gguf');
    insertHf(db, 3, '/models/a.gguf');

    migrate(db, MIGRATIONS.slice(0, 4));

    const result = rows(db);
    expect(result.map((r) => [r.id, r.removed_at === null])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    for (const r of result.slice(0, 2)) {
      expect(r.removed_at).toMatch(ISO);
    }
  });

  it('이미 뺀 행, 다른 경로의 행, ollama 행은 그대로 둔다', () => {
    const db = openAt(3);
    insertHf(db, 1, '/models/a.gguf');
    db.prepare('UPDATE installed_models SET removed_at = ? WHERE id = 1').run(
      REMOVED,
    );
    insertHf(db, 2, '/models/a.gguf');
    insertHf(db, 3, '/models/b.gguf');
    db.prepare(
      `INSERT INTO installed_models (id, model_name, source, ollama_tag, size_bytes, installed_at)
       VALUES (4, 'M', 'ollama', 'm:1b', 1, ?)`,
    ).run(T);

    migrate(db, MIGRATIONS.slice(0, 4));

    expect(rows(db)).toEqual([
      { id: 1, source: 'hf', file_path: '/models/a.gguf', removed_at: REMOVED },
      { id: 2, source: 'hf', file_path: '/models/a.gguf', removed_at: null },
      { id: 3, source: 'hf', file_path: '/models/b.gguf', removed_at: null },
      { id: 4, source: 'ollama', file_path: null, removed_at: null },
    ]);
  });

  it('적용 뒤에는 같은 경로의 활성 hf 행을 더 넣을 수 없고, 뺀 행과 같은 경로는 넣을 수 있다', () => {
    const db = openAt(4);
    insertHf(db, 1, '/models/a.gguf');

    expect(() => insertHf(db, 2, '/models/a.gguf')).toThrow(/UNIQUE/);

    db.prepare('UPDATE installed_models SET removed_at = ? WHERE id = 1').run(
      REMOVED,
    );
    expect(() => insertHf(db, 3, '/models/a.gguf')).not.toThrow();
  });
});
