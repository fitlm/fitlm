// recommend:explain* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  DEFAULT_CONTEXT_LENGTH,
  DEFAULT_LIMIT,
  PROBLEM_SUMMARY_MAX,
  type RecommendRequest,
} from '../services/recommend-create';
import {
  DecisionRunNotFoundError,
  DecisionRunNotReadyError,
} from '../services/recommend-decide';
import { ChatSessionNotFoundError } from '../services/chat-service';
import {
  RecommendationNotFoundError,
  type RecommendationExplainer,
  type RecommendationRecord,
} from '../services/recommend-explain';
import type {
  DecisionResponse,
  HardwareInput,
  RecommendationResponse,
  ExplanationChunk,
  ExplanationResponse,
  IpcResult,
  RecommendationId,
  TestRunId,
} from '../../shared/ipc';
import { fail, ok } from './result';

const RecommendationIdInputSchema = z.strictObject({
  recommendationId: z.number().int().positive(),
});

export const HardwareInputSchema = z.strictObject({
  availableBytes: z.number().int().positive(),
  bandwidthBytesPerSec: z.number().int().positive().nullable(),
  memoryType: z.enum(['dedicated', 'unified', 'cpu_only']).optional(),
  ramBytes: z.number().int().positive().optional(),
  os: z.enum(['win32', 'darwin', 'linux']).optional(),
  gpus: z.array(z.strictObject({ name: z.string().min(1) })).optional(),
});

export const RecommendInputSchema = z.strictObject({
  purpose: z.string().trim().min(1),
  language: z.string().trim().min(1).optional(),
  // 1M 토큰을 넘는 문맥은 지원하는 기준 데이터 모델이 없다.
  contextLength: z.number().int().min(1).max(1_048_576).optional(),
  limit: z.number().int().min(1).max(20).optional(),
  hardware: HardwareInputSchema.optional(),
  problemSummary: z.string().trim().min(1).max(PROBLEM_SUMMARY_MAX).optional(),
  expandCandidates: z.boolean().optional(),
});

const DecideInputSchema = z.strictObject({
  recommendationId: z.number().int().positive(),
  runId: z.number().int().positive(),
  // 챗봇 비교 단계(F5-3)에서 부르면 결정을 그 세션에 남긴다
  sessionId: z.number().int().positive().optional(),
});

export type RecommendHandlerDeps = {
  create: (request: RecommendRequest) => Promise<RecommendationResponse>;
  // F3-1이 저장한 프로필. 아직 없으면 null.
  getStoredHardware: () => HardwareInput | null;
  explainer: Pick<RecommendationExplainer, 'explain' | 'cancel'>;
  getRecommendation: (id: RecommendationId) => RecommendationRecord | null;
  onChunk: (chunk: ExplanationChunk) => void;
  decide: (input: {
    recommendationId: RecommendationId;
    runId: TestRunId;
    sessionId?: number;
  }) => Promise<DecisionResponse>;
};

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export function createRecommendHandlers(deps: RecommendHandlerDeps | null) {
  return {
    async create(raw: unknown): Promise<IpcResult<RecommendationResponse>> {
      const input = RecommendInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        const hardware = input.data.hardware ?? deps.getStoredHardware();
        if (!hardware) {
          // F3-1(사양 감지)이 아직 프로필을 저장하지 않았으면 입력으로 받아야 한다.
          return fail(
            'VALIDATION_ERROR',
            '저장된 하드웨어 프로필이 없어 hardware를 함께 보내야 합니다',
          );
        }
        // Gemini 실패는 서비스가 규칙으로 대체하므로 여기까지 오는 것은 데이터·저장 문제다.
        return ok(
          await deps.create({
            purpose: input.data.purpose,
            language: input.data.language ?? null,
            contextLength: input.data.contextLength ?? DEFAULT_CONTEXT_LENGTH,
            limit: input.data.limit ?? DEFAULT_LIMIT,
            hardware,
            problemSummary: input.data.problemSummary ?? null,
            expandCandidates: input.data.expandCandidates ?? false,
          }),
        );
      } catch (e) {
        log.error('추천 생성 실패', e);
        return fail('INTERNAL_ERROR', '추천을 만들지 못했습니다');
      }
    },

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

    async decide(raw: unknown): Promise<IpcResult<DecisionResponse>> {
      const input = DecideInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        // Gemini 실패는 서비스가 규칙으로 대체하므로 여기까지 오는 것은 입력·데이터 문제다.
        return ok(await deps.decide(input.data));
      } catch (e) {
        if (
          e instanceof RecommendationNotFoundError ||
          e instanceof DecisionRunNotFoundError ||
          e instanceof DecisionRunNotReadyError ||
          e instanceof ChatSessionNotFoundError
        ) {
          return fail(e.code, e.message);
        }
        log.error('최종 모델 결정 실패', e);
        return fail('INTERNAL_ERROR', '최종 모델을 정하지 못했습니다');
      }
    },
  };
}
