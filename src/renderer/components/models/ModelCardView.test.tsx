import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Readme, stripFrontMatter } from './ModelCardView';

const HF = 'https://huggingface.co/Qwen/Qwen3-8B';
const html = (text: string) =>
  renderToStaticMarkup(<Readme text={text} hfUrl={HF} />);

describe('Readme', () => {
  it('원본 HTML과 스크립트는 그리지 않는다', () => {
    const out = html(
      '<div align="center"><img src="https://huggingface.co/a.png" onerror="alert(1)"></div>\n\n<script>alert(1)</script>\n\n본문',
    );
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('onerror');
    expect(out).toContain('본문');
  });

  it('Hugging Face 이미지만 불러오고 나머지는 대체 글자로 보여 준다', () => {
    const out = html(
      '![로고](assets/logo.png) ![배지](https://img.shields.io/badge/x)',
    );
    expect(out).toContain(
      'src="https://huggingface.co/Qwen/Qwen3-8B/resolve/main/assets/logo.png"',
    );
    expect(out).not.toContain('img.shields.io');
    expect(out).toContain('[이미지: 배지]');
  });

  it('링크는 새 창 요청으로 열고 위험한 주소는 글자로만 둔다', () => {
    const out = html(
      '[논문](https://arxiv.org/abs/1) [x](javascript:alert(1))',
    );
    expect(out).toContain(
      'href="https://arxiv.org/abs/1" target="_blank" rel="noreferrer"',
    );
    expect(out).not.toContain('javascript:');
  });
});

describe('stripFrontMatter', () => {
  it('맨 앞의 YAML 메타데이터만 뺀다', () => {
    expect(
      stripFrontMatter('---\nlicense: apache-2.0\ntags:\n- a\n---\n\n# 제목'),
    ).toBe('\n# 제목');
    expect(stripFrontMatter('---\r\nlicense: x\r\n---\r\n본문')).toBe('본문');
  });

  it('메타데이터가 없거나 본문 중간의 구분선이면 그대로 둔다', () => {
    expect(stripFrontMatter('# 제목\n\n---\n\n끝')).toBe('# 제목\n\n---\n\n끝');
  });

  it('README로 그리면 메타데이터가 보이지 않는다', () => {
    expect(html('---\nlibrary_name: transformers\n---\n본문')).not.toContain(
      'library_name',
    );
  });
});
