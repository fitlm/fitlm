import { describe, expect, it } from 'vitest';
import { contextsFor } from './use-compat';

describe('contextsFor', () => {
  it('모델 최대 문맥 길이를 넘는 값은 뺀다', () => {
    expect(contextsFor(32768)).toEqual([4096, 8192, 32768]);
  });

  it('최대치가 가장 작은 값보다 작으면 최대치 하나만 쓴다', () => {
    expect(contextsFor(2048)).toEqual([2048]);
  });
});
