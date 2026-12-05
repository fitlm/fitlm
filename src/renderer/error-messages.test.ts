import { describe, expect, it } from 'vitest';
import { errorMessage } from './error-messages';

describe('errorMessage', () => {
  it('아는 코드는 화면 문구로 바꾼다', () => {
    expect(errorMessage('GEMINI_KEY_INVALID')).toContain('키를 다시 확인');
  });

  it('모르는 코드는 기본 문구를 돌려준다', () => {
    expect(errorMessage('SOMETHING_NEW')).toBe(
      '문제가 생겼어요. 잠시 후 다시 시도해 주세요.',
    );
  });
});
