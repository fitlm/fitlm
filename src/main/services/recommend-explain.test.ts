import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import type { ExplanationChunk, TestModelSummary } from '../../shared/ipc';
import {
  buildExplainPrompt,
  buildTemplateExplanation,
  pickExplainModel,
  RecommendationExplainer,
  RecommendationNotFoundError,
  type ExplainDeps,
  type RecommendationRecord,
} from './recommend-explain';

const GIB = 1024 ** 3;

const REC: RecommendationRecord = {
  id: 3,
  purpose: 'coding',
  language: 'ko',
  contextLength: 4096,
  hardware: {
    availableBytes: 24 * GIB,
    memoryType: 'dedicated',
    gpus: [{ name: 'RTX 4090' }],
  },
  candidates: [
    {
      rank: 0,
      modelId: 'qwen2.5-coder-7b',
      modelName: 'Qwen2.5 Coder 7B',
      quantization: 'Q4_K_M',
      ollamaTag: 'qwen2.5-coder:7b',
      requiredBytes: 6 * GIB,
      usagePct: 25,
      status: 'ok',
      score: 71.5,
      reason: null,
    },
    {
      rank: 1,
      modelId: 'llama3.1-8b',
      modelName: 'Llama 3.1 8B',
      quantization: 'Q8_0',
      ollamaTag: null,
      requiredBytes: 22 * GIB,
      usagePct: 91.7,
      status: 'tight',
      score: null,
      reason: null,
    },
  ],
  source: 'rule',
  summary: null,
  createdAt: '2026-12-03T00:00:00.000Z',
};

const EVIDENCE: TestModelSummary[] = [
  {
    ollamaTag: 'qwen2.5-coder:7b',
    correct: 8,
    total: 10,
    accuracyPct: 80,
    avgScore: 8,
    avgLatencyMs: 900,
    avgTokensPerSec: 42.1,
    truncated: 0,
  },
];

describe('buildExplainPrompt', () => {
  it('요청·하드웨어·후보·테스트 근거를 모두 담는다', () => {
    const prompt = buildExplainPrompt(REC, EVIDENCE);

    expect(prompt).toContain('[요청] 목적 coding, 언어 ko, 문맥 길이 4096');
    expect(prompt).toContain(
      '[내 PC] 사용 가능 메모리 24.0 GiB, 메모리 유형 dedicated, GPU RTX 4090',
    );
    expect(prompt).toContain(
      '1. Qwen2.5 Coder 7B (Q4_K_M) - 필요 메모리 6.0 GiB, 사용률 25%, 판정 ok, 점수 71.5',
    );
    expect(prompt).toContain(
      '2. Llama 3.1 8B (Q8_0) - 필요 메모리 22.0 GiB, 사용률 91.7%, 판정 tight',
    );
    expect(prompt).toContain(
      '- qwen2.5-coder:7b: 정답률 80% (8/10), 평균 42.1 토큰/초',
    );
  });

  it('하드웨어 형식을 모르거나 테스트 근거가 없으면 그 부분을 뺀다', () => {
    const prompt = buildExplainPrompt({ ...REC, hardware: { foo: 1 } }, []);

    expect(prompt).not.toContain('[내 PC]');
    expect(prompt).not.toContain('직접 테스트');
  });
});

describe('buildTemplateExplanation', () => {
  it('첫 후보와 테스트 결과, 다른 후보를 설명한다', () => {
    expect(buildTemplateExplanation(REC, EVIDENCE)).toBe(
      '목적 coding, 언어 ko, 문맥 길이 4096 조건에서 내 PC로 실행할 수 있는 후보 2개를 골랐습니다. ' +
        '가장 추천하는 모델은 Qwen2.5 Coder 7B(Q4_K_M)로, 메모리 사용률 25%로 여유 있게 실행됩니다. ' +
        '직접 테스트에서는 정답률 80%(8/10), 평균 42.1 토큰/초를 기록했습니다. ' +
        '다른 후보로 Llama 3.1 8B(Q8_0)도 실행할 수 있습니다.',
    );
  });

  it('첫 후보가 tight면 느려질 수 있다고 안내한다', () => {
    const text = buildTemplateExplanation(
      { ...REC, candidates: [REC.candidates[1]!] },
      [],
    );

    expect(text).toContain(
      '빠듯해 일부 레이어가 CPU로 넘어가 느려질 수 있습니다',
    );
    expect(text).not.toContain('다른 후보');
  });

  it('후보가 없으면 명세의 안내 문구를 쓴다', () => {
    expect(buildTemplateExplanation({ ...REC, candidates: [] }, [])).toContain(
      '문맥 길이를 줄이거나 더 작은 양자화를 고려하세요',
    );
  });
});

describe('pickExplainModel', () => {
  const installed = [
    { name: 'big:70b', sizeBytes: 40 * GIB, digest: null, quantization: null },
    { name: 'unknown:1b', sizeBytes: null, digest: null, quantization: null },
    { name: 'small:1b', sizeBytes: 1 * GIB, digest: null, quantization: null },
  ];

  it('설정한 모델이 있으면 그것을 쓴다', () => {
    expect(pickExplainModel(' mine:3b ', installed)).toBe('mine:3b');
  });

  it('설정이 없거나 형식이 다르면 크기를 아는 모델 중 가장 작은 것', () => {
    expect(pickExplainModel(null, installed)).toBe('small:1b');
    expect(pickExplainModel(42, installed)).toBe('small:1b');
    expect(pickExplainModel('  ', installed)).toBe('small:1b');
  });

  it('설치된 모델이 없으면 null', () => {
    expect(pickExplainModel(null, [])).toBeNull();
  });
});

describe('RecommendationExplainer', () => {
  function setup(overrides: Partial<ExplainDeps> = {}) {
    const chunks: ExplanationChunk[] = [];
    const prompts: string[] = [];
    const deps: ExplainDeps = {
      getRecommendation: (id) => (id === 3 ? REC : null),
      findTestEvidence: () => EVIDENCE,
      resolveModel: async () => 'small:1b',
      generateStream: async ({ prompt, onChunk }) => {
        prompts.push(prompt);
        onChunk('추천 ');
        onChunk('이유');
        return { response: '추천 이유' };
      },
      ...overrides,
    };
    const explainer = new RecommendationExplainer(deps);
    const explain = () => explainer.explain(3, (c) => chunks.push(c));
    return { explainer, explain, chunks, prompts };
  }

  it('Ollama 응답을 스트리밍으로 전달하고 전체 설명을 돌려준다', async () => {
    const { explain, chunks, prompts } = setup();

    await expect(explain()).resolves.toEqual({
      recommendationId: 3,
      source: 'ollama',
      explanation: '추천 이유',
    });
    expect(chunks).toEqual([
      { recommendationId: 3, text: '추천 ' },
      { recommendationId: 3, text: '이유' },
    ]);
    expect(prompts[0]).toContain('정답률 80%');
  });

  it('후보 중 Ollama 태그가 있는 것만 테스트 근거를 찾는다', async () => {
    const requested: string[][] = [];
    const { explain } = setup({
      findTestEvidence: (tags) => {
        requested.push(tags);
        return [];
      },
    });

    await explain();

    expect(requested).toEqual([['qwen2.5-coder:7b']]);
  });

  it('없는 추천이면 RECOMMENDATION_NOT_FOUND', async () => {
    const { explainer } = setup();

    await expect(explainer.explain(99, () => {})).rejects.toBeInstanceOf(
      RecommendationNotFoundError,
    );
  });

  it.each([
    [
      'Ollama가 꺼져 있음',
      {
        resolveModel: async () => {
          throw new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐');
        },
      },
    ],
    ['쓸 모델이 없음', { resolveModel: async () => null }],
    [
      '30초 무응답',
      {
        generateStream: async () => {
          throw new OllamaError('OLLAMA_TIMEOUT', '무응답');
        },
      },
    ],
    ['빈 응답', { generateStream: async () => ({ response: '  ' }) }],
  ] satisfies [string, Partial<ExplainDeps>][])(
    '%s이면 템플릿으로 대체한다',
    async (_label, overrides) => {
      const { explain } = setup(overrides);

      await expect(explain()).resolves.toEqual({
        recommendationId: 3,
        source: 'template',
        explanation: buildTemplateExplanation(REC, EVIDENCE),
      });
    },
  );

  it('후보가 없으면 Ollama를 부르지 않고 템플릿', async () => {
    let called = false;
    const { explainer } = setup({
      getRecommendation: () => ({ ...REC, candidates: [] }),
      resolveModel: async () => {
        called = true;
        return 'm';
      },
    });

    await expect(explainer.explain(3, () => {})).resolves.toMatchObject({
      source: 'template',
    });
    expect(called).toBe(false);
  });

  it('예상 못 한 예외는 그대로 던진다', async () => {
    const { explain } = setup({
      generateStream: async () => {
        throw new Error('버그');
      },
    });

    await expect(explain()).rejects.toThrow('버그');
  });

  function hangingStream(): ExplainDeps['generateStream'] {
    return ({ signal, onChunk }) =>
      new Promise((_resolve, reject) => {
        onChunk('부분');
        signal.addEventListener('abort', () => reject(signal.reason));
      });
  }

  it('취소하면 생성을 멈추고 템플릿을 돌려준다', async () => {
    const { explainer, explain, chunks } = setup({
      generateStream: hangingStream(),
    });

    const pending = explain();
    await Promise.resolve();
    await Promise.resolve();
    expect(explainer.cancel(3)).toBe(true);

    await expect(pending).resolves.toMatchObject({ source: 'template' });
    expect(chunks).toEqual([{ recommendationId: 3, text: '부분' }]);
    expect(explainer.cancel(3)).toBe(false);
  });

  it('같은 추천을 다시 요청하면 이전 생성은 멈추고 새 요청만 이어간다', async () => {
    let call = 0;
    const stream = hangingStream();
    const { explainer } = setup({
      generateStream: async (req) => {
        call += 1;
        if (call === 1) return stream(req);
        return { response: '새 설명' };
      },
    });

    const first = explainer.explain(3, () => {});
    await Promise.resolve();
    await Promise.resolve();
    const second = explainer.explain(3, () => {});

    await expect(first).resolves.toMatchObject({ source: 'template' });
    await expect(second).resolves.toMatchObject({
      source: 'ollama',
      explanation: '새 설명',
    });
    expect(explainer.cancel(3)).toBe(false);
  });
});

describe('RecommendationExplainer · Gemini 추천 (F1-4)', () => {
  it('Gemini로 만든 추천이면 Ollama를 부르지 않고 저장된 요약을 돌려준다', async () => {
    let called = false;
    const chunks: unknown[] = [];
    const explainer = new RecommendationExplainer({
      getRecommendation: () => ({
        ...REC,
        source: 'gemini',
        summary: 'Gemini 요약',
      }),
      findTestEvidence: () => [],
      resolveModel: async () => {
        called = true;
        return 'm';
      },
      generateStream: async () => ({ response: 'x' }),
    });

    await expect(explainer.explain(3, (c) => chunks.push(c))).resolves.toEqual({
      recommendationId: 3,
      source: 'gemini',
      explanation: 'Gemini 요약',
    });
    expect(called).toBe(false);
    expect(chunks).toEqual([]);
  });

  it('Gemini 추천이라도 요약이 없으면 기존처럼 Ollama로 설명한다', async () => {
    const explainer = new RecommendationExplainer({
      getRecommendation: () => ({ ...REC, source: 'gemini', summary: null }),
      findTestEvidence: () => [],
      resolveModel: async () => 'm',
      generateStream: async () => ({ response: '로컬 설명' }),
    });

    await expect(explainer.explain(3, () => {})).resolves.toMatchObject({
      source: 'ollama',
      explanation: '로컬 설명',
    });
  });
});
