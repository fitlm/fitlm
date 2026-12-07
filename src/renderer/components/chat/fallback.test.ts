import { describe, expect, it } from 'vitest';
import { reasonText } from './fallback';

describe('reasonText', () => {
  it('fallbackReason은 원인 문구로 바꾼다', () => {
    expect(reasonText('NO_KEY')).toContain('설정에서 키를 넣으면');
  });

  it('그 밖의 코드는 공용 에러 문구로 바꾼다', () => {
    expect(reasonText('OLLAMA_UNAVAILABLE')).toBe(
      'Ollama가 꺼져 있거나 설치되어 있지 않아요.',
    );
  });
});
