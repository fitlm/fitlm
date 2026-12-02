import { describe, expect, it } from 'vitest';
import type { SeedModel } from '../seed/models';
import { getModel, listModels } from './model-catalog';

function model(
  id: string,
  paramsB: number,
  purposes: string[],
  languages: string[],
): SeedModel {
  return {
    id,
    name: id.toUpperCase(),
    hfRepoId: `org/${id}`,
    paramsB,
    languages,
    purposes,
    maxContext: 32768,
    license: 'Apache-2.0',
    numLayers: 28,
    numKvHeads: 4,
    headDim: 128,
    arenaNames: [],
    variants: [
      { quantization: 'Q4_K_M', fileSizeBytes: 1000, ollamaTag: `${id}:q4` },
    ],
  };
}

const MODELS = [
  model('coder-7b', 7, ['coding'], ['en']),
  model('chat-3b', 3, ['general'], ['en', 'ko']),
  model('chat-7b', 7, ['general', 'coding'], ['ko']),
  model('big-70b', 70, ['general'], ['en']),
];

describe('listModels', () => {
  it('조건이 없으면 전체를 작은 모델부터, 크기가 같으면 이름순으로', () => {
    expect(listModels(MODELS).items.map((m) => m.id)).toEqual([
      'chat-3b',
      'chat-7b',
      'coder-7b',
      'big-70b',
    ]);
  });

  it('목적으로 거른다', () => {
    expect(
      listModels(MODELS, { purpose: 'coding' }).items.map((m) => m.id),
    ).toEqual(['chat-7b', 'coder-7b']);
  });

  it('언어로 거른다', () => {
    expect(
      listModels(MODELS, { language: 'ko' }).items.map((m) => m.id),
    ).toEqual(['chat-3b', 'chat-7b']);
  });

  it('목적과 언어를 함께 만족해야 한다', () => {
    expect(
      listModels(MODELS, { purpose: 'coding', language: 'ko' }).items.map(
        (m) => m.id,
      ),
    ).toEqual(['chat-7b']);
    expect(
      listModels(MODELS, { purpose: 'math', language: 'ko' }).items,
    ).toEqual([]);
  });

  it('목록 항목에는 명세의 ModelSummary 필드만 담는다', () => {
    expect(listModels([MODELS[1]!]).items[0]).toEqual({
      id: 'chat-3b',
      name: 'CHAT-3B',
      paramsB: 3,
      languages: ['en', 'ko'],
      purposes: ['general'],
      maxContext: 32768,
      license: 'Apache-2.0',
    });
  });

  it('응답 배열을 바꿔도 기준 데이터는 그대로다', () => {
    const source = [model('m', 1, ['general'], ['en'])];
    const { items } = listModels(source);
    items[0]!.languages.push('ko');

    expect(source[0]!.languages).toEqual(['en']);
  });
});

describe('getModel', () => {
  it('목록 필드에 hfRepoId와 양자화 목록을 더해 돌려준다', () => {
    expect(getModel(MODELS, 'coder-7b')).toEqual({
      id: 'coder-7b',
      name: 'CODER-7B',
      paramsB: 7,
      languages: ['en'],
      purposes: ['coding'],
      maxContext: 32768,
      license: 'Apache-2.0',
      hfRepoId: 'org/coder-7b',
      variants: [
        {
          quantization: 'Q4_K_M',
          fileSizeBytes: 1000,
          ollamaTag: 'coder-7b:q4',
        },
      ],
    });
  });

  it('KV 캐시 계산용 내부 필드(numLayers 등)와 arenaNames는 내보내지 않는다', () => {
    const detail = getModel(MODELS, 'coder-7b');

    expect(detail).not.toHaveProperty('numLayers');
    expect(detail).not.toHaveProperty('arenaNames');
  });

  it('없는 모델이면 null', () => {
    expect(getModel(MODELS, 'none')).toBeNull();
  });

  it('응답의 양자화 목록을 바꿔도 기준 데이터는 그대로다', () => {
    const detail = getModel(MODELS, 'coder-7b');
    detail!.variants[0]!.fileSizeBytes = 1;

    expect(MODELS[0]!.variants[0]!.fileSizeBytes).toBe(1000);
  });
});
