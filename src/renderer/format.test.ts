import { describe, expect, it } from 'vitest';
import { formatContext, formatGiB } from './format';

describe('formatGiB', () => {
  it('1024³ 바이트를 1 GiB로 보여 준다', () => {
    expect(formatGiB(1024 ** 3)).toBe('1.0 GiB');
    expect(formatGiB(4_920_000_000)).toBe('4.6 GiB');
  });
});

describe('formatContext', () => {
  it('1024 이상은 K 단위로 줄인다', () => {
    expect(formatContext(32768)).toBe('32K');
    expect(formatContext(512)).toBe('512');
  });
});
