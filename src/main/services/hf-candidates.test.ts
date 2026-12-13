import { describe, expect, it } from 'vitest';
import type {
  HfCandidateCache,
  HfRepoCacheEntry,
  HfRepoSummary,
  HfSearchCacheEntry,
} from '../adapters/hf-candidate-cache';
import {
  HfSearchError,
  type HfModelSearch,
  type HfTreeEntry,
} from '../adapters/hf-search';
import type { SeedModel } from '../seed/models';
import {
  buildRepoSpec,
  buildSearches,
  expandWithHf,
  hfRepoIdOf,
  isPlausibleSize,
  lookupHfFileSize,
  lookupHfModel,
  parseHfTag,
  type HfLookupDeps,
  HF_MAX_CANDIDATES,
  readArchitecture,
  readQuantizationSizes,
  readRepoSummary,
  selectRepos,
  TRUSTED_GGUF_AUTHORS,
  type HfExpandDeps,
} from './hf-candidates';

// 2026-12-12 실제 검색 응답에서 필요한 필드만 남긴 모양
function rawRepo(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    downloads: 1000,
    gated: false,
    private: false,
    tags: ['gguf', 'text-generation'],
    cardData: {
      base_model: `base/${id.split('/')[1]?.replace(/-GGUF$/, '')}`,
      license: 'apache-2.0',
    },
    gguf: { total: 7_615_616_512, context_length: 32768 },
    ...overrides,
  };
}

function summary(overrides: Partial<HfRepoSummary> = {}): HfRepoSummary {
  return {
    repoId: 'bartowski/Model-7B-GGUF',
    downloads: 1000,
    baseModel: 'base/Model-7B',
    license: 'apache-2.0',
    languages: null,
    paramCount: 7_615_616_512,
    contextLength: 32768,
    rejected: null,
    ...overrides,
  };
}

const CONFIG = {
  num_hidden_layers: 28,
  num_attention_heads: 28,
  num_key_value_heads: 4,
  hidden_size: 3584,
  max_position_embeddings: 32768,
};

const TREE: HfTreeEntry[] = [
  { type: 'file', path: 'README.md', size: 10 },
  { type: 'file', path: 'Model-7B-Q2_K.gguf', size: 3_000_000_000 },
  { type: 'file', path: 'Model-7B-Q4_K_M.gguf', size: 4_683_074_240 },
  { type: 'file', path: 'Model-7B-Q8_0.gguf', size: 8_098_525_888 },
];

const CATALOG = [
  { id: 'qwen3-8b', hfRepoId: 'Qwen/Qwen3-8B' },
] as unknown as SeedModel[];

describe('buildSearches', () => {
  it('믿을 만한 배포자마다 검색하고, 코딩이면 coder로 찾는다', () => {
    expect(buildSearches('coding')).toEqual(
      TRUSTED_GGUF_AUTHORS.map((author) => ({
        author,
        search: 'coder',
        limit: 10,
      })),
    );
    expect(buildSearches('general').every((q) => q.search === null)).toBe(true);
  });
});

describe('readRepoSummary', () => {
  it('검색 결과에서 원본 모델·라이선스·언어·파라미터 수·최대 문맥을 읽는다', () => {
    expect(
      readRepoSummary(
        rawRepo('unsloth/Coder-30B-GGUF', {
          cardData: {
            base_model: ['Org/Coder-30B'],
            license: 'other',
            license_name: 'custom-license',
            language: ['EN', 'ko', 'ko'],
          },
        }),
      ),
    ).toEqual({
      repoId: 'unsloth/Coder-30B-GGUF',
      downloads: 1000,
      baseModel: 'Org/Coder-30B',
      license: 'custom-license',
      languages: ['en', 'ko'],
      paramCount: 7_615_616_512,
      contextLength: 32768,
      rejected: null,
    });
  });

  it('언어가 문자열 하나여도 읽고, 없으면 null(모름)', () => {
    expect(
      readRepoSummary(
        rawRepo('a/b-GGUF', {
          cardData: { base_model: 'x/y', license: 'mit', language: 'ja' },
        }),
      )?.languages,
    ).toEqual(['ja']);
    expect(readRepoSummary(rawRepo('a/b-GGUF'))?.languages).toBeNull();
  });

  it.each([
    ['gated', { gated: 'auto' }],
    ['private', { private: true }],
    ['no-license', { cardData: { base_model: 'x/y' } }],
    ['no-base-model', { cardData: { license: 'mit' } }],
    ['excluded-name', { id: 'bartowski/huihui-ai_Qwen3-abliterated-GGUF' }],
    ['excluded-name', { tags: ['gguf', 'uncensored'] }],
  ])('%s이면 rejected', (reason, overrides) => {
    expect(readRepoSummary(rawRepo('a/b-GGUF', overrides))?.rejected).toBe(
      reason,
    );
  });

  it('id가 없으면 null', () => {
    expect(readRepoSummary({ downloads: 1 })).toBeNull();
    expect(readRepoSummary('x')).toBeNull();
  });
});

describe('selectRepos', () => {
  const request = { language: 'ko', contextLength: 8192 };

  it('기준 데이터에 있는 원본 모델과 거른 저장소는 뺀다', () => {
    const picked = selectRepos(
      [
        summary({ repoId: 'a/Qwen3-8B-GGUF', baseModel: 'qwen/qwen3-8b' }),
        summary({ repoId: 'a/x-GGUF', rejected: 'gated' }),
        summary({ repoId: 'a/ok-GGUF', baseModel: 'base/ok' }),
      ],
      request,
      CATALOG,
    );

    expect(picked.map((s) => s.repoId)).toEqual(['a/ok-GGUF']);
  });

  it('언어 정보가 있는데 요청 언어가 없으면 빼고, 정보가 없으면 남긴다', () => {
    const picked = selectRepos(
      [
        summary({ repoId: 'a/en-GGUF', baseModel: 'b/en', languages: ['en'] }),
        summary({ repoId: 'a/ko-GGUF', baseModel: 'b/ko', languages: ['ko'] }),
        summary({
          repoId: 'a/unknown-GGUF',
          baseModel: 'b/u',
          languages: null,
        }),
      ],
      request,
      CATALOG,
    );

    expect(picked.map((s) => s.repoId).sort()).toEqual([
      'a/ko-GGUF',
      'a/unknown-GGUF',
    ]);
    // 언어를 고르지 않았으면 언어로 거르지 않는다
    expect(
      selectRepos(
        [summary({ languages: ['en'] })],
        { language: null, contextLength: 8192 },
        CATALOG,
      ),
    ).toHaveLength(1);
  });

  it('최대 문맥이 요청보다 짧으면 뺀다(모르면 남긴다)', () => {
    expect(
      selectRepos(
        [
          summary({
            repoId: 'a/short-GGUF',
            baseModel: 'b/s',
            contextLength: 4096,
          }),
          summary({
            repoId: 'a/null-GGUF',
            baseModel: 'b/n',
            contextLength: null,
          }),
        ],
        request,
        CATALOG,
      ).map((s) => s.repoId),
    ).toEqual(['a/null-GGUF']);
  });

  it('같은 원본 모델은 다운로드가 많은 저장소 하나만, 다운로드 순으로 최대 20개', () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      summary({ repoId: `a/m${i}-GGUF`, baseModel: `b/m${i}`, downloads: i }),
    );
    const picked = selectRepos(
      [
        summary({ repoId: 'lm/Same-GGUF', baseModel: 'B/Same', downloads: 5 }),
        summary({
          repoId: 'bart/Same-GGUF',
          baseModel: 'b/same',
          downloads: 900,
        }),
        ...many,
      ],
      request,
      CATALOG,
    );

    expect(picked).toHaveLength(HF_MAX_CANDIDATES);
    expect(picked[0]?.repoId).toBe('bart/Same-GGUF');
    expect(picked.some((s) => s.repoId === 'lm/Same-GGUF')).toBe(false);
  });
});

describe('readQuantizationSizes', () => {
  it('추천에 쓸 양자화만, 분할 파일은 합친다', () => {
    expect(
      readQuantizationSizes([
        ...TREE,
        { type: 'file', path: 'Q6_K/M-Q6_K-00001-of-00002.gguf', size: 3 },
        { type: 'file', path: 'Q6_K/M-Q6_K-00002-of-00002.gguf', size: 4 },
      ]),
    ).toEqual([
      { quantization: 'Q4_K_M', fileSizeBytes: 4_683_074_240 },
      { quantization: 'Q6_K', fileSizeBytes: 7 },
      { quantization: 'Q8_0', fileSizeBytes: 8_098_525_888 },
    ]);
  });

  it('비전 인코더는 보지 않고, 같은 양자화 묶음이 여럿이면 그 양자화는 뺀다', () => {
    expect(
      readQuantizationSizes([
        { type: 'file', path: 'mmproj-M-Q8_0.gguf', size: 100 },
        { type: 'file', path: 'M-Q8_0.gguf', size: 200 },
        { type: 'file', path: 'M-Q4_K_M.gguf', size: 1 },
        { type: 'file', path: 'alt/M-Q4_K_M.gguf', size: 2 },
        { type: 'directory', path: 'x-Q5_K_M.gguf', size: 0 },
      ]),
    ).toEqual([{ quantization: 'Q8_0', fileSizeBytes: 200 }]);
  });

  it('Q4_K_M을 Q4_K_S로 착각하지 않는다', () => {
    expect(
      readQuantizationSizes([
        { type: 'file', path: 'M-Q4_K_S.gguf', size: 1 },
        { type: 'file', path: 'M.q4_k_m.gguf', size: 2 },
      ]),
    ).toEqual([{ quantization: 'Q4_K_M', fileSizeBytes: 2 }]);
  });
});

describe('readArchitecture', () => {
  it('GQA 모델 값을 읽는다', () => {
    expect(readArchitecture(CONFIG)).toEqual({
      numLayers: 28,
      numKvHeads: 4,
      headDim: 128,
      maxContext: 32768,
    });
  });

  it('멀티모달은 text_config를, num_layers·head_dim도 읽는다', () => {
    expect(
      readArchitecture({
        text_config: {
          num_layers: 30,
          num_attention_heads: 8,
          head_dim: 256,
        },
      }),
    ).toEqual({ numLayers: 30, numKvHeads: 8, headDim: 256, maxContext: null });
  });

  it('객체가 아니면 모두 null', () => {
    expect(readArchitecture(null)).toEqual({
      numLayers: null,
      numKvHeads: null,
      headDim: null,
      maxContext: null,
    });
  });
});

describe('buildRepoSpec', () => {
  it('판정 값을 모두 채우고 hf.co 태그를 만든다', () => {
    const { spec, reason } = buildRepoSpec(
      summary({ languages: ['ko'] }),
      TREE,
      CONFIG,
    );

    expect(reason).toBeNull();
    expect(spec).toEqual({
      repoId: 'bartowski/Model-7B-GGUF',
      name: 'Model-7B (bartowski)',
      baseModel: 'base/Model-7B',
      paramsB: 7.6,
      languages: ['ko'],
      maxContext: 32768,
      license: 'apache-2.0',
      numLayers: 28,
      numKvHeads: 4,
      headDim: 128,
      variants: [
        {
          quantization: 'Q4_K_M',
          fileSizeBytes: 4_683_074_240,
          ollamaTag: 'hf.co/bartowski/Model-7B-GGUF:Q4_K_M',
        },
        {
          quantization: 'Q8_0',
          fileSizeBytes: 8_098_525_888,
          ollamaTag: 'hf.co/bartowski/Model-7B-GGUF:Q8_0',
        },
      ],
    });
  });

  it('검색 결과에 최대 문맥이 없으면 config 값을 쓴다', () => {
    expect(
      buildRepoSpec(summary({ contextLength: null }), TREE, CONFIG).spec
        ?.maxContext,
    ).toBe(32768);
  });

  it('하나라도 없으면 spec 없이 이유를 남긴다', () => {
    // 승인이 필요한 원본 모델은 config.json을 못 받는다(null)
    expect(buildRepoSpec(summary(), TREE, null)).toEqual({
      spec: null,
      reason: '없음: config.json, numLayers, numKvHeads, headDim',
    });
    expect(
      buildRepoSpec(summary({ paramCount: null }), [], CONFIG).reason,
    ).toBe('없음: paramCount, variants');
  });
});

// --- expandWithHf ---

function memoryCache() {
  const searches = new Map<string, HfSearchCacheEntry>();
  const repos = new Map<string, HfRepoCacheEntry>();
  const cache: HfCandidateCache = {
    readSearch: async (key) => searches.get(key) ?? null,
    writeSearch: async (key, entry) => {
      searches.set(key, entry);
    },
    readRepo: async (id) => repos.get(id) ?? null,
    writeRepo: async (id, entry) => {
      repos.set(id, entry);
    },
  };
  return { cache, searches, repos };
}

const NOW = new Date('2026-12-12T12:00:00.000Z');
const REQUEST = { purpose: 'general', language: 'ko', contextLength: 8192 };

function setup(
  overrides: {
    search?: (q: HfModelSearch, signal?: AbortSignal) => Promise<unknown[]>;
    listFiles?: (repo: string) => Promise<HfTreeEntry[]>;
    getConfig?: (repo: string) => Promise<unknown>;
    timeoutMs?: number;
  } = {},
) {
  const calls = { search: 0, listFiles: 0, getConfig: 0 };
  const store = memoryCache();
  const deps: HfExpandDeps = {
    client: {
      searchModels: async (q, signal) => {
        calls.search += 1;
        if (overrides.search) return overrides.search(q, signal);
        return q.author === 'bartowski'
          ? [rawRepo('bartowski/Model-7B-GGUF')]
          : [];
      },
      listFiles: async (repo) => {
        calls.listFiles += 1;
        return overrides.listFiles ? overrides.listFiles(repo) : TREE;
      },
      getConfig: async (repo) => {
        calls.getConfig += 1;
        return overrides.getConfig ? overrides.getConfig(repo) : CONFIG;
      },
    },
    cache: store.cache,
    catalog: CATALOG,
    now: () => NOW,
    timeoutMs: overrides.timeoutMs ?? 1000,
  };
  return { deps, calls, ...store };
}

describe('expandWithHf', () => {
  it('찾은 저장소를 기준 데이터 모양(hf: id, 요청 목적, 모르는 언어 [])으로 돌려준다', async () => {
    const { deps, calls } = setup();

    const models = await expandWithHf(deps, REQUEST);

    expect(models).toEqual([
      expect.objectContaining({
        id: 'hf:bartowski/Model-7B-GGUF',
        hfRepoId: 'base/Model-7B',
        purposes: ['general'],
        languages: [],
        arenaNames: [],
      }),
    ]);
    expect(calls).toEqual({
      search: TRUSTED_GGUF_AUTHORS.length,
      listFiles: 1,
      getConfig: 1,
    });
  });

  it('기간 안의 캐시가 있으면 다시 받지 않는다', async () => {
    const { deps, calls } = setup();
    await expandWithHf(deps, REQUEST);

    const again = await expandWithHf(deps, REQUEST);

    expect(again).toHaveLength(1);
    expect(calls).toEqual({
      search: TRUSTED_GGUF_AUTHORS.length,
      listFiles: 1,
      getConfig: 1,
    });
  });

  it('검색 1일, 저장소 7일이 지나면 다시 받는다', async () => {
    const { deps, calls, searches, repos } = setup();
    await expandWithHf(deps, REQUEST);
    const day = '2026-12-11T11:59:59.000Z';
    for (const [k, v] of searches) searches.set(k, { ...v, fetchedAt: day });
    await expandWithHf(deps, REQUEST);
    expect(calls.search).toBe(TRUSTED_GGUF_AUTHORS.length * 2);
    expect(calls.listFiles).toBe(1);

    for (const [k, v] of repos) {
      repos.set(k, { ...v, fetchedAt: '2026-12-05T11:59:59.000Z' });
    }
    await expandWithHf(deps, REQUEST);
    expect(calls.listFiles).toBe(2);
  });

  it('판정 값을 채울 수 없는 저장소는 빼고 그 결과도 캐시한다', async () => {
    const { deps, calls, repos } = setup({ getConfig: async () => null });

    expect(await expandWithHf(deps, REQUEST)).toEqual([]);
    await expandWithHf(deps, REQUEST);

    expect(calls.getConfig).toBe(1);
    expect([...repos.values()][0]).toMatchObject({
      spec: null,
      reason: expect.stringContaining('config.json'),
    });
  });

  it('네트워크 실패는 캐시하지 않고, 한 배포자 검색 실패는 나머지로 계속한다', async () => {
    const { deps, repos } = setup({
      search: async (q) => {
        if (q.author === 'unsloth') throw new Error('429');
        return q.author === 'bartowski'
          ? [rawRepo('bartowski/Model-7B-GGUF')]
          : [];
      },
      listFiles: async () => {
        throw new Error('끊김');
      },
    });

    expect(await expandWithHf(deps, REQUEST)).toEqual([]);
    expect(repos.size).toBe(0);
  });

  it('시간 제한을 넘으면 그때까지 받은 후보만 돌려준다', async () => {
    const { deps } = setup({
      timeoutMs: 50,
      search: async (q) => {
        if (q.author === 'bartowski') {
          return [
            rawRepo('bartowski/Fast-GGUF', {
              cardData: { base_model: 'b/fast', license: 'mit' },
            }),
            rawRepo('bartowski/Slow-GGUF', {
              downloads: 1,
              cardData: { base_model: 'b/slow', license: 'mit' },
            }),
          ];
        }
        return [];
      },
      listFiles: (repo) =>
        repo.includes('Slow')
          ? new Promise(() => {}) // 끝나지 않는다
          : Promise.resolve(TREE),
    });

    const models = await expandWithHf(deps, REQUEST);

    expect(models.map((m) => m.id)).toEqual(['hf:bartowski/Fast-GGUF']);
  });

  it('언어 정보가 요청과 다르면 빼고, 판정 최대 문맥이 짧아도 뺀다', async () => {
    const { deps } = setup({
      search: async (q) =>
        q.author === 'bartowski'
          ? [
              rawRepo('bartowski/En-GGUF', {
                cardData: {
                  base_model: 'b/en',
                  license: 'mit',
                  language: ['en'],
                },
              }),
              rawRepo('bartowski/Short-GGUF', {
                gguf: { total: 1e9 },
                cardData: { base_model: 'b/short', license: 'mit' },
              }),
            ]
          : [],
      getConfig: async (repo) =>
        repo === 'b/short'
          ? { ...CONFIG, max_position_embeddings: 4096 }
          : CONFIG,
    });

    expect(await expandWithHf(deps, REQUEST)).toEqual([]);
  });
});

describe('본체가 아닌 GGUF와 크기 확인 (2026-12-12 실측 회귀)', () => {
  it('초안 모델(eagle3·dflash)이 같은 양자화 이름을 쓰면 그 양자화를 뺀다', () => {
    // ggml-org/gpt-oss-120b-GGUF: Q8_0은 초안 모델뿐이었다
    expect(
      readQuantizationSizes([
        { type: 'file', path: 'eagle3-gpt-oss-120b-BF16.gguf', size: 1.59e9 },
        { type: 'file', path: 'eagle3-gpt-oss-120b-Q8_0.gguf', size: 0.85e9 },
        { type: 'file', path: 'gpt-oss-120b-MXFP4.gguf', size: 63.39e9 },
      ]),
    ).toEqual([]);
    // 본체 Q8_0과 초안 Q8_0이 함께 있으면 Ollama가 어느 것을 받을지 몰라 뺀다
    expect(
      readQuantizationSizes([
        { type: 'file', path: 'M-Q4_K_M.gguf', size: 5e9 },
        { type: 'file', path: 'M-Q8_0.gguf', size: 8e9 },
        { type: 'file', path: 'dflash-M-Q8_0.gguf', size: 0.4e9 },
        { type: 'file', path: 'imatrix_unsloth.gguf', size: 1e7 },
        { type: 'file', path: 'mmproj-Q8_0.gguf', size: 0.56e9 },
      ]),
    ).toEqual([{ quantization: 'Q4_K_M', fileSizeBytes: 5e9 }]);
  });

  it.each([
    // 실측 값: 맞는 크기
    ['Q4_K_M', 0.73e9, 1.2e9, true], // LFM2.5-1.2B
    ['Q8_0', 0.64e9, 0.6e9, true], // Qwen3-0.6B
    ['Q4_K_M', 37.31e9, 56.4e9, true], // Qwen4-35B-A3B
    // 다른 파일을 짚은 크기
    ['Q8_0', 0.85e9, 116.8e9, false], // gpt-oss-120b의 초안 모델
    ['Q8_0', 0.4e9, 7.5e9, false], // Nemotron E4B의 dflash
    ['Q4_K_M', 20e9, 7.6e9, false], // 너무 큼
  ])('%s %d바이트, 파라미터 %d → %s', (quantization, size, params, ok) => {
    expect(isPlausibleSize({ quantization, fileSizeBytes: size }, params)).toBe(
      ok,
    );
  });

  it('모르는 양자화나 파라미터 수가 없으면 쓰지 않는다', () => {
    expect(
      isPlausibleSize({ quantization: 'IQ2_M', fileSizeBytes: 1 }, 1),
    ).toBe(false);
    expect(
      isPlausibleSize({ quantization: 'Q8_0', fileSizeBytes: 1e9 }, null),
    ).toBe(false);
  });

  it('크기가 맞지 않는 양자화만 빼고 spec을 만든다', () => {
    const { spec } = buildRepoSpec(
      summary(),
      [
        { type: 'file', path: 'M-Q4_K_M.gguf', size: 4_683_074_240 },
        { type: 'file', path: 'M-Q8_0.gguf', size: 1_000_000 },
      ],
      CONFIG,
    );
    expect(spec?.variants.map((v) => v.quantization)).toEqual(['Q4_K_M']);
  });
});

describe('hfRepoIdOf·parseHfTag', () => {
  it.each([
    ['hf:bartowski/M-GGUF', 'bartowski/M-GGUF'],
    ['qwen3-8b', null],
    ['hf:', null],
    ['hf:a/b/c', null],
    ['hf:../x', null],
    ['hf:a/..', null],
  ])('%s → %s', (id, repo) => {
    expect(hfRepoIdOf(id)).toBe(repo);
  });

  it('hf.co 태그에서 저장소와 양자화를 꺼낸다', () => {
    expect(parseHfTag(' hf.co/Qwen/Qwen3-0.6B-GGUF:Q8_0 ')).toEqual({
      repoId: 'Qwen/Qwen3-0.6B-GGUF',
      quantization: 'Q8_0',
    });
    expect(parseHfTag('qwen3:8b')).toBeNull();
    expect(parseHfTag('hf.co/a/b')).toBeNull();
    expect(parseHfTag('hf.co/a/b/c:Q8_0')).toBeNull();
  });
});

describe('lookupHfModel', () => {
  function lookupSetup(
    overrides: {
      info?: () => Promise<unknown>;
      listFiles?: () => Promise<HfTreeEntry[]>;
    } = {},
  ) {
    const calls = { info: 0, listFiles: 0, getConfig: 0 };
    const store = memoryCache();
    const deps: HfLookupDeps = {
      client: {
        getModelInfo: async () => {
          calls.info += 1;
          return overrides.info
            ? overrides.info()
            : rawRepo('bartowski/Model-7B-GGUF');
        },
        listFiles: async () => {
          calls.listFiles += 1;
          return overrides.listFiles ? overrides.listFiles() : TREE;
        },
        getConfig: async () => {
          calls.getConfig += 1;
          return CONFIG;
        },
      },
      cache: store.cache,
      now: () => NOW,
    };
    return { deps, calls, ...store };
  }

  const ID = 'hf:bartowski/Model-7B-GGUF';

  it('캐시가 없으면 저장소 하나를 받아 기준 데이터 모양(용도 모름)으로 돌려주고 캐시한다', async () => {
    const { deps, calls, repos } = lookupSetup();

    const model = await lookupHfModel(deps, ID);

    expect(model).toMatchObject({
      id: ID,
      hfRepoId: 'base/Model-7B',
      purposes: [],
      variants: [{ quantization: 'Q4_K_M' }, { quantization: 'Q8_0' }],
    });
    expect(calls).toEqual({ info: 1, listFiles: 1, getConfig: 1 });
    expect(repos.get('bartowski/Model-7B-GGUF')).toMatchObject({ version: 2 });

    await lookupHfModel(deps, ID);
    expect(calls.info).toBe(1);
  });

  it('추천 때 남긴 캐시(7일 안)를 그대로 쓴다', async () => {
    const { deps, calls } = setup();
    await expandWithHf(deps, REQUEST);
    const lookup: HfLookupDeps = {
      client: {
        getModelInfo: async () => {
          throw new Error('부르지 않는다');
        },
        listFiles: deps.client.listFiles,
        getConfig: deps.client.getConfig,
      },
      cache: deps.cache,
      now: () => NOW,
    };

    await expect(lookupHfModel(lookup, ID)).resolves.toMatchObject({ id: ID });
    expect(calls.listFiles).toBe(1);
  });

  it('지난 캐시는 다시 받고, 받지 못하면 지난 값을 쓴다', async () => {
    const { deps, repos } = lookupSetup({
      info: async () => {
        throw new HfSearchError('끊김');
      },
    });
    await expect(lookupHfModel(deps, ID)).rejects.toBeInstanceOf(HfSearchError);

    const ok = lookupSetup();
    await lookupHfModel(ok.deps, ID);
    const stale = { ...ok.repos.get('bartowski/Model-7B-GGUF')! };
    stale.fetchedAt = '2026-12-01T00:00:00.000Z';
    repos.set('bartowski/Model-7B-GGUF', stale);

    await expect(lookupHfModel(deps, ID)).resolves.toMatchObject({ id: ID });
  });

  it('없거나 걸러지는 저장소, hf: 형식이 아닌 id는 null', async () => {
    expect(
      await lookupHfModel(lookupSetup({ info: async () => null }).deps, ID),
    ).toBeNull();
    expect(
      await lookupHfModel(
        lookupSetup({
          info: async () =>
            rawRepo('bartowski/Model-7B-GGUF', { gated: 'auto' }),
        }).deps,
        ID,
      ),
    ).toBeNull();
    const { deps, calls } = lookupSetup();
    expect(await lookupHfModel(deps, 'qwen3-8b')).toBeNull();
    expect(await lookupHfModel(deps, 'hf:../x')).toBeNull();
    expect(calls.info).toBe(0);
  });

  it('hf.co 태그의 파일 크기를 양자화 대소문자 없이 찾고, 실패하면 null', async () => {
    const { deps } = lookupSetup();
    await expect(
      lookupHfFileSize(deps, 'hf.co/bartowski/Model-7B-GGUF:q8_0'),
    ).resolves.toBe(8_098_525_888);
    await expect(
      lookupHfFileSize(deps, 'hf.co/bartowski/Model-7B-GGUF:Q6_K'),
    ).resolves.toBeNull();
    await expect(lookupHfFileSize(deps, 'qwen3:8b')).resolves.toBeNull();

    const failing = lookupSetup({
      info: async () => {
        throw new HfSearchError('끊김');
      },
    });
    await expect(
      lookupHfFileSize(failing.deps, 'hf.co/bartowski/Model-7B-GGUF:Q8_0'),
    ).resolves.toBeNull();
  });
});
