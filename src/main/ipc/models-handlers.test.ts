import { describe, expect, it, vi } from 'vitest';
import { HfHubError } from '../adapters/hf-hub';
import { HfSearchError } from '../adapters/hf-search';
import type { SeedModel } from '../seed/models';
import { createModelsHandlers, type ModelCardSources } from './models-handlers';

const MODEL: SeedModel = {
  id: 'chat-3b',
  name: 'Chat 3B',
  hfRepoId: null,
  paramsB: 3,
  languages: ['ko'],
  purposes: ['general'],
  maxContext: 8192,
  license: 'MIT',
  numLayers: 28,
  numKvHeads: 4,
  headDim: 128,
  arenaNames: [],
  variants: [{ quantization: 'Q4_K_M', fileSizeBytes: 1, ollamaTag: null }],
};

describe('models:list', () => {
  const handlers = createModelsHandlers(() => [MODEL]);

  it.each([[undefined], [{}], [{ purpose: 'general', language: 'ko' }]])(
    '입력 %j로 목록을 돌려준다',
    async (raw) => {
      await expect(handlers.list(raw)).resolves.toMatchObject({
        ok: true,
        data: { items: [{ id: 'chat-3b' }] },
      });
    },
  );

  it('조건 앞뒤 공백은 무시한다', async () => {
    await expect(
      handlers.list({ purpose: ' general ' }),
    ).resolves.toMatchObject({
      ok: true,
      data: { items: [{ id: 'chat-3b' }] },
    });
  });

  it.each([
    [null],
    ['general'],
    [{ purpose: '' }],
    [{ language: '   ' }],
    [{ purpose: 1 }],
    [{ purpose: 'general', extra: true }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(handlers.list(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it('기준 데이터를 읽지 못하면 INTERNAL_ERROR', async () => {
    const broken = createModelsHandlers(() => {
      throw new Error('models.json 검증 실패');
    });

    await expect(broken.list({})).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('models:get', () => {
  const handlers = createModelsHandlers(() => [MODEL]);

  it('모델 상세를 돌려준다', async () => {
    await expect(handlers.get({ modelId: 'chat-3b' })).resolves.toMatchObject({
      ok: true,
      data: {
        id: 'chat-3b',
        hfRepoId: null,
        variants: [{ quantization: 'Q4_K_M' }],
      },
    });
  });

  it('없는 모델이면 MODEL_NOT_FOUND', async () => {
    await expect(handlers.get({ modelId: 'none' })).resolves.toMatchObject({
      ok: false,
      code: 'MODEL_NOT_FOUND',
    });
  });

  it.each([
    [undefined],
    [{}],
    [{ modelId: '' }],
    [{ modelId: 1 }],
    [{ modelId: 'chat-3b', x: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(handlers.get(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it('기준 데이터를 읽지 못하면 INTERNAL_ERROR', async () => {
    const broken = createModelsHandlers(() => {
      throw new Error('models.json 검증 실패');
    });

    await expect(broken.get({ modelId: 'chat-3b' })).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('models:getCard', () => {
  function sources(
    overrides: Partial<ModelCardSources> = {},
  ): ModelCardSources {
    return {
      cache: { read: vi.fn(async () => null), write: vi.fn(async () => {}) },
      fetchHfCard: vi.fn(async () => ({ architecture: null, readme: null })),
      listOllamaModels: vi.fn(async () => []),
      showOllamaModel: vi.fn(async () => null),
      ...overrides,
    };
  }

  it('기준 데이터로 카드를 돌려준다', async () => {
    const handlers = createModelsHandlers(() => [MODEL], sources());

    await expect(
      handlers.getCard({ modelId: 'chat-3b' }),
    ).resolves.toMatchObject({
      ok: true,
      data: { modelId: 'chat-3b', config: { numLayers: 28 }, offline: false },
    });
  });

  it.each([
    [undefined],
    [{}],
    [{ modelId: '' }],
    [{ modelId: 'chat-3b', x: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    const handlers = createModelsHandlers(() => [MODEL], sources());
    await expect(handlers.getCard(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it('없는 모델은 MODEL_NOT_FOUND', async () => {
    const handlers = createModelsHandlers(() => [MODEL], sources());
    await expect(handlers.getCard({ modelId: 'none' })).resolves.toMatchObject({
      ok: false,
      code: 'MODEL_NOT_FOUND',
    });
  });

  it('한도 초과이고 캐시가 없으면 UPSTREAM_RATE_LIMITED', async () => {
    const handlers = createModelsHandlers(
      () => [{ ...MODEL, hfRepoId: 'owner/repo' }],
      sources({
        fetchHfCard: vi.fn(async () => {
          throw new HfHubError('UPSTREAM_RATE_LIMITED', 'x');
        }),
      }),
    );
    await expect(
      handlers.getCard({ modelId: 'chat-3b' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'UPSTREAM_RATE_LIMITED',
    });
  });

  it('그 밖의 실패는 INTERNAL_ERROR', async () => {
    const handlers = createModelsHandlers(
      () => [{ ...MODEL, hfRepoId: 'owner/repo' }],
      sources({
        fetchHfCard: vi.fn(async () => {
          throw new Error('boom');
        }),
      }),
    );
    await expect(
      handlers.getCard({ modelId: 'chat-3b' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('후보 넓히기 hf: 모델 (F1-3 후속)', () => {
  const HF: SeedModel = {
    ...MODEL,
    id: 'hf:bartowski/Tiny-1B-GGUF',
    name: 'Tiny-1B (bartowski)',
    hfRepoId: 'Org/Tiny-1B',
    languages: [],
    purposes: [],
    variants: [
      {
        quantization: 'Q8_0',
        fileSizeBytes: 1_300_000_000,
        ollamaTag: 'hf.co/bartowski/Tiny-1B-GGUF:Q8_0',
      },
    ],
  };

  function sources(): ModelCardSources {
    return {
      cache: { read: vi.fn(async () => null), write: vi.fn(async () => {}) },
      fetchHfCard: vi.fn(async () => ({
        architecture: 'TinyForCausalLM',
        readme: '# Tiny',
      })),
      listOllamaModels: vi.fn(async () => [
        { name: 'hf.co/bartowski/Tiny-1B-GGUF:Q8_0' },
      ]),
      showOllamaModel: vi.fn(async () => null),
    };
  }

  it('models:get은 기준 데이터에 없는 hf: id를 조회해 상세를 돌려준다', async () => {
    const lookup = vi.fn(async () => HF);
    const handlers = createModelsHandlers(() => [MODEL], undefined, lookup);

    await expect(
      handlers.get({ modelId: 'hf:bartowski/Tiny-1B-GGUF' }),
    ).resolves.toEqual({
      ok: true,
      data: {
        id: 'hf:bartowski/Tiny-1B-GGUF',
        name: 'Tiny-1B (bartowski)',
        paramsB: 3,
        languages: [],
        purposes: [],
        maxContext: 8192,
        license: 'MIT',
        hfRepoId: 'Org/Tiny-1B',
        variants: HF.variants,
      },
    });
    expect(lookup).toHaveBeenCalledWith('hf:bartowski/Tiny-1B-GGUF');
  });

  it('기준 데이터 id나 hf:가 아닌 id는 조회하지 않는다', async () => {
    const lookup = vi.fn(async () => HF);
    const handlers = createModelsHandlers(() => [MODEL], undefined, lookup);

    await handlers.get({ modelId: 'chat-3b' });
    await expect(handlers.get({ modelId: 'nope' })).resolves.toMatchObject({
      ok: false,
      code: 'MODEL_NOT_FOUND',
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('조회 결과가 없으면 MODEL_NOT_FOUND', async () => {
    const handlers = createModelsHandlers(
      () => [MODEL],
      undefined,
      async () => null,
    );
    await expect(handlers.get({ modelId: 'hf:a/b' })).resolves.toMatchObject({
      ok: false,
      code: 'MODEL_NOT_FOUND',
    });
  });

  it.each([
    [429, 'UPSTREAM_RATE_LIMITED'],
    [null, 'NETWORK_UNAVAILABLE'],
    [500, 'NETWORK_UNAVAILABLE'],
  ])('Hugging Face 실패(%s)는 %s', async (status, code) => {
    const handlers = createModelsHandlers(
      () => [MODEL],
      sources(),
      async () => {
        throw new HfSearchError('x', { status });
      },
    );

    await expect(handlers.get({ modelId: 'hf:a/b' })).resolves.toMatchObject({
      ok: false,
      code,
    });
    await expect(
      handlers.getCard({ modelId: 'hf:a/b' }),
    ).resolves.toMatchObject({ ok: false, code });
  });

  it('카드는 원본 모델 저장소의 README와 설치된 hf.co 태그의 Ollama 정보를 쓴다', async () => {
    const src = sources();
    const handlers = createModelsHandlers(
      () => [MODEL],
      src,
      async () => HF,
    );

    await expect(
      handlers.getCard({ modelId: 'hf:bartowski/Tiny-1B-GGUF' }),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        modelId: 'hf:bartowski/Tiny-1B-GGUF',
        hfRepoId: 'Org/Tiny-1B',
        hfUrl: 'https://huggingface.co/Org/Tiny-1B',
        readme: '# Tiny',
        config: { architecture: 'TinyForCausalLM' },
      },
    });
    expect(src.fetchHfCard).toHaveBeenCalledWith('Org/Tiny-1B');
    expect(src.showOllamaModel).toHaveBeenCalledWith(
      'hf.co/bartowski/Tiny-1B-GGUF:Q8_0',
    );
  });
});
