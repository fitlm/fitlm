import { describe, expect, it } from 'vitest';
import { LocalModelBusyError, LocalModelLock } from './local-model-lock';

describe('LocalModelLock', () => {
  it('한 번에 하나만 잡을 수 있고, 풀면 다시 잡을 수 있다', () => {
    const lock = new LocalModelLock();

    const release = lock.acquire('test');
    expect(lock.holder).toBe('test');
    expect(() => lock.acquire('solve')).toThrow(LocalModelBusyError);

    release();
    expect(lock.holder).toBeNull();
    expect(() => lock.acquire('solve')).not.toThrow();
  });

  it('푸는 함수를 두 번 불러도 다른 사용자의 잠금을 풀지 않는다', () => {
    const lock = new LocalModelLock();
    const release = lock.acquire('test');
    release();
    lock.acquire('solve');

    release();

    expect(lock.holder).toBe('solve');
  });

  it('잡고 있는 쪽을 오류에 남긴다', () => {
    const lock = new LocalModelLock();
    lock.acquire('solve');

    expect(() => lock.acquire('test')).toThrow(
      expect.objectContaining({ code: 'LOCAL_MODEL_BUSY', holder: 'solve' }),
    );
  });
});
