import { describe, expect, it } from 'vitest';
import type { CompareModelResult } from '../../shared/ipc';
import { applyChunk } from './use-playground';

const result: CompareModelResult = {
  content: '안녕',
  finishReason: 'length',
  error: null,
  promptTokens: 3,
  completionTokens: 2,
  loadMs: 10,
  ttftMs: 100,
  latencyMs: 500,
  tokensPerSec: 4,
};

describe('applyChunk', () => {
  it('모델별로 조각을 이어 붙이고 done 조각에서 결과를 채운다', () => {
    let s = applyChunk(
      {},
      { compareId: 'c', ollamaTag: 'a', text: '안', done: false },
    );
    s = applyChunk(s, {
      compareId: 'c',
      ollamaTag: 'a',
      text: '녕',
      done: false,
    });
    s = applyChunk(s, {
      compareId: 'c',
      ollamaTag: 'b',
      text: 'x',
      done: false,
    });
    expect(s.c?.a).toEqual({ text: '안녕', result: null });
    s = applyChunk(s, {
      compareId: 'c',
      ollamaTag: 'a',
      text: '',
      done: true,
      result,
    });
    expect(s.c?.a).toEqual({ text: '안녕', result });
    expect(s.c?.b).toEqual({ text: 'x', result: null });
  });

  it('다른 compareId의 조각은 따로 모은다', () => {
    const s = applyChunk(
      {},
      { compareId: 'old', ollamaTag: 'a', text: 'z', done: false },
    );
    expect(s.new).toBeUndefined();
  });
});
