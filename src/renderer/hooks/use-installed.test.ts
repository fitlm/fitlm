import { describe, expect, it } from 'vitest';
import type { InstalledModel } from '../../shared/ipc';
import { mergeRegistered, removedNotice } from './use-installed';

describe('removedNotice', () => {
  it('비운 용량을 GiB로 알려 준다', () => {
    expect(removedNotice('qwen3:8b', 5 * 1024 ** 3)).toBe(
      'qwen3:8b을(를) 지웠어요. 5.0 GiB를 비웠어요.',
    );
  });

  it('비운 용량이 0이면 디스크 공간이 그대로라고 알려 준다', () => {
    expect(removedNotice('qwen3:8b', 0)).toContain('디스크 공간은 그대로');
  });
});

describe('mergeRegistered', () => {
  const hf = (id: number, quantization: string): InstalledModel => ({
    id,
    modelId: 'qwen3-0-6b',
    model: 'Qwen3 0.6B',
    ollamaTag: null,
    quantization,
    revisionSha: null,
    hfRepoId: null,
    installedAt: '2026-12-06T00:00:00.000Z',
    source: 'hf',
    sizeBytes: 1,
    filePath: `/models/${id}.gguf`,
    removedAt: null,
    fileFound: true,
  });

  it('새로 만든 항목은 끝에 붙인다', () => {
    expect(mergeRegistered([hf(1, 'Q4_K_M')], hf(2, 'Q8_0'), true)).toEqual([
      hf(1, 'Q4_K_M'),
      hf(2, 'Q8_0'),
    ]);
    expect(mergeRegistered(null, hf(1, 'Q4_K_M'), true)).toEqual([
      hf(1, 'Q4_K_M'),
    ]);
  });

  it('다시 등록해 고친 항목은 같은 id 항목을 바꾸고 개수는 그대로다', () => {
    const prev = [hf(1, 'Q4_K_M'), hf(2, 'Q8_0')];

    expect(mergeRegistered(prev, hf(1, 'Q5_K_M'), false)).toEqual([
      hf(1, 'Q5_K_M'),
      hf(2, 'Q8_0'),
    ]);
  });

  it('고친 항목이 목록에 없으면 끝에 붙인다', () => {
    expect(mergeRegistered([hf(1, 'Q4_K_M')], hf(3, 'Q8_0'), false)).toEqual([
      hf(1, 'Q4_K_M'),
      hf(3, 'Q8_0'),
    ]);
  });
});
