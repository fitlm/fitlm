import { describe, expect, it, vi } from 'vitest';
import { HfHubError, type HfModelCardInfo } from '../adapters/hf-hub';
import type {
  ModelCardCache,
  ModelCardCacheEntry,
} from '../adapters/model-card-cache';
import { OllamaError, type OllamaShowResult } from '../adapters/ollama';
import { UpstreamError } from '../adapters/upstream-error';
import type { SeedModel } from '../seed/models';
import {
  getModelCard,
  MODEL_CARD_CACHE_TTL_MS,
  parseModelfileParameters,
  truncateUtf8,
  type ModelCardDeps,
} from './model-card';

const NOW = new Date('2026-12-12T00:00:00.000Z');

const MODEL: SeedModel = {
  id: 'qwen3-8b',
  name: 'Qwen3 8B',
  hfRepoId: 'Qwen/Qwen3-8B',
  paramsB: 8.2,
  languages: ['en'],
  purposes: ['general'],
  maxContext: 40960,
  license: 'apache-2.0',
  numLayers: 36,
  numKvHeads: 8,
  headDim: 128,
  arenaNames: [],
  variants: [
    { quantization: 'Q4_K_M', fileSizeBytes: 1, ollamaTag: 'qwen3:8b-q4_K_M' },
    { quantization: 'Q8_0', fileSizeBytes: 2, ollamaTag: 'qwen3:8b-q8_0' },
  ],
};

const SHOW: OllamaShowResult = {
  parameterSize: '8.2B',
  quantization: 'Q8_0',
  template: '{{ .Prompt }}',
  parameters: 'temperature 0.6',
  contextLength: 40960,
};

function entry(overrides: Partial<ModelCardCacheEntry> = {}) {
  return {
    version: 1 as const,
    hfRepoId: 'Qwen/Qwen3-8B',
    architecture: 'Qwen3ForCausalLM',
    readme: '# 캐시',
    fetchedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function memoryCache(initial?: ModelCardCacheEntry) {
  const store = new Map<string, ModelCardCacheEntry>();
  if (initial) store.set(MODEL.id, initial);
  const cache: ModelCardCache = {
    read: vi.fn(async (id: string) => store.get(id) ?? null),
    write: vi.fn(async (id: string, value: ModelCardCacheEntry) => {
      store.set(id, value);
    }),
  };
  return { cache, store };
}

function deps(overrides: Partial<ModelCardDeps> = {}): ModelCardDeps {
  return {
    models: [MODEL],
    cache: memoryCache().cache,
    fetchHfCard: vi.fn(
      async (): Promise<HfModelCardInfo> => ({
        architecture: 'Qwen3ForCausalLM',
        readme: '# 새로 받음',
      }),
    ),
    listOllamaModels: vi.fn(async () => []),
    showOllamaModel: vi.fn(async () => SHOW),
    now: () => NOW,
    warn: vi.fn(),
    ...overrides,
  };
}

describe('getModelCard', () => {
  it('없는 modelId면 null', async () => {
    await expect(getModelCard(deps(), 'nothing')).resolves.toBeNull();
  });

  it('캐시가 없으면 Hugging Face에서 받아 캐시에 쓰고 기준 데이터와 합친다', async () => {
    const { cache, store } = memoryCache();
    const d = deps({ cache });

    const card = await getModelCard(d, MODEL.id);

    expect(card).toEqual({
      modelId: 'qwen3-8b',
      hfRepoId: 'Qwen/Qwen3-8B',
      hfUrl: 'https://huggingface.co/Qwen/Qwen3-8B',
      readme: '# 새로 받음',
      config: {
        paramsB: 8.2,
        architecture: 'Qwen3ForCausalLM',
        numLayers: 36,
        numKvHeads: 8,
        headDim: 128,
        maxContext: 40960,
        license: 'apache-2.0',
      },
      ollama: null,
      fetchedAt: NOW.toISOString(),
      offline: false,
    });
    expect(d.fetchHfCard).toHaveBeenCalledWith('Qwen/Qwen3-8B');
    expect(store.get(MODEL.id)).toMatchObject({ readme: '# 새로 받음' });
  });

  it('7일이 안 된 캐시는 다시 받지 않는다', async () => {
    const d = deps({ cache: memoryCache(entry()).cache });

    const card = await getModelCard(d, MODEL.id);

    expect(d.fetchHfCard).not.toHaveBeenCalled();
    expect(card).toMatchObject({
      readme: '# 캐시',
      fetchedAt: '2026-12-10T00:00:00.000Z',
      offline: false,
    });
  });

  it.each([
    [
      '7일이 지난 캐시',
      new Date(NOW.getTime() - MODEL_CARD_CACHE_TTL_MS).toISOString(),
    ],
    ['미래 시각의 캐시', '2027-01-01T00:00:00.000Z'],
  ])('%s는 다시 받는다', async (_name, fetchedAt) => {
    const d = deps({ cache: memoryCache(entry({ fetchedAt })).cache });

    const card = await getModelCard(d, MODEL.id);

    expect(d.fetchHfCard).toHaveBeenCalledOnce();
    expect(card?.readme).toBe('# 새로 받음');
  });

  it('기준 데이터의 저장소가 바뀌었으면 예전 캐시는 쓰지 않는다', async () => {
    const d = deps({
      cache: memoryCache(entry({ hfRepoId: 'Old/Repo' })).cache,
    });

    await getModelCard(d, MODEL.id);

    expect(d.fetchHfCard).toHaveBeenCalledOnce();
  });

  it.each(['NETWORK_UNAVAILABLE', 'UPSTREAM_RATE_LIMITED'] as const)(
    '%s이면 오래된 캐시를 offline으로 돌려준다',
    async (code) => {
      const d = deps({
        cache: memoryCache(entry({ fetchedAt: '2026-11-01T00:00:00.000Z' }))
          .cache,
        fetchHfCard: vi.fn(async () => {
          throw new HfHubError(code, 'x');
        }),
      });

      await expect(getModelCard(d, MODEL.id)).resolves.toMatchObject({
        readme: '# 캐시',
        fetchedAt: '2026-11-01T00:00:00.000Z',
        offline: true,
      });
    },
  );

  it('오프라인이고 캐시도 없으면 기준 데이터만 채운다(오류 아님)', async () => {
    const d = deps({
      fetchHfCard: vi.fn(async () => {
        throw new HfHubError('NETWORK_UNAVAILABLE', 'x');
      }),
    });

    await expect(getModelCard(d, MODEL.id)).resolves.toMatchObject({
      readme: null,
      config: { architecture: null, numLayers: 36 },
      fetchedAt: null,
      offline: true,
    });
  });

  it('한도 초과인데 캐시가 없으면 UPSTREAM_RATE_LIMITED를 던진다', async () => {
    const d = deps({
      fetchHfCard: vi.fn(async () => {
        throw new HfHubError('UPSTREAM_RATE_LIMITED', 'x');
      }),
    });

    const error = await getModelCard(d, MODEL.id).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ code: 'UPSTREAM_RATE_LIMITED' });
  });

  it('예상하지 못한 오류는 그대로 던진다', async () => {
    const d = deps({
      fetchHfCard: vi.fn(async () => {
        throw new HfHubError('VALIDATION_ERROR', '잘못된 저장소');
      }),
    });

    await expect(getModelCard(d, MODEL.id)).rejects.toBeInstanceOf(HfHubError);
  });

  it('캐시를 쓰지 못해도 받은 카드를 돌려준다', async () => {
    const { cache } = memoryCache();
    vi.mocked(cache.write).mockRejectedValue(new Error('EACCES'));
    const d = deps({ cache });

    await expect(getModelCard(d, MODEL.id)).resolves.toMatchObject({
      readme: '# 새로 받음',
      offline: false,
    });
    expect(d.warn).toHaveBeenCalledOnce();
  });

  it('README는 200KB에서 자른다', async () => {
    const d = deps({
      fetchHfCard: vi.fn(async () => ({
        architecture: null,
        readme: 'a'.repeat(300 * 1024),
      })),
    });

    const card = await getModelCard(d, MODEL.id);

    expect(card?.readme).toHaveLength(200 * 1024);
  });

  it('hfRepoId가 없으면 요청하지 않고 기준 데이터만 채운다', async () => {
    const d = deps({ models: [{ ...MODEL, hfRepoId: null }] });

    await expect(getModelCard(d, MODEL.id)).resolves.toMatchObject({
      hfUrl: null,
      readme: null,
      offline: false,
    });
    expect(d.fetchHfCard).not.toHaveBeenCalled();
  });

  describe('Ollama 정보', () => {
    it('기준 데이터 순서에서 처음 설치된 태그를 대소문자와 상관없이 찾는다', async () => {
      const d = deps({
        listOllamaModels: vi.fn(async () => [
          { name: 'other:1b' },
          { name: 'Qwen3:8B-Q8_0' },
        ]),
      });

      const card = await getModelCard(d, MODEL.id);

      expect(d.showOllamaModel).toHaveBeenCalledWith('Qwen3:8B-Q8_0');
      expect(card?.ollama).toEqual({
        ollamaTag: 'Qwen3:8B-Q8_0',
        parameterSize: '8.2B',
        quantization: 'Q8_0',
        template: '{{ .Prompt }}',
        defaultOptions: { temperature: 0.6 },
      });
    });

    it('태그를 생략한 이름은 :latest와 같게 본다', async () => {
      const d = deps({
        models: [
          {
            ...MODEL,
            variants: [
              { quantization: 'Q4_K_M', fileSizeBytes: 1, ollamaTag: 'phi4' },
            ],
          },
        ],
        listOllamaModels: vi.fn(async () => [{ name: 'phi4:latest' }]),
      });

      const card = await getModelCard(d, MODEL.id);

      expect(card?.ollama?.ollamaTag).toBe('phi4:latest');
    });

    it('설치되지 않았거나 Ollama 태그가 없으면 null이고 /api/show를 부르지 않는다', async () => {
      const notInstalled = deps();
      expect((await getModelCard(notInstalled, MODEL.id))?.ollama).toBeNull();
      expect(notInstalled.showOllamaModel).not.toHaveBeenCalled();

      const noTag = deps({
        models: [
          {
            ...MODEL,
            variants: [
              { quantization: 'Q4_K_M', fileSizeBytes: 1, ollamaTag: null },
            ],
          },
        ],
      });
      expect((await getModelCard(noTag, MODEL.id))?.ollama).toBeNull();
      expect(noTag.listOllamaModels).not.toHaveBeenCalled();
    });

    it('Ollama가 꺼져 있거나 그 사이 지워졌으면 ollama만 null', async () => {
      const off = deps({
        listOllamaModels: vi.fn(async () => {
          throw new OllamaError('OLLAMA_UNAVAILABLE', 'x');
        }),
      });
      await expect(getModelCard(off, MODEL.id)).resolves.toMatchObject({
        ollama: null,
        readme: '# 새로 받음',
      });
      expect(off.warn).toHaveBeenCalledOnce();

      const removed = deps({
        listOllamaModels: vi.fn(async () => [{ name: 'qwen3:8b-q4_K_M' }]),
        showOllamaModel: vi.fn(async () => null),
      });
      expect((await getModelCard(removed, MODEL.id))?.ollama).toBeNull();
    });
  });
});

describe('parseModelfileParameters', () => {
  it('숫자는 number, 따옴표 문자열은 풀고, 같은 이름은 배열로 모은다', () => {
    expect(
      parseModelfileParameters(
        [
          'num_ctx                        4096',
          'stop                           "<|im_start|>"',
          'stop                           "<|im_end|>"',
          'temperature                    0.6',
          'mirostat_eta 1e-3',
          'stop "x"',
        ].join('\n'),
      ),
    ).toEqual({
      num_ctx: 4096,
      stop: ['<|im_start|>', '<|im_end|>', 'x'],
      temperature: 0.6,
      mirostat_eta: 0.001,
    });
  });

  it('빈 값·빈 줄·짝이 맞지 않는 따옴표·__proto__를 견딘다', () => {
    const result = parseModelfileParameters(
      '\n  \nstop "unterminated\n__proto__ 1\nflag\n',
    );

    expect(result).toEqual({ stop: '"unterminated' });
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(parseModelfileParameters(null)).toEqual({});
  });
});

describe('truncateUtf8', () => {
  it('한계 안이면 그대로, 넘으면 글자 중간에서 끊지 않는다', () => {
    expect(truncateUtf8('가나다', 9)).toBe('가나다');
    // '가'는 3바이트라 7바이트에서 자르면 두 글자만 남는다.
    expect(truncateUtf8('가나다', 7)).toBe('가나');
  });
});
