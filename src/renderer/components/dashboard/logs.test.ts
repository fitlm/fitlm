import { describe, expect, it } from 'vitest';
import { appendLogText, hasOutOfMemory, logLevel, matchesFilter } from './logs';

describe('logLevel', () => {
  it('Ollama slog 레벨을 읽는다', () => {
    expect(logLevel('time=1 level=ERROR source=server.go msg="x"')).toBe(
      'error',
    );
    expect(logLevel('time=1 level=WARN msg="x"')).toBe('warn');
    expect(logLevel('time=1 level=INFO msg="x"')).toBe('info');
  });

  it('CUDA 실패 줄은 오류로 본다', () => {
    expect(logLevel('ggml_cuda: cudaMalloc failed: out of memory')).toBe(
      'error',
    );
  });
});

describe('hasOutOfMemory', () => {
  it('메모리 부족 문구를 찾는다', () => {
    expect(hasOutOfMemory(['ok', 'CUDA error: out of memory'])).toBe(true);
    expect(hasOutOfMemory(['cudaMalloc failed'])).toBe(true);
    expect(hasOutOfMemory(['level=INFO msg=loaded'])).toBe(false);
  });
});

describe('matchesFilter', () => {
  it('레벨과 검색어로 거른다', () => {
    const warn = 'level=WARN msg="slow"';
    expect(matchesFilter(warn, 'all', '')).toBe(true);
    expect(matchesFilter(warn, 'warn', '')).toBe(true);
    expect(matchesFilter(warn, 'error', '')).toBe(false);
    expect(matchesFilter('level=INFO msg=a', 'warn', '')).toBe(false);
    expect(matchesFilter(warn, 'all', 'SLOW')).toBe(true);
    expect(matchesFilter(warn, 'all', 'fast')).toBe(false);
  });
});

describe('appendLogText', () => {
  it('새 줄을 뒤에 붙이고 빈 줄은 뺀다', () => {
    expect(appendLogText(['a'], 'b\nc\n', false, 10)).toEqual(['a', 'b', 'c']);
    expect(appendLogText(['a'], '', false, 10)).toEqual(['a']);
  });

  it('reset이면 앞 내용을 버린다', () => {
    expect(appendLogText(['a'], 'x\r\n', true, 10)).toEqual(['x']);
  });

  it('최대 줄 수를 넘으면 오래된 줄부터 버린다', () => {
    expect(appendLogText(['a', 'b'], 'c\n', false, 2)).toEqual(['b', 'c']);
  });
});

describe('logLevel 우선순위', () => {
  it('slog 레벨이 있으면 본문 낱말보다 레벨을 따른다', () => {
    expect(logLevel('level=INFO msg="retry" error=none')).toBe('info');
  });
});
