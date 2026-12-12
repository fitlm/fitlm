// models:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
// 기준 데이터만 읽으므로 user.db를 열지 못해도 동작한다.
import { z } from 'zod';
import { HfSearchError } from '../adapters/hf-search';
import { UpstreamError } from '../adapters/upstream-error';
import { log } from '../logger';
import type { SeedModel } from '../seed/models';
import { isHfModelId } from '../services/hf-candidates';
import { getModel, listModels } from '../services/model-catalog';
import type { ModelCardDeps } from '../services/model-card';
import { getModelCard } from '../services/model-card';
import type {
  IpcResult,
  ModelCard,
  ModelDetail,
  ModelSummary,
} from '../../shared/ipc';
import { fail, ok } from './result';

// 허용 값 목록이 아직 정해지지 않아(docs/db-schema.md 11장) 빈 문자열만 막는다.
export const ModelListInputSchema = z
  .strictObject({
    purpose: z.string().trim().min(1).optional(),
    language: z.string().trim().min(1).optional(),
  })
  .optional()
  .transform((input) => input ?? {});

const ModelGetInputSchema = z.strictObject({
  modelId: z.string().min(1),
});

// models·now·warn은 핸들러가 채운다.
export type ModelCardSources = Omit<ModelCardDeps, 'models' | 'now' | 'warn'>;

// 후보 넓히기(F1-3)로 찾은 hf: 모델을 다시 읽는다. 없으면 null, 닿지 못하면 HfSearchError.
export type HfModelLookup = (modelId: string) => Promise<SeedModel | null>;

// 기준 데이터에 없으면 hf: id만 Hugging Face 캐시·조회로 찾는다(목록 F1-1에는 넣지 않는다).
async function resolveModels(
  loadModels: () => SeedModel[],
  lookupHf: HfModelLookup | undefined,
  modelId: string,
): Promise<SeedModel[]> {
  const models = loadModels();
  if (models.some((m) => m.id === modelId)) return models;
  if (!lookupHf || !isHfModelId(modelId)) return models;
  const hf = await lookupHf(modelId);
  return hf ? [...models, hf] : models;
}

function hfFailure(e: unknown): IpcResult<never> | null {
  if (!(e instanceof HfSearchError)) return null;
  return e.status === 429
    ? fail(
        'UPSTREAM_RATE_LIMITED',
        'Hugging Face 요청이 많아 잠시 후 다시 시도해 주세요',
      )
    : fail('NETWORK_UNAVAILABLE', 'Hugging Face에 연결하지 못했습니다');
}

export function createModelsHandlers(
  loadModels: () => SeedModel[],
  cardSources?: ModelCardSources,
  lookupHf?: HfModelLookup,
) {
  return {
    async list(raw: unknown): Promise<IpcResult<{ items: ModelSummary[] }>> {
      const input = ModelListInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      try {
        return ok(listModels(loadModels(), input.data));
      } catch (e) {
        // 기준 데이터 검증 실패. 빌드에 포함된 JSON이 잘못된 경우라 시드 테스트로 막아야 한다.
        log.error('모델 목록 조회 실패', e);
        return fail('INTERNAL_ERROR', '모델 목록을 불러오지 못했습니다');
      }
    },

    async get(raw: unknown): Promise<IpcResult<ModelDetail>> {
      const input = ModelGetInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      try {
        const models = await resolveModels(
          loadModels,
          lookupHf,
          input.data.modelId,
        );
        const model = getModel(models, input.data.modelId);
        return model
          ? ok(model)
          : fail('MODEL_NOT_FOUND', `modelId=${input.data.modelId}`);
      } catch (e) {
        const failure = hfFailure(e);
        if (failure) return failure;
        log.error('모델 상세 조회 실패', e);
        return fail('INTERNAL_ERROR', '모델을 불러오지 못했습니다');
      }
    },

    async getCard(raw: unknown): Promise<IpcResult<ModelCard>> {
      const input = ModelGetInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!cardSources) {
        return fail('INTERNAL_ERROR', '모델 카드를 불러올 수 없습니다');
      }
      try {
        const card = await getModelCard(
          {
            ...cardSources,
            models: await resolveModels(
              loadModels,
              lookupHf,
              input.data.modelId,
            ),
            now: () => new Date(),
            warn: log.warn,
          },
          input.data.modelId,
        );
        return card
          ? ok(card)
          : fail('MODEL_NOT_FOUND', `modelId=${input.data.modelId}`);
      } catch (e) {
        const failure = hfFailure(e);
        if (failure) return failure;
        if (e instanceof UpstreamError && e.code === 'UPSTREAM_RATE_LIMITED') {
          return fail(
            'UPSTREAM_RATE_LIMITED',
            'Hugging Face 요청이 많아 잠시 후 다시 시도해 주세요',
          );
        }
        log.error('모델 카드 조회 실패', e);
        return fail('INTERNAL_ERROR', '모델 카드를 불러오지 못했습니다');
      }
    },
  };
}
