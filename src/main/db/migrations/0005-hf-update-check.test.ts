import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../connection';
import { MIGRATIONS } from './index';

const T = '2026-12-03T00:00:00.000Z';
const REMOVED = '2026-12-04T00:00:00.000Z';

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

function columnNames(db: DatabaseSync): string[] {
  return db
    .prepare('PRAGMA table_info(installed_models)')
    .all()
    .map((row) => String(row.name));
}

describe('0005-hf-update-check: 새 버전 확인 컬럼', () => {
  it('설치 모델 테이블에 저장소·해시 캐시 컬럼 네 개를 더한다', () => {
    const before = columnNames(openAt(4));

    const after = columnNames(openAt(5));

    expect(after.filter((name) => !before.includes(name))).toEqual([
      'hf_repo_id',
      'file_sha256',
      'file_sha256_size_bytes',
      'file_sha256_mtime_ms',
    ]);
  });

  it('기존 hf·ollama 행은 값이 그대로이고 새 컬럼은 모두 NULL이다', () => {
    const db = openAt(4);
    insertHf(db, 1, '/models/a.gguf');
    db.prepare(
      `INSERT INTO installed_models (id, model_name, source, ollama_tag, size_bytes, installed_at)
       VALUES (2, 'M', 'ollama', 'm:1b', 5, ?)`,
    ).run(T);
    db.prepare('UPDATE installed_models SET removed_at = ? WHERE id = 2').run(
      REMOVED,
    );

    migrate(db, MIGRATIONS.slice(0, 5));

    expect(
      db
        .prepare(
          `SELECT id, source, file_path, ollama_tag, size_bytes, removed_at,
                  hf_repo_id, file_sha256, file_sha256_size_bytes, file_sha256_mtime_ms
             FROM installed_models ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        id: 1,
        source: 'hf',
        file_path: '/models/a.gguf',
        ollama_tag: null,
        size_bytes: 1,
        removed_at: null,
        hf_repo_id: null,
        file_sha256: null,
        file_sha256_size_bytes: null,
        file_sha256_mtime_ms: null,
      },
      {
        id: 2,
        source: 'ollama',
        file_path: null,
        ollama_tag: 'm:1b',
        size_bytes: 5,
        removed_at: REMOVED,
        hf_repo_id: null,
        file_sha256: null,
        file_sha256_size_bytes: null,
        file_sha256_mtime_ms: null,
      },
    ]);
  });

  it('소수부가 있는 수정 시각이 REAL 컬럼에서 그대로 돌아온다', () => {
    const db = openAt(5);
    insertHf(db, 1, '/models/a.gguf');
    const mtimeMs = 1_764_720_000_123.456;

    db.prepare(
      `UPDATE installed_models
          SET file_sha256 = ?, file_sha256_size_bytes = ?, file_sha256_mtime_ms = ?
        WHERE id = 1`,
    ).run('ab'.repeat(32), 4_683_073_536, mtimeMs);

    expect(
      db
        .prepare(
          'SELECT file_sha256_size_bytes, file_sha256_mtime_ms FROM installed_models WHERE id = 1',
        )
        .get(),
    ).toEqual({
      file_sha256_size_bytes: 4_683_073_536,
      file_sha256_mtime_ms: mtimeMs,
    });
  });

  it('0004의 활성 hf 파일 유일 인덱스는 그대로 동작한다', () => {
    const db = openAt(5);
    insertHf(db, 1, '/models/a.gguf');

    expect(() => insertHf(db, 2, '/models/a.gguf')).toThrow(/UNIQUE/);

    db.prepare('UPDATE installed_models SET removed_at = ? WHERE id = 1').run(
      REMOVED,
    );
    expect(() => insertHf(db, 3, '/models/a.gguf')).not.toThrow();
  });
});
