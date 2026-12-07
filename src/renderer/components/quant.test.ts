import { describe, expect, it } from 'vitest';
import { fileName, guessQuantization } from './quant';

describe('guessQuantization', () => {
  it.each([
    ['C:\\models\\qwen2.5-7b-instruct-Q4_K_M.gguf', 'Q4_K_M'],
    ['/m/llama-3.1-8b.q8_0.gguf', 'Q8_0'],
    ['/m/gemma-2b-IQ3_XS.gguf', 'IQ3_XS'],
    ['/m/phi-3-F16.gguf', 'F16'],
    ['/m/model.gguf', ''],
  ])('%s → %s', (path, quant) => {
    expect(guessQuantization(path)).toBe(quant);
  });
});

describe('fileName', () => {
  it('Windows·macOS 경로 모두 마지막 부분', () => {
    expect(fileName('C:\\a\\b.gguf')).toBe('b.gguf');
    expect(fileName('/a/b.gguf')).toBe('b.gguf');
  });
});
