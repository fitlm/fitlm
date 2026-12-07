import { describe, expect, it } from 'vitest';
import { removedNotice } from './use-installed';

describe('removedNotice', () => {
  it('비운 용량을 GiB로 알려 준다', () => {
    expect(removedNotice('qwen3:8b', 5 * 1024 ** 3)).toBe(
      'qwen3:8b을(를) 지웠어요. 5.0 GiB를 비웠어요.',
    );
  });

  it('비운 용량이 0이면 디스크 공간이 그대로라고 알려 준다', () => {
    expect(removedNotice('qwen3:8b', 0)).toContain('디스크 공간은 그대로');
  });
});
