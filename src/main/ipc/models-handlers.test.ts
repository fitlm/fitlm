import { describe, expect, it, vi } from 'vitest';
import { HfHubError } from '../adapters/hf-hub';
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
