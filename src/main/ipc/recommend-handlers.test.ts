import { describe, expect, it } from 'vitest';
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
