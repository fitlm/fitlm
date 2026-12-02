import { describe, expect, it } from 'vitest';
import { loadModels, SeedModelsSchema } from './models';

const valid = {
  id: 'gemma-3-12b-it',
  name: 'Gemma 3 12B IT',
  hfRepoId: 'google/gemma-3-12b-it',
  paramsB: 12.2,
  languages: ['en', 'ko'],
  purposes: ['general'],
  maxContext: 131072,
  license: 'Gemma',
  numLayers: 48,
  numKvHeads: 8,
  headDim: 256,
  arenaNames: ['Gemma 3 12B IT'],
  variants: [
    {
      quantization: 'Q4_K_M',
      fileSizeBytes: 8149190592,
      ollamaTag: 'gemma3:12b',
    },
  ],
};

describe('models.json', () => {
  it('배포되는 모델 데이터가 스키마를 통과한다', () => {
    expect(() => loadModels()).not.toThrow();
  });
});

describe('SeedModelsSchema', () => {
  it('arenaNames를 생략하면 빈 배열로 채운다', () => {
    const { arenaNames: _omit, ...withoutArena } = valid;
    const parsed = SeedModelsSchema.parse([withoutArena]);

    expect(parsed[0]?.arenaNames).toEqual([]);
  });

  it.each([
    ['id 중복', [valid, valid]],
    ['slug가 아닌 id', [{ ...valid, id: 'Gemma 3' }]],
    ['variants 없음', [{ ...valid, variants: [] }]],
    [
      '정수가 아닌 파일 크기',
      [{ ...valid, variants: [{ ...valid.variants[0], fileSizeBytes: 1.5 }] }],
    ],
    ['빈 arenaNames 항목', [{ ...valid, arenaNames: [''] }]],
    ['모르는 필드', [{ ...valid, extra: 1 }]],
  ])('%s는 거부한다', (_label, models) => {
    expect(SeedModelsSchema.safeParse(models).success).toBe(false);
  });
});
