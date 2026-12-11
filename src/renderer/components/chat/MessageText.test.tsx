import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MessageText } from './MessageText';

const html = (text: string) =>
  renderToStaticMarkup(<MessageText text={text} />);

describe('MessageText', () => {
  it('제목·굵게·목록·코드를 서식으로 바꾼다', () => {
    const out = html('### 요약\n\n**중요** 내용\n\n- 하나\n- 둘\n\n`x = 1`');
    expect(out).toContain('<h3>요약</h3>');
    expect(out).toContain('<strong>중요</strong>');
    expect(out).toContain('<li>하나</li>');
    expect(out).toContain('<code>x = 1</code>');
    expect(out).not.toContain('###');
    expect(out).not.toContain('**');
  });

  it('표(GFM)를 그린다', () => {
    expect(html('| a | b |\n| - | - |\n| 1 | 2 |')).toContain('<table>');
  });

  it('원본 HTML은 그리지 않는다', () => {
    const out = html('<img src=x onerror="alert(1)"><script>alert(1)</script>');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<img');
  });

  it('링크와 이미지는 외부 주소 없이 글자로만 보여 준다', () => {
    const out = html(
      '[문서](https://example.com) ![그림](https://example.com/a.png)',
    );
    expect(out).not.toContain('href');
    expect(out).not.toContain('src=');
    expect(out).toContain('문서');
    expect(out).toContain('[그림]');
  });
});
