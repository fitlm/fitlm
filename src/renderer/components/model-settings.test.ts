import { describe, expect, it } from 'vitest';
import {
  APP_MAX_CONTEXT,
  parseNumCtx,
  presetsFor,
  suggestNumCtx,
} from './model-settings';

const RANGE = { min: 1024, max: 40960 };

describe('presetsFor', () => {
  it('범위 안의 값만 두고 모델 상한을 끝에 더한다', () => {
    expect(presetsFor(RANGE)).toEqual([4096, 8192, 16384, 32768, 40960]);
  });

  it('상한이 목록에 있으면 한 번만 둔다', () => {
    expect(presetsFor({ min: 1024, max: 32768 })).toEqual([
      4096, 8192, 16384, 32768,
    ]);
  });

  it('상한을 모르면 앱 최대까지의 목록만 둔다', () => {
    expect(presetsFor({ min: 1024, max: null }).at(-1)).toBe(131072);
  });
});

describe('parseNumCtx', () => {
  it('빈칸은 기본값(null)이다', () => {
    expect(parseNumCtx('  ', RANGE)).toEqual({ ok: true, value: null });
  });

  it('쉼표가 있어도 정수로 읽는다', () => {
    expect(parseNumCtx('16,384', RANGE)).toEqual({ ok: true, value: 16384 });
  });

  it('범위 밖이나 정수가 아니면 범위를 알려 준다', () => {
    for (const text of ['512', '40961', '4096.5', 'abc']) {
      expect(parseNumCtx(text, RANGE)).toEqual({
        ok: false,
        error: '1,024~40,960 사이의 정수를 넣어 주세요.',
      });
    }
  });

  it('상한을 모르면 앱 최대까지 받는다', () => {
    const range = { min: 1024, max: null };
    expect(parseNumCtx(String(APP_MAX_CONTEXT), range).ok).toBe(true);
    expect(parseNumCtx(String(APP_MAX_CONTEXT + 1), range).ok).toBe(false);
  });
});

describe('suggestNumCtx', () => {
  it('지금 값의 두 배를 제안하고 상한에서 자른다', () => {
    expect(suggestNumCtx(8192, RANGE)).toBe(16384);
    expect(suggestNumCtx(32768, RANGE)).toBe(40960);
  });

  it('이미 상한이면 제안하지 않는다', () => {
    expect(suggestNumCtx(40960, RANGE)).toBeNull();
  });
});
