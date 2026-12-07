import type { SQLOutputValue } from 'node:sqlite';

// node:sqlite는 행을 Record<string, SQLOutputValue>로 돌려준다.
// 타입 단언 대신 컬럼마다 런타임 확인을 해서 스키마와 코드가 어긋나면 바로 드러나게 한다.
export type Row = Record<string, SQLOutputValue>;

export class DbRowError extends Error {
  constructor(column: string, expected: string, actual: unknown) {
    super(`컬럼 ${column}: ${expected} 기대, 실제 ${typeof actual}`);
    this.name = 'DbRowError';
  }
}

export function readString(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new DbRowError(column, 'string', value);
  return value;
}

export function readNullableString(row: Row, column: string): string | null {
  const value = row[column];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new DbRowError(column, 'string | null', value);
  }
  return value;
}

export function readNumber(row: Row, column: string): number {
  const value = row[column];
  if (typeof value === 'number') return value;
  // readBigInts 옵션을 켠 문장이나 큰 정수에서 bigint가 올 수 있다.
  if (typeof value === 'bigint' && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  throw new DbRowError(column, 'number', value);
}

export function readNullableNumber(row: Row, column: string): number | null {
  return row[column] === null ? null : readNumber(row, column);
}
