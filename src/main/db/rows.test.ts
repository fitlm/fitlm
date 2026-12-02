import { describe, expect, it } from 'vitest';
import {
  DbRowError,
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
} from './rows';

const row = {
  s: 'text',
  n: 3.5,
  big: 9n,
  huge: 2n ** 60n,
  nil: null,
};

describe('행 읽기 헬퍼', () => {
  it('타입이 맞으면 값을 돌려준다', () => {
    expect(readString(row, 's')).toBe('text');
    expect(readNumber(row, 'n')).toBe(3.5);
    expect(readNumber(row, 'big')).toBe(9);
    expect(readNullableString(row, 'nil')).toBeNull();
    expect(readNullableNumber(row, 'nil')).toBeNull();
    expect(readNullableNumber(row, 'n')).toBe(3.5);
  });

  it('타입이 다르거나 컬럼이 없으면 DbRowError', () => {
    expect(() => readString(row, 'n')).toThrow(DbRowError);
    expect(() => readNumber(row, 's')).toThrow(DbRowError);
    expect(() => readNumber(row, 'nil')).toThrow(DbRowError);
    expect(() => readNullableString(row, 'missing')).toThrow(DbRowError);
  });

  it('안전 정수 범위를 넘는 bigint는 정밀도 손실을 막기 위해 거부한다', () => {
    expect(() => readNumber(row, 'huge')).toThrow(DbRowError);
  });
});
