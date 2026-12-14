import { describe, expect, it } from 'vitest';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import type { TestItemResult, TestModelSummary } from '../../shared/ipc';
import type { TestRunRecord } from './model-test-results';
import {
  buildDecisionInput,
  decideModel,
  DecisionRunNotFoundError,
  DecisionRunNotReadyError,
  rankByTestResults,
  ruleReason,
  type DecideDeps,
  type DecisionRecord,
} from './recommend-decide';
import {
  RecommendationNotFoundError,
  type RecommendationRecord,
} from './recommend-explain';

const REC: RecommendationRecord = {
  id: 3,
  purpose: 'coding',
  language: 'ko',
  contextLength: 4096,
  hardware: {
    availableBytes: 16,
    memoryType: 'unified',
    ramBytes: 32,
    os: 'darwin',
    cpuModel: 'Apple M3 Max (비밀)',
    gpus: [{ name: 'Apple M3', vramBytes: null }],
  },
  candidates: [
    {
      rank: 0,
      modelId: 'qwen-7b',
      modelName: 'Qwen 7B',
      quantization: 'Q4_K_M',
      ollamaTag: 'qwen:7b',
      requiredBytes: 5,
      usagePct: 40,
      status: 'ok',
      score: 1300,
      reason: null,
    },
    {
      rank: 1,
      modelId: 'llama-8b',
      modelName: 'Llama 8B',
      quantization: 'Q4_K_M',
      ollamaTag: 'llama3.1',
      requiredBytes: 6,
      usagePct: 50,
      status: 'ok',
      score: null,
      reason: null,
    },
  ],
  createdAt: '2026-12-03T00:00:00.000Z',
  source: 'rule',
  summary: null,
};

const RUN: TestRunRecord = {
  runId: 7,
  purpose: 'coding',
  mode: 'benchmark',
  fallbackReason: null,
  sessionId: null,
  modelTags: ['qwen:7b', 'llama3.1:latest'],
  status: 'done',
  startedAt: '2026-12-03T00:00:00.000Z',
  finishedAt: '2026-12-03T00:01:00.000Z',
};

function result(
  ollamaTag: string,
  isCorrect: boolean,
  latencyMs: number | null = 100,
  tokensPerSec: number | null = 20,
): TestItemResult {
  return {
    itemId: 'mmlu-1',
    question: '문항 원문(보내면 안 됨)',
    ollamaTag,
    isCorrect,
    answer: null,
    score: latencyMs === null ? null : isCorrect ? 10 : 0,
    judgeReason: null,
    latencyMs,
    tokensPerSec,
    responseText: '모델 응답 원문(보내면 안 됨)',
    error: latencyMs === null ? 'OLLAMA_TIMEOUT' : null,
    finishReason: latencyMs === null ? 'error' : 'stop',
  };
}

// qwen 1/2(50%), llama 2/2(100%) → 규칙은 llama
const RESULTS = [
  result('qwen:7b', true),
  result('qwen:7b', false),
  result('llama3.1:latest', true),
  result('llama3.1:latest', true),
];

// 기본 테스트처럼 평균 점수는 정답률 ÷ 10으로 둔다. 다르게 둘 때는 overrides로 바꾼다.
function summary(
  ollamaTag: string,
  accuracyPct: number,
  avgTokensPerSec: number | null,
  avgLatencyMs: number | null,
  total = 2,
  overrides: Partial<TestModelSummary> = {},
): TestModelSummary {
  return {
    ollamaTag,
    correct: Math.round((accuracyPct / 100) * total),
    total,
    accuracyPct,
    avgScore: total === 0 ? null : accuracyPct / 10,
    avgLatencyMs,
    avgTokensPerSec,
    truncated: 0,
    ...overrides,
  };
}

function setup(overrides: Partial<DecideDeps> = {}) {
  const saved: DecisionRecord[] = [];
  const requests: GeminiJsonRequest<unknown>[] = [];
  const deps: DecideDeps = {
    getRecommendation: (id) => (id === 3 ? REC : null),
    getRun: (id) => (id === 7 ? RUN : null),
    getResults: () => RESULTS,
    loadKey: async () => 'AIzaKEY',
    generateJson: async <T>(req: GeminiJsonRequest<T>) => {
      requests.push(req);
      return req.parse({
        chosenOllamaTag: 'qwen:7b',
        reason: '정답률은 낮지만 메모리 여유가 커서 qwen을 추천합니다.',
        ranking: [
          { ollamaTag: 'qwen:7b', reason: '여유 있음' },
          { ollamaTag: 'llama3.1:latest', reason: '정확함' },
        ],
      });
    },
    saveDecision: (d) => saved.push(d),
    now: () => new Date('2026-12-03T09:00:00.000Z'),
    ...overrides,
  };
  return { deps, saved, requests };
}

const INPUT = { recommendationId: 3, runId: 7 };

describe('rankByTestResults', () => {
  it('평균 점수 → 토큰/초 → 응답 시간 순, 응답을 못 받은 모델은 맨 뒤', () => {
    const ranked = rankByTestResults([
      summary('none', 0, null, null, 0),
      summary('slow-accurate', 90, 10, 900),
      summary('fast', 80, 50, 100),
      summary('fast-accurate-2', 90, 30, 500),
      summary('fast-accurate-1', 90, 30, 300),
    ]);

    expect(ranked.map((s) => s.ollamaTag)).toEqual([
      'fast-accurate-1',
      'fast-accurate-2',
      'slow-accurate',
      'fast',
      'none',
    ]);
  });

  it('정답률이 같거나 낮아도 평균 점수가 높으면 앞이다', () => {
    // 타임아웃은 오답으로 정답률을 낮추지만 평균 점수에서는 빠진다(F1-7)
    const ranked = rankByTestResults([
      summary('timeouts', 50, 10, 900, 4, { avgScore: 10 }),
      summary('steady', 75, 50, 100, 4, { avgScore: 7.5 }),
    ]);

    expect(ranked.map((s) => s.ollamaTag)).toEqual(['timeouts', 'steady']);
  });

  it('점수가 null인 모델(채점 실패)은 점수가 있는 모델 뒤, 응답이 없는 모델 앞이다', () => {
    const ranked = rankByTestResults([
      summary('none', 0, null, null, 0),
      summary('unscored-fast', 0, 90, 50, 2, { avgScore: null }),
      summary('scored-slow', 50, 5, 3000, 2, { avgScore: 2 }),
    ]);

    expect(ranked.map((s) => s.ollamaTag)).toEqual([
      'scored-slow',
      'unscored-fast',
      'none',
    ]);
  });

  it('규칙 이유는 평균 점수와 속도를 담는다', () => {
    expect(ruleReason(summary('a', 100, 42.1, 300, 2, { avgScore: 8.2 }))).toBe(
      '평균 8.2점으로 가장 높고, 평균 42.1 토큰/초입니다.',
    );
    expect(ruleReason(summary('a', 0, 30, 300, 2, { avgScore: null }))).toBe(
      '채점 결과가 없어 속도로 골랐습니다(평균 30 토큰/초).',
    );
    expect(ruleReason(summary('a', 0, null, null, 0))).toContain(
      '응답을 받은 모델이 없어',
    );
  });
});

describe('buildDecisionInput', () => {
  it('명세의 보내는 정보만 담고 CPU 모델명·응답 원문은 뺀다', () => {
    const text = buildDecisionInput(REC, [summary('qwen:7b', 50, 20, 100)]);
    const parsed = JSON.parse(text);

    expect(text).not.toContain('Apple M3 Max');
    expect(text).not.toContain('응답 원문');
    expect(parsed.hardware).toEqual({
      availableBytes: 16,
      memoryType: 'unified',
      ramBytes: 32,
      os: 'darwin',
      gpus: ['Apple M3'],
    });
    expect(parsed.request).toEqual({
      purpose: 'coding',
      language: 'ko',
      contextLength: 4096,
    });
    expect(parsed.candidates[0]).toEqual({
      modelId: 'qwen-7b',
      name: 'Qwen 7B',
      quantization: 'Q4_K_M',
      ollamaTag: 'qwen:7b',
      requiredBytes: 5,
      usagePct: 40,
      status: 'ok',
      leaderboardScore: 1300,
    });
    expect(Object.keys(parsed.testResults[0]).sort()).toEqual([
      'accuracyPct',
      'avgLatencyMs',
      'avgScore',
      'avgTokensPerSec',
      'correct',
      'ollamaTag',
      'total',
    ]);
  });
});

describe('decideModel', () => {
  it('Gemini가 고른 모델과 이유를 돌려주고 저장한다', async () => {
    const { deps, saved, requests } = setup();

    const res = await decideModel(deps, INPUT);

    expect(res).toEqual({
      recommendationId: 3,
      runId: 7,
      source: 'gemini',
      fallbackReason: null,
      chosen: { ollamaTag: 'qwen:7b', modelId: 'qwen-7b' },
      reason: '정답률은 낮지만 메모리 여유가 커서 qwen을 추천합니다.',
      ranking: [
        { ollamaTag: 'qwen:7b', reason: '여유 있음' },
        { ollamaTag: 'llama3.1:latest', reason: '정확함' },
      ],
    });
    expect(requests[0]?.apiKey).toBe('AIzaKEY');
    expect(saved[0]).toMatchObject({
      source: 'gemini',
      chosenOllamaTag: 'qwen:7b',
      chosenModelId: 'qwen-7b',
      createdAt: '2026-12-03T09:00:00.000Z',
    });
  });

  it('후보의 태그 표기가 달라도(llama3.1 = llama3.1:latest) modelId를 찾는다', async () => {
    const { deps } = setup({ loadKey: async () => null });

    const res = await decideModel(deps, INPUT);

    expect(res.chosen).toEqual({
      ollamaTag: 'llama3.1:latest',
      modelId: 'llama-8b',
    });
  });

  it('키가 없으면 Gemini를 부르지 않고 규칙으로 정한다 (NO_KEY)', async () => {
    const { deps, requests } = setup({ loadKey: async () => null });

    const res = await decideModel(deps, INPUT);

    expect(requests).toEqual([]);
    expect(res).toMatchObject({
      source: 'rule',
      fallbackReason: 'NO_KEY',
      chosen: { ollamaTag: 'llama3.1:latest' },
      reason: '평균 10점으로 가장 높고, 평균 20 토큰/초입니다.',
      ranking: [
        { ollamaTag: 'llama3.1:latest', reason: null },
        { ollamaTag: 'qwen:7b', reason: null },
      ],
    });
  });

  it.each([
    'OFFLINE',
    'KEY_INVALID',
    'RATE_LIMITED',
    'TIMEOUT',
    'BAD_RESPONSE',
  ] as const)('Gemini %s면 규칙으로 대체하고 이유를 남긴다', async (reason) => {
    const { deps, saved } = setup({
      generateJson: async () => {
        throw new GeminiError(reason, 'x');
      },
    });

    const res = await decideModel(deps, INPUT);

    expect(res).toMatchObject({ source: 'rule', fallbackReason: reason });
    expect(saved[0]).toMatchObject({ source: 'rule', fallbackReason: reason });
  });

  it('테스트하지 않은 모델을 고르면 BAD_RESPONSE로 규칙 대체', async () => {
    const { deps } = setup({
      generateJson: async <T>(req: GeminiJsonRequest<T>) =>
        req.parse({
          chosenOllamaTag: 'gpt-5:latest',
          reason: 'x',
          ranking: [],
        }),
    });

    await expect(decideModel(deps, INPUT)).resolves.toMatchObject({
      source: 'rule',
      fallbackReason: 'BAD_RESPONSE',
      chosen: { ollamaTag: 'llama3.1:latest' },
    });
  });

  it('Gemini 순위에서 빠진 모델은 규칙 순서로 뒤에 붙이고, 고른 모델을 맨 앞에 둔다', async () => {
    const { deps } = setup({
      generateJson: async <T>(req: GeminiJsonRequest<T>) =>
        req.parse({
          chosenOllamaTag: 'llama3.1',
          reason: '정확함',
          ranking: [
            { ollamaTag: 'unknown:1b', reason: '없는 모델' },
            { ollamaTag: 'llama3.1:latest', reason: '1위' },
            { ollamaTag: 'llama3.1:latest', reason: '중복' },
          ],
        }),
    });

    const res = await decideModel(deps, INPUT);

    expect(res.chosen.ollamaTag).toBe('llama3.1:latest');
    expect(res.ranking).toEqual([
      { ollamaTag: 'llama3.1:latest', reason: '1위' },
      { ollamaTag: 'qwen:7b', reason: null },
    ]);
  });

  it('Gemini 응답 형식이 다르면(parse 실패) 어댑터가 BAD_RESPONSE를 던진다는 계약을 쓴다', async () => {
    const { deps } = setup({
      generateJson: async <T>(req: GeminiJsonRequest<T>) => {
        try {
          return req.parse({ chosen: 'x' });
        } catch (e) {
          throw new GeminiError('BAD_RESPONSE', 'parse', { cause: e });
        }
      },
    });

    await expect(decideModel(deps, INPUT)).resolves.toMatchObject({
      fallbackReason: 'BAD_RESPONSE',
    });
  });

  it('없는 추천·실행, 끝나지 않은 실행은 결정하지 않고 저장도 하지 않는다', async () => {
    const { deps, saved } = setup();

    await expect(
      decideModel(deps, { recommendationId: 9, runId: 7 }),
    ).rejects.toBeInstanceOf(RecommendationNotFoundError);
    await expect(
      decideModel(deps, { recommendationId: 3, runId: 9 }),
    ).rejects.toBeInstanceOf(DecisionRunNotFoundError);
    for (const status of ['running', 'cancelled', 'failed'] as const) {
      const { deps: d } = setup({ getRun: () => ({ ...RUN, status }) });
      const error = await decideModel(d, INPUT).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DecisionRunNotReadyError);
      expect(error).toMatchObject({
        code:
          status === 'running' ? 'TEST_RUN_IN_PROGRESS' : 'VALIDATION_ERROR',
      });
    }
    expect(saved).toEqual([]);
  });

  it('Gemini 오류가 아닌 예외는 그대로 던진다', async () => {
    const { deps } = setup({
      generateJson: async () => {
        throw new Error('버그');
      },
    });

    await expect(decideModel(deps, INPUT)).rejects.toThrow('버그');
  });
});
