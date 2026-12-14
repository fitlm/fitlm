import { describe, expect, it } from 'vitest';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import type { SeedModel } from '../seed/models';
import type { HardwareInput } from '../../shared/ipc';
import {
  buildCandidates,
  buildRecommendInput,
  createRecommendation,
  installedTagKey,
  pickVariant,
  rankByRule,
  type NewRecommendation,
  type RecommendCreateDeps,
  type RecommendRequest,
} from './recommend-create';

const GIB = 1024 ** 3;

function model(
  id: string,
  overrides: Partial<SeedModel> & { sizes?: [string, number][] } = {},
): SeedModel {
  const { sizes = [['Q4_K_M', 4_683_074_240]], ...rest } = overrides;
  return {
    id,
    name: id.toUpperCase(),
    hfRepoId: null,
    paramsB: 7.6,
    languages: ['ko', 'en'],
    purposes: ['coding'],
    maxContext: 32768,
    license: 'Apache-2.0',
    numLayers: 28,
    numKvHeads: 4,
    headDim: 128,
    arenaNames: [],
    variants: sizes.map(([quantization, fileSizeBytes]) => ({
      quantization,
      fileSizeBytes,
      ollamaTag: `${id}:${quantization.toLowerCase()}`,
    })),
    ...rest,
  };
}

const HW: HardwareInput = {
  availableBytes: 16 * GIB,
  bandwidthBytesPerSec: 273_000_000_000,
  memoryType: 'unified',
  ramBytes: 24 * GIB,
  os: 'darwin',
  gpus: [{ name: 'Apple M4 Pro' }],
};

const MODELS: SeedModel[] = [
  // Q8(8.1GB)까지 여유(ok) → 가장 큰 ok 양자화 Q8_0을 고른다
  model('qwen-7b', {
    sizes: [
      ['Q4_K_M', 4_683_074_240],
      ['Q8_0', 8_098_525_888],
    ],
  }),
  // 14GB 하나뿐 → 사용률 약 90% tight
  model('mid-14b', { paramsB: 14.8, sizes: [['Q8_0', 14_000_000_000]] }),
  // 40GB → no, 후보에서 빠진다
  model('big-70b', { paramsB: 70.6, sizes: [['Q4_K_M', 40_000_000_000]] }),
  // 최대 문맥 2048 → 4096 요청에서 빠진다
  model('short-ctx', { maxContext: 2048 }),
  // 목적이 다르다
  model('chat-only', { purposes: ['general'] }),
  // 언어가 다르다
  model('en-only', { languages: ['en'], paramsB: 3 }),
];

const REQUEST: RecommendRequest = {
  purpose: 'coding',
  language: 'ko',
  contextLength: 4096,
  limit: 5,
  hardware: HW,
  problemSummary: null,
  expandCandidates: false,
};

describe('pickVariant', () => {
  it('ok 중 파일이 가장 큰 양자화를 고른다', () => {
    expect(pickVariant(MODELS[0]!, HW, 4096)).toMatchObject({
      modelId: 'qwen-7b',
      quantization: 'Q8_0',
      status: 'ok',
      ollamaTag: 'qwen-7b:q8_0',
    });
  });

  it('ok가 없으면 tight, 모두 no면 null', () => {
    expect(pickVariant(MODELS[1]!, HW, 4096)).toMatchObject({
      status: 'tight',
    });
    expect(pickVariant(MODELS[2]!, HW, 4096)).toBeNull();
  });
});

describe('pickVariant (설치된 양자화)', () => {
  const installed = (...tags: string[]) => new Set(tags.map(installedTagKey));

  it('같은 ok 판정이면 이미 설치된 작은 양자화를 고른다', () => {
    expect(
      pickVariant(MODELS[0]!, HW, 4096, installed('qwen-7b:q4_k_m')),
    ).toMatchObject({
      quantization: 'Q4_K_M',
      status: 'ok',
      ollamaTag: 'qwen-7b:q4_k_m',
    });
  });

  it('설치 태그는 대소문자를 가리지 않는다', () => {
    expect(
      pickVariant(MODELS[0]!, HW, 4096, installed('QWEN-7B:Q4_K_M')),
    ).toMatchObject({ quantization: 'Q4_K_M' });
  });

  it('여러 개가 설치돼 있으면 그중 가장 큰 것', () => {
    expect(
      pickVariant(
        MODELS[0]!,
        HW,
        4096,
        installed('qwen-7b:q4_k_m', 'qwen-7b:q8_0'),
      ),
    ).toMatchObject({ quantization: 'Q8_0' });
  });

  it('설치본이 tight이고 미설치본이 ok면 ok를 고른다', () => {
    // Q4(8GB)는 ok, Q8(14GB)은 16GiB에서 tight
    const twoTier = model('two-tier', {
      sizes: [
        ['Q4_K_M', 8_000_000_000],
        ['Q8_0', 14_000_000_000],
      ],
    });

    expect(
      pickVariant(twoTier, HW, 4096, installed('two-tier:q8_0')),
    ).toMatchObject({ quantization: 'Q4_K_M', status: 'ok' });
  });

  it('다른 모델의 태그나 :latest 생략 표기도 맞게 본다', () => {
    expect(installedTagKey(' Phi4 ')).toBe('phi4:latest');
    expect(installedTagKey('hf.co/owner/repo')).toBe('hf.co/owner/repo:latest');
    expect(
      pickVariant(MODELS[0]!, HW, 4096, installed('other:q4_k_m')),
    ).toMatchObject({ quantization: 'Q8_0' });
  });
});

describe('buildCandidates', () => {
  it('목적·언어·최대 문맥·실행 가능 여부로 거르고 점수를 붙인다', () => {
    const candidates = buildCandidates(
      MODELS,
      REQUEST,
      new Map([['qwen-7b', 1300]]),
    );

    expect(candidates.map((c) => [c.modelId, c.status, c.score])).toEqual([
      ['qwen-7b', 'ok', 1300],
      ['mid-14b', 'tight', null],
    ]);
  });

  it('언어를 생략하면 언어로 거르지 않는다', () => {
    const ids = buildCandidates(
      MODELS,
      { ...REQUEST, language: null },
      new Map(),
    ).map((c) => c.modelId);

    expect(ids).toContain('en-only');
  });
});

describe('rankByRule', () => {
  it('ok 먼저 → 점수 높은 순 → 점수 없으면 paramsB 큰 순', () => {
    const base = buildCandidates(
      MODELS,
      { ...REQUEST, language: null },
      new Map(),
    );
    const withScores = base.map((c) => ({
      ...c,
      score: c.modelId === 'en-only' ? 1200 : null,
    }));

    expect(rankByRule(withScores).map((c) => c.modelId)).toEqual([
      'en-only',
      'qwen-7b',
      'mid-14b',
    ]);
  });
});

describe('buildRecommendInput', () => {
  it('명세의 보내는 정보만 담는다', () => {
    // F3-1 프로필이 붙으면 들어올 수 있는 필드. 타입 밖 값이 섞여도 Gemini로 보내지 않아야 한다.
    const leaky = { ...HW, cpuModel: '비밀 CPU' };
    const parsed = JSON.parse(
      buildRecommendInput(
        { ...REQUEST, hardware: leaky },
        buildCandidates(MODELS, REQUEST, new Map()),
      ),
    );

    expect(JSON.stringify(parsed)).not.toContain('비밀 CPU');
    expect(parsed.hardware).toEqual({
      availableBytes: 16 * GIB,
      memoryType: 'unified',
      ramBytes: 24 * GIB,
      os: 'darwin',
      gpus: ['Apple M4 Pro'],
    });
    expect(parsed.request).toEqual({
      purpose: 'coding',
      language: 'ko',
      contextLength: 4096,
      limit: 5,
      problemSummary: null,
    });
    expect(Object.keys(parsed.candidates[0]).sort()).toEqual([
      'languages',
      'leaderboardScore',
      'modelId',
      'name',
      'paramsB',
      'quantization',
      'requiredBytes',
      'status',
      'usagePct',
    ]);
  });
});

describe('buildRecommendInput: 상담 요약', () => {
  it('챗봇 상담 요약이 있으면 request.problemSummary로 보낸다', () => {
    const summary = '사내 위키 문서를 한국어로 요약하는 챗봇을 만들고 싶다';
    const parsed = JSON.parse(
      buildRecommendInput(
        { ...REQUEST, problemSummary: summary },
        buildCandidates(MODELS, REQUEST, new Map()),
      ),
    );

    expect(parsed.request.problemSummary).toBe(summary);
  });
});

describe('createRecommendation', () => {
  function setup(overrides: Partial<RecommendCreateDeps> = {}) {
    const saved: NewRecommendation[] = [];
    const requests: GeminiJsonRequest<unknown>[] = [];
    const deps: RecommendCreateDeps = {
      models: MODELS,
      getLeaderboardScores: async () => new Map([['qwen-7b', 1300]]),
      loadKey: async () => 'AIzaKEY',
      generateJson: async <T>(req: GeminiJsonRequest<T>) => {
        requests.push(req);
        return req.parse({
          summary: '코딩에는 mid-14b가 더 정확하지만 빠듯합니다.',
          ranking: [
            { modelId: 'mid-14b', reason: '더 큰 모델' },
            { modelId: 'gpt-x', reason: '후보 밖' },
            { modelId: 'qwen-7b', reason: '여유 있음' },
            { modelId: 'qwen-7b', reason: '중복' },
          ],
        });
      },
      saveRecommendation: (r) => {
        saved.push(r);
        return 42;
      },
      now: () => new Date('2026-12-03T10:00:00.000Z'),
      ...overrides,
    };
    return { deps, saved, requests };
  }

  it('Gemini가 고른 순서·이유·요약을 쓰고 후보 밖·중복은 버린다', async () => {
    const { deps, saved } = setup();

    const res = await createRecommendation(deps, REQUEST);

    expect(res).toMatchObject({
      recommendationId: 42,
      source: 'gemini',
      fallbackReason: null,
      summary: '코딩에는 mid-14b가 더 정확하지만 빠듯합니다.',
    });
    expect(res.candidates.map((c) => [c.modelId, c.reason])).toEqual([
      ['mid-14b', '더 큰 모델'],
      ['qwen-7b', '여유 있음'],
    ]);
    expect(res.candidates[0]).not.toHaveProperty('paramsB');
    expect(saved[0]).toMatchObject({
      source: 'gemini',
      purpose: 'coding',
      limit: 5,
      createdAt: '2026-12-03T10:00:00.000Z',
    });
  });

  it('limit개까지만 쓴다', async () => {
    const { deps } = setup();

    const res = await createRecommendation(deps, { ...REQUEST, limit: 1 });

    expect(res.candidates.map((c) => c.modelId)).toEqual(['mid-14b']);
  });

  it('키가 없으면 Gemini를 부르지 않고 규칙으로 (NO_KEY)', async () => {
    const { deps, requests } = setup({ loadKey: async () => null });

    const res = await createRecommendation(deps, REQUEST);

    expect(requests).toEqual([]);
    expect(res).toMatchObject({
      source: 'rule',
      fallbackReason: 'NO_KEY',
      summary: null,
    });
    expect(res.candidates.map((c) => [c.modelId, c.score, c.reason])).toEqual([
      ['qwen-7b', 1300, null],
      ['mid-14b', null, null],
    ]);
  });

  it.each([
    'OFFLINE',
    'KEY_INVALID',
    'RATE_LIMITED',
    'TIMEOUT',
    'BAD_RESPONSE',
  ] as const)('Gemini %s면 규칙으로 대체한다', async (reason) => {
    const { deps, saved } = setup({
      generateJson: async () => {
        throw new GeminiError(reason, 'x');
      },
    });

    const res = await createRecommendation(deps, REQUEST);

    expect(res).toMatchObject({ source: 'rule', fallbackReason: reason });
    expect(saved[0]).toMatchObject({ fallbackReason: reason });
  });

  it('Gemini가 후보 밖 모델만 고르면 BAD_RESPONSE로 규칙 대체', async () => {
    const { deps } = setup({
      generateJson: async <T>(req: GeminiJsonRequest<T>) =>
        req.parse({
          summary: 's',
          ranking: [{ modelId: 'gpt-x', reason: 'r' }],
        }),
    });

    await expect(createRecommendation(deps, REQUEST)).resolves.toMatchObject({
      source: 'rule',
      fallbackReason: 'BAD_RESPONSE',
      summary: null,
    });
  });

  it('후보가 없으면 Gemini를 부르지 않고 빈 추천을 저장한다 (오류 아님)', async () => {
    const { deps, requests, saved } = setup();

    const res = await createRecommendation(deps, {
      ...REQUEST,
      hardware: { ...HW, availableBytes: 1 * GIB },
    });

    expect(requests).toEqual([]);
    expect(res).toMatchObject({
      source: 'rule',
      fallbackReason: null,
      candidates: [],
    });
    expect(saved).toHaveLength(1);
  });

  it('Gemini 오류가 아닌 예외는 그대로 던지고 저장하지 않는다', async () => {
    const { deps, saved } = setup({
      generateJson: async () => {
        throw new Error('버그');
      },
    });

    await expect(createRecommendation(deps, REQUEST)).rejects.toThrow('버그');
    expect(saved).toEqual([]);
  });
});

describe('createRecommendation (설치된 양자화)', () => {
  const base = (
    overrides: Partial<RecommendCreateDeps>,
  ): RecommendCreateDeps => ({
    models: [MODELS[0]!],
    getLeaderboardScores: async () => new Map(),
    loadKey: async () => null,
    generateJson: async () => {
      throw new Error('부르지 않는다');
    },
    saveRecommendation: () => 1,
    now: () => new Date('2026-12-12T00:00:00.000Z'),
    ...overrides,
  });

  it('Ollama에 설치된 양자화로 후보를 만든다', async () => {
    const response = await createRecommendation(
      base({ listInstalledTags: async () => ['qwen-7b:q4_K_M'] }),
      REQUEST,
    );

    expect(response.candidates[0]).toMatchObject({
      quantization: 'Q4_K_M',
      ollamaTag: 'qwen-7b:q4_k_m',
    });
  });

  it('설치 목록을 읽지 못해도(Ollama 꺼짐) 추천은 그대로 만든다', async () => {
    const response = await createRecommendation(
      base({
        listInstalledTags: async () => {
          throw new Error('OLLAMA_UNAVAILABLE');
        },
      }),
      REQUEST,
    );

    expect(response.candidates[0]).toMatchObject({ quantization: 'Q8_0' });
  });
});

describe('createRecommendation (후보 넓히기)', () => {
  const HF_MODEL = model('hf:bartowski/Tiny-1B-GGUF', {
    name: 'Tiny-1B (bartowski)',
    paramsB: 1.2,
    languages: [],
    sizes: [['Q8_0', 1_300_000_000]],
  });
  // model()은 slug 태그를 만들므로 hf.co 태그로 바꾼다
  HF_MODEL.variants = [
    {
      quantization: 'Q8_0',
      fileSizeBytes: 1_300_000_000,
      ollamaTag: 'hf.co/bartowski/Tiny-1B-GGUF:Q8_0',
    },
  ];

  function setup(overrides: Partial<RecommendCreateDeps> = {}) {
    const expandCalls: unknown[] = [];
    const inputs: string[] = [];
    const deps: RecommendCreateDeps = {
      models: [MODELS[0]!],
      getLeaderboardScores: async () => new Map(),
      loadKey: async () => 'AIzaKEY',
      generateJson: async <T>(req: GeminiJsonRequest<T>) => {
        inputs.push(req.input);
        return req.parse({
          summary: '요약',
          ranking: [
            { modelId: 'hf:bartowski/Tiny-1B-GGUF', reason: '가볍다' },
            { modelId: 'qwen-7b', reason: '여유' },
          ],
        });
      },
      saveRecommendation: () => 7,
      expandCandidates: async (req) => {
        expandCalls.push(req);
        return [HF_MODEL];
      },
      now: () => new Date('2026-12-12T00:00:00.000Z'),
      ...overrides,
    };
    return { deps, expandCalls, inputs };
  }

  it('요청하고 키가 있으면 넓힌 후보를 합쳐 Gemini에 보내고 origin을 붙인다', async () => {
    const { deps, expandCalls, inputs } = setup();

    const response = await createRecommendation(deps, {
      ...REQUEST,
      expandCandidates: true,
    });

    expect(expandCalls).toEqual([
      { purpose: 'coding', language: 'ko', contextLength: 4096 },
    ]);
    // 언어를 모르는 후보도 언어로 거르지 않고 빈 배열로 보낸다
    expect(JSON.parse(inputs[0]!).candidates).toContainEqual(
      expect.objectContaining({
        modelId: 'hf:bartowski/Tiny-1B-GGUF',
        languages: [],
      }),
    );
    expect(response.candidates).toMatchObject([
      {
        modelId: 'hf:bartowski/Tiny-1B-GGUF',
        origin: 'hf',
        ollamaTag: 'hf.co/bartowski/Tiny-1B-GGUF:Q8_0',
        score: null,
        languages: [],
      },
      { modelId: 'qwen-7b', origin: 'catalog' },
    ]);
  });

  it('요청하지 않았거나 키가 없으면 넓히지 않는다', async () => {
    const off = setup();
    await createRecommendation(off.deps, REQUEST);
    expect(off.expandCalls).toEqual([]);

    const noKey = setup({ loadKey: async () => null });
    const response = await createRecommendation(noKey.deps, {
      ...REQUEST,
      expandCandidates: true,
    });
    expect(noKey.expandCalls).toEqual([]);
    expect(response).toMatchObject({
      source: 'rule',
      fallbackReason: 'NO_KEY',
    });
    expect(response.candidates.every((c) => c.origin === 'catalog')).toBe(true);
  });

  it('Gemini가 실패하면 합친 목록으로 규칙 대체(점수 없는 후보는 paramsB 순)', async () => {
    const { deps } = setup({
      generateJson: async () => {
        throw new GeminiError('RATE_LIMITED', '429');
      },
    });

    const response = await createRecommendation(deps, {
      ...REQUEST,
      expandCandidates: true,
    });

    expect(response.source).toBe('rule');
    expect(response.candidates.map((c) => c.modelId)).toEqual([
      'qwen-7b',
      'hf:bartowski/Tiny-1B-GGUF',
    ]);
  });
});
