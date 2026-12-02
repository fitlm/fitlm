// recommend:explain* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  RecommendationNotFoundError,
  type RecommendationExplainer,
  type RecommendationRecord,
} from '../services/recommend-explain';
import type {
  ExplanationChunk,
  ExplanationResponse,
  IpcResult,
  RecommendationId,
} from '../../shared/ipc';
import { fail, ok } from './result';

const RecommendationIdInputSchema = z.strictObject({
  recommendationId: z.number().int().positive(),
});

export type RecommendHandlerDeps = {
  explainer: Pick<RecommendationExplainer, 'explain' | 'cancel'>;
  getRecommendation: (id: RecommendationId) => RecommendationRecord | null;
  onChunk: (chunk: ExplanationChunk) => void;
};

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export function createRecommendHandlers(deps: RecommendHandlerDeps | null) {
  return {
    async explain(raw: unknown): Promise<IpcResult<ExplanationResponse>> {
      const input = RecommendationIdInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(
          await deps.explainer.explain(
            input.data.recommendationId,
            deps.onChunk,
          ),
        );
      } catch (e) {
        if (e instanceof RecommendationNotFoundError) {
          return fail(e.code, e.message);
        }
        log.error('추천 이유 생성 실패', e);
        return fail('INTERNAL_ERROR', '추천 이유를 만들지 못했습니다');
      }
    },

    async cancel(raw: unknown): Promise<IpcResult<null>> {
      const input = RecommendationIdInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      const { recommendationId } = input.data;
      if (deps.explainer.cancel(recommendationId)) return ok(null);
      try {
        // 이미 끝난 생성의 취소는 결과가 같으므로 성공으로 본다.
        return deps.getRecommendation(recommendationId)
          ? ok(null)
          : fail(
              'RECOMMENDATION_NOT_FOUND',
              `recommendationId=${recommendationId}`,
            );
      } catch (e) {
        log.error('추천 이유 취소 확인 실패', e);
        return fail('INTERNAL_ERROR', '추천 이유 생성을 취소하지 못했습니다');
      }
    },
  };
}
