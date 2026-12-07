import { describe, expect, it } from 'vitest';
import { percent, sparkPath } from './spark';

describe('sparkPath', () => {
  it('0~100을 아래에서 위로 그린다', () => {
    expect(sparkPath([0, 100], 10, 20)).toBe('M0.0 20.0L10.0 0.0');
  });

  it('null에서 선을 끊는다', () => {
    expect(sparkPath([50, null, 50], 10, 10)).toBe('M0.0 5.0M10.0 5.0');
  });

  it('범위를 벗어난 값은 잘라 낸다', () => {
    expect(sparkPath([150], 10, 10)).toBe('M0.0 0.0');
  });
});

describe('percent', () => {
  it('측정하지 못했으면 null', () => {
    expect(percent(null, 8)).toBeNull();
    expect(percent(4, null)).toBeNull();
    expect(percent(4, 0)).toBeNull();
    expect(percent(2, 8)).toBe(25);
  });
});
