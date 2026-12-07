import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations';
import { readNumber } from './rows';

export const IN_MEMORY = ':memory:';

// 구버전 앱으로 되돌려 실행한 경우. 모르는 스키마에 쓰면 데이터가 깨질 수 있어 열지 않는다.
export class UserDbTooNewError extends Error {
  constructor(
    readonly dbVersion: number,
    readonly appVersion: number,
  ) {
    super(
      `user.db 버전(${dbVersion})이 앱이 아는 버전(${appVersion})보다 높음`,
    );
    this.name = 'UserDbTooNewError';
  }
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get();
  if (!row) throw new Error('PRAGMA user_version 결과 없음');
  return readNumber(row, 'user_version');
}

function assertSequential(migrations: readonly Migration[]) {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`마이그레이션 번호가 1부터 연속이 아님: ${m.name}`);
    }
  });
}

export function migrate(
  db: DatabaseSync,
  migrations: readonly Migration[] = MIGRATIONS,
): { from: number; to: number } {
  assertSequential(migrations);
  const from = userVersion(db);
  const latest = migrations.length;
  if (from > latest) throw new UserDbTooNewError(from, latest);

  for (const migration of migrations.slice(from)) {
    withTransaction(db, () => {
      db.exec(migration.up);
      // PRAGMA는 파라미터 바인딩을 받지 않는다. version은 위에서 검증한 정수다.
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
  }
  return { from, to: latest };
}

export async function openUserDb(
  filePath: string,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<DatabaseSync> {
  if (filePath !== IN_MEMORY) {
    await mkdir(path.dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    // 앱 실행 중 강제 종료돼도 마지막 커밋까지는 보존되고, 읽기가 쓰기를 기다리지 않는다.
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db, migrations);
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
