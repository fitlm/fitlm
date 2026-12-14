import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IN_MEMORY,
  migrate,
  openUserDb,
  UserDbTooNewError,
  withTransaction,
} from './connection';
import { MIGRATIONS, type Migration } from './migrations';

function pragma(db: DatabaseSync, name: string) {
  return db.prepare(`PRAGMA ${name}`).get()?.[name];
}

function tableNames(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

const toy: Migration[] = [
  { version: 1, name: 'a', up: 'CREATE TABLE a (x INTEGER);' },
  { version: 2, name: 'b', up: 'CREATE TABLE b (y INTEGER);' },
];

describe('openUserDb', () => {
  const opened: DatabaseSync[] = [];
  let tempDir: string | null = null;

  afterEach(async () => {
    for (const db of opened.splice(0)) if (db.isOpen) db.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    tempDir = null;
  });

  it('최신 스키마까지 마이그레이션하고 외래 키를 켠다', async () => {
    const db = await openUserDb(IN_MEMORY);
    opened.push(db);

    expect(pragma(db, 'user_version')).toBe(MIGRATIONS.length);
    expect(pragma(db, 'foreign_keys')).toBe(1);
    expect(tableNames(db)).toEqual([
      'chat_messages',
      'chat_sessions',
      'hardware_profile',
      'installed_models',
      'leaderboard_entries',
      'leaderboard_snapshots',
      'model_settings',
      'recommendation_candidates',
      'recommendation_decisions',
      'recommendations',
      'settings',
      'test_results',
      'test_runs',
    ]);
  });

  it('없는 폴더를 만들고 파일 DB를 연다. 다시 열면 마이그레이션을 반복하지 않는다', async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'fitlm-db-'));
    const filePath = path.join(tempDir, 'nested', 'user.db');

    const first = await openUserDb(filePath);
    first.prepare("INSERT INTO settings VALUES ('k', '1', 't')").run();
    first.close();
    const second = await openUserDb(filePath);
    opened.push(second);

    expect((await stat(filePath)).isFile()).toBe(true);
    expect(pragma(second, 'journal_mode')).toBe('wal');
    expect(second.prepare('SELECT key FROM settings').all()).toEqual([
      { key: 'k' },
    ]);
  });

  it('앱보다 높은 버전의 DB는 열지 않고 닫는다', async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'fitlm-db-'));
    const filePath = path.join(tempDir, 'user.db');
    const future = new DatabaseSync(filePath);
    future.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    future.close();

    await expect(openUserDb(filePath)).rejects.toBeInstanceOf(
      UserDbTooNewError,
    );
  });
});

describe('migrate', () => {
  it('아직 적용하지 않은 마이그레이션만 순서대로 실행한다', () => {
    const db = new DatabaseSync(IN_MEMORY);
    migrate(db, toy.slice(0, 1));

    expect(migrate(db, toy)).toEqual({ from: 1, to: 2 });
    expect(tableNames(db)).toEqual(['a', 'b']);
    expect(migrate(db, toy)).toEqual({ from: 2, to: 2 });
  });

  it('실패한 마이그레이션은 롤백되고 버전도 그대로다', () => {
    const db = new DatabaseSync(IN_MEMORY);
    const broken: Migration[] = [
      toy[0]!,
      {
        version: 2,
        name: 'broken',
        up: 'CREATE TABLE c (z INTEGER); INSERT INTO nope VALUES (1);',
      },
    ];

    expect(() => migrate(db, broken)).toThrow(/no such table: nope/);
    expect(pragma(db, 'user_version')).toBe(1);
    expect(tableNames(db)).toEqual(['a']);
  });

  it('마이그레이션 번호가 1부터 연속이 아니면 실행하지 않는다', () => {
    const db = new DatabaseSync(IN_MEMORY);
    const gap: Migration[] = [{ ...toy[1]!, version: 2 }];

    expect(() => migrate(db, gap)).toThrow(/연속이 아님/);
    expect(pragma(db, 'user_version')).toBe(0);
  });
});

describe('withTransaction', () => {
  it('예외가 나면 롤백하고 예외를 그대로 던진다', () => {
    const db = new DatabaseSync(IN_MEMORY);
    db.exec('CREATE TABLE t (x INTEGER)');

    expect(() =>
      withTransaction(db, () => {
        db.prepare('INSERT INTO t VALUES (1)').run();
        throw new Error('중단');
      }),
    ).toThrow('중단');
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 0 });

    expect(
      withTransaction(db, () => db.prepare('INSERT INTO t VALUES (2)').run()),
    ).toMatchObject({ changes: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 1 });
  });
});
