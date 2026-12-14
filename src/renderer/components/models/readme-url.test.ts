import { describe, expect, it } from 'vitest';
import { isHfImage, resolveReadmeUrl } from './readme-url';

const HF = 'https://huggingface.co/Qwen/Qwen3-8B';

describe('resolveReadmeUrl', () => {
  it('상대 주소를 저장소 기준으로 푼다', () => {
    expect(resolveReadmeUrl('assets/a.png', HF, 'resolve')?.href).toBe(
      'https://huggingface.co/Qwen/Qwen3-8B/resolve/main/assets/a.png',
    );
    expect(resolveReadmeUrl('LICENSE', HF, 'blob')?.href).toBe(
      'https://huggingface.co/Qwen/Qwen3-8B/blob/main/LICENSE',
    );
  });

  it('http(s)가 아닌 주소는 버린다', () => {
    expect(resolveReadmeUrl('javascript:alert(1)', HF, 'blob')).toBeNull();
    expect(resolveReadmeUrl('file:///C:/x', HF, 'blob')).toBeNull();
    expect(
      resolveReadmeUrl('data:image/png;base64,AA', HF, 'resolve'),
    ).toBeNull();
  });

  it('저장소가 없으면 상대 주소는 버린다', () => {
    expect(resolveReadmeUrl('a.png', null, 'resolve')).toBeNull();
    expect(
      resolveReadmeUrl('https://arxiv.org/abs/1', null, 'blob')?.host,
    ).toBe('arxiv.org');
  });
});

describe('isHfImage', () => {
  const at = (s: string) => new URL(s);
  it('huggingface.co와 하위 도메인의 https만 허용한다', () => {
    expect(isHfImage(at('https://huggingface.co/a.png'))).toBe(true);
    expect(isHfImage(at('https://cdn-uploads.huggingface.co/a.png'))).toBe(
      true,
    );
    expect(isHfImage(at('http://huggingface.co/a.png'))).toBe(false);
    expect(isHfImage(at('https://evilhuggingface.co/a.png'))).toBe(false);
    expect(isHfImage(at('https://huggingface.co.evil.com/a.png'))).toBe(false);
    expect(isHfImage(at('https://img.shields.io/badge'))).toBe(false);
  });
});
