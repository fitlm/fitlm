import { describe, expect, it } from 'vitest';
import { formatContext, formatGiB, pullPercent } from './format';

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

describe('pullPercent', () => {
  const base = { jobId: 'j', ollamaTag: 'qwen2.5:0.5b' };

  it('받는 중에는 받은 바이트 비율이다', () => {
    expect(
      pullPercent({
        ...base,
        status: 'pulling',
        completedBytes: 1,
        totalBytes: 4,
      }),
    ).toBe(25);
  });

  it('바이트가 없는 success 줄은 100%다', () => {
    expect(pullPercent({ ...base, status: 'success' })).toBe(100);
  });

  it('바이트를 아직 모르면 0%다', () => {
    expect(pullPercent({ ...base, status: 'pulling manifest' })).toBe(0);
  });
});
