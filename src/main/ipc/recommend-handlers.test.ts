import { describe, expect, it } from 'vitest';
import {
  DecisionRunNotFoundError,
  DecisionRunNotReadyError,
} from '../services/recommend-decide';
import { ChatSessionNotFoundError } from '../services/chat-service';
import {
  RecommendationNotFoundError,
  type RecommendationRecord,
} from '../services/recommend-explain';
import type { ExplanationChunk } from '../../shared/ipc';
import {
  createRecommendHandlers,
  type RecommendHandlerDeps,
} from './recommend-handlers';

const REC: RecommendationRecord = {
  id: 3,
  purpose: 'coding',
  language: null,
  contextLength: 4096,
  hardware: {},
  candidates: [],
  createdAt: '2026-12-03T00:00:00.000Z',
  source: 'rule',
  summary: null,
};

function deps(
  overrides: Partial<RecommendHandlerDeps['explainer']> = {},
): RecommendHandlerDeps & { chunks: ExplanationChunk[] } {
  const chunks: ExplanationChunk[] = [];
  return {
    chunks,
    explainer: {
      explain: async (recommendationId, onChunk) => {
        onChunk({ recommendationId, text: '조각' });
        return { recommendationId, source: 'ollama', explanation: '설명' };
      },
      cancel: () => false,
      ...overrides,
    },
    getRecommendation: (id) => (id === 3 ? REC : null),
    onChunk: (chunk) => chunks.push(chunk),
    create: async (request) => ({
      recommendationId: 11,
      source: 'rule',
      fallbackReason: 'NO_KEY',
      summary: null,
      candidates: [],
      echoed: request,
    }),
    getStoredHardware: () => null,
    decide: async ({ recommendationId, runId }) => ({
      recommendationId,
      runId,
      source: 'rule',
      fallbackReason: 'NO_KEY',
      chosen: { ollamaTag: 'a:7b', modelId: null },
      reason: '정답률이 가장 높음',
      ranking: [{ ollamaTag: 'a:7b', reason: null }],
    }),
  };
}

describe('recommend:explain', () => {
  it('설명을 돌려주고 조각은 onChunk로 보낸다', async () => {
    const d = deps();

    await expect(
      createRecommendHandlers(d).explain({ recommendationId: 3 }),
    ).resolves.toEqual({
      ok: true,
      data: { recommendationId: 3, source: 'ollama', explanation: '설명' },
    });
    expect(d.chunks).toEqual([{ recommendationId: 3, text: '조각' }]);
  });

  it.each([
    [undefined],
    [{}],
    [{ recommendationId: '3' }],
    [{ recommendationId: 0 }],
    [{ recommendationId: 3, extra: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(
      createRecommendHandlers(deps()).explain(raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('없는 추천이면 RECOMMENDATION_NOT_FOUND', async () => {
    const handlers = createRecommendHandlers(
      deps({
        explain: async (id) => {
          throw new RecommendationNotFoundError(id);
        },
      }),
    );

    await expect(
      handlers.explain({ recommendationId: 9 }),
    ).resolves.toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_FOUND' });
  });

  it('예상 못 한 예외와 DB 없음은 INTERNAL_ERROR', async () => {
    const broken = createRecommendHandlers(
      deps({
        explain: async () => {
          throw new Error('버그');
        },
      }),
    );

    for (const handlers of [broken, createRecommendHandlers(null)]) {
      await expect(
        handlers.explain({ recommendationId: 3 }),
      ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    }
  });
});

describe('recommend:explain:cancel', () => {
  it('생성 중이면 취소한다', async () => {
    const cancelled: number[] = [];
    const handlers = createRecommendHandlers(
      deps({
        cancel: (id) => {
          cancelled.push(id);
          return true;
        },
      }),
    );

    await expect(handlers.cancel({ recommendationId: 5 })).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(cancelled).toEqual([5]);
  });

  it('생성 중이 아니어도 추천이 있으면 성공, 없으면 RECOMMENDATION_NOT_FOUND', async () => {
    const handlers = createRecommendHandlers(deps());

    await expect(handlers.cancel({ recommendationId: 3 })).resolves.toEqual({
      ok: true,
      data: null,
    });
    await expect(
      handlers.cancel({ recommendationId: 9 }),
    ).resolves.toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_FOUND' });
  });

  it('잘못된 입력은 VALIDATION_ERROR', async () => {
    await expect(
      createRecommendHandlers(deps()).cancel({ recommendationId: -1 }),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });
});

describe('recommend:decide', () => {
  it('결정 결과를 돌려준다', async () => {
    await expect(
      createRecommendHandlers(deps()).decide({ recommendationId: 3, runId: 7 }),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        recommendationId: 3,
        runId: 7,
        source: 'rule',
        fallbackReason: 'NO_KEY',
      },
    });
  });

  it('sessionId를 그대로 넘긴다(챗봇 결정 카드, F5-3)', async () => {
    const seen: unknown[] = [];
    const handlers = createRecommendHandlers({
      ...deps(),
      decide: async (input) => {
        seen.push(input);
        return deps().decide(input);
      },
    });

    await handlers.decide({ recommendationId: 3, runId: 7, sessionId: 2 });

    expect(seen).toEqual([{ recommendationId: 3, runId: 7, sessionId: 2 }]);
  });

  it.each([
    [undefined],
    [{ recommendationId: 3, runId: 7, sessionId: 0 }],
    [{ recommendationId: 3 }],
    [{ recommendationId: 3, runId: 0 }],
    [{ recommendationId: '3', runId: 7 }],
    [{ recommendationId: 3, runId: 7, x: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(
      createRecommendHandlers(deps()).decide(raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it.each([
    [new RecommendationNotFoundError(9), 'RECOMMENDATION_NOT_FOUND'],
    [new DecisionRunNotFoundError(9), 'TEST_RUN_NOT_FOUND'],
    [
      new DecisionRunNotReadyError({
        runId: 7,
        purpose: 'g',
        mode: 'benchmark',
        fallbackReason: null,
        sessionId: null,
        modelTags: ['a'],
        status: 'running',
        startedAt: '',
        finishedAt: null,
      }),
      'TEST_RUN_IN_PROGRESS',
    ],
    [
      new DecisionRunNotReadyError({
        runId: 7,
        purpose: 'g',
        mode: 'benchmark',
        fallbackReason: null,
        sessionId: null,
        modelTags: ['a'],
        status: 'cancelled',
        startedAt: '',
        finishedAt: null,
      }),
      'VALIDATION_ERROR',
    ],
    [new ChatSessionNotFoundError(2), 'SESSION_NOT_FOUND'],
    [new Error('버그'), 'INTERNAL_ERROR'],
  ])('%s → %s', async (error, code) => {
    const handlers = createRecommendHandlers({
      ...deps(),
      decide: async () => {
        throw error;
      },
    });

    await expect(
      handlers.decide({ recommendationId: 3, runId: 7 }),
    ).resolves.toMatchObject({ ok: false, code });
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR', async () => {
    await expect(
      createRecommendHandlers(null).decide({ recommendationId: 3, runId: 7 }),
    ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });
});

describe('recommend:create', () => {
  const HW = { availableBytes: 16_000_000_000, bandwidthBytesPerSec: null };

  it('기본값(문맥 4096, 5개)을 채워 서비스에 넘긴다', async () => {
    const res = await createRecommendHandlers(deps()).create({
      purpose: ' coding ',
      hardware: HW,
    });

    expect(res).toMatchObject({
      ok: true,
      data: {
        recommendationId: 11,
        echoed: {
          purpose: 'coding',
          language: null,
          contextLength: 4096,
          limit: 5,
          hardware: HW,
          expandCandidates: false,
        },
      },
    });
  });

  it('expandCandidates를 그대로 넘기고, 불리언이 아니면 VALIDATION_ERROR', async () => {
    const handlers = createRecommendHandlers(deps());

    await expect(
      handlers.create({
        purpose: 'coding',
        hardware: HW,
        expandCandidates: true,
      }),
    ).resolves.toMatchObject({
      ok: true,
      data: { echoed: { expandCandidates: true } },
    });
    await expect(
      handlers.create({
        purpose: 'coding',
        hardware: HW,
        expandCandidates: 'yes',
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it('상담 요약(problemSummary)은 앞뒤 공백을 지워 서비스에 넘기고, 없으면 null', async () => {
    const res = await createRecommendHandlers(deps()).create({
      purpose: 'coding',
      hardware: HW,
      problemSummary: '  회의록을 요약하고 싶다 ',
    });

    expect(res).toMatchObject({
      ok: true,
      data: { echoed: { problemSummary: '회의록을 요약하고 싶다' } },
    });
    await expect(
      createRecommendHandlers(deps()).create({ purpose: 'c', hardware: HW }),
    ).resolves.toMatchObject({ data: { echoed: { problemSummary: null } } });
  });

  it('hardware를 생략하면 저장된 프로필을 쓴다', async () => {
    const stored = {
      availableBytes: 8,
      bandwidthBytesPerSec: 1,
      os: 'darwin' as const,
    };
    const res = await createRecommendHandlers({
      ...deps(),
      getStoredHardware: () => stored,
    }).create({ purpose: 'coding' });

    expect(res).toMatchObject({
      ok: true,
      data: { echoed: { hardware: stored } },
    });
  });

  it('hardware도 저장된 프로필도 없으면 VALIDATION_ERROR로 안내한다', async () => {
    const res = await createRecommendHandlers(deps()).create({
      purpose: 'coding',
    });

    expect(res).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('hardware'),
    });
  });

  it.each([
    [undefined],
    [{}],
    [{ purpose: '' }],
    [{ purpose: 'c', contextLength: 0 }],
    [{ purpose: 'c', limit: 21 }],
    [
      {
        purpose: 'c',
        hardware: { availableBytes: 0, bandwidthBytesPerSec: null },
      },
    ],
    [{ purpose: 'c', hardware: { availableBytes: 1 } }],
    [{ purpose: 'c', hardware: { ...HW, cpuModel: 'secret' } }],
    [{ purpose: 'c', extra: 1 }],
    [{ purpose: 'c', problemSummary: '   ' }],
    [{ purpose: 'c', problemSummary: 'x'.repeat(2001) }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(
      createRecommendHandlers(deps()).create(raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('서비스 예외와 DB 없음은 INTERNAL_ERROR', async () => {
    const broken = createRecommendHandlers({
      ...deps(),
      create: async () => {
        throw new RangeError('기준 데이터 오류');
      },
    });

    for (const handlers of [broken, createRecommendHandlers(null)]) {
      await expect(
        handlers.create({ purpose: 'coding', hardware: HW }),
      ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    }
  });
});
