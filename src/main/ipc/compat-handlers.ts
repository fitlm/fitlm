// compat:estimate 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import { estimateCompatibility } from '../services/compat-service';
import type { SeedModel } from '../seed/models';
import type {
  CompatibilityResponse,
  HardwareInput,
  IpcResult,
} from '../../shared/ipc';
import { hfFailure } from './hf-failure';
import { fail, ok } from './result';
import { HardwareInputSchema } from './recommend-handlers';

// 표 크기를 막는 상한이다. 기준 데이터 모델의 양자화는 많아야 한 자리 수다.
const MAX_QUANTIZATIONS = 20;
const MAX_CONTEXT_LENGTHS = 20;

export const CompatInputSchema = z.strictObject({
  modelId: z.string().min(1),
  quantizations: z.array(z.string().min(1)).min(1).max(MAX_QUANTIZATIONS),
  // recommend:create의 contextLength와 같은 범위다.
  contextLengths: z
    .array(z.number().int().min(1).max(1_048_576))
    .min(1)
    .max(MAX_CONTEXT_LENGTHS),
  hardware: HardwareInputSchema.optional(),
});

export type CompatHandlerDeps = {
  // 기준 데이터에 없으면 후보 넓히기(F1-3)의 hf: id도 찾는다. 없으면 null.
  // Hugging Face에 닿지 못했는데 캐시도 없으면 HfSearchError를 던진다.
  findModel: (modelId: string) => Promise<SeedModel | null>;
  // F3-1이 저장한 사양. 아직 없으면 null.
  getStoredHardware: () => HardwareInput | null;
};

export function createCompatHandlers(deps: CompatHandlerDeps) {
  return {
    async estimate(raw: unknown): Promise<IpcResult<CompatibilityResponse>> {
      const input = CompatInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      const { modelId, quantizations, contextLengths } = input.data;
      try {
        const model = await deps.findModel(modelId);
        if (!model) return fail('MODEL_NOT_FOUND', `modelId=${modelId}`);

        // 같은 값을 여러 번 보내도 한 번씩만 계산한다. 순서는 요청 순서를 따른다.
        const variants: SeedModel['variants'] = [];
        const unknown: string[] = [];
        for (const quantization of new Set(quantizations)) {
          const variant = model.variants.find(
            (v) => v.quantization === quantization,
          );
          if (variant) variants.push(variant);
          else unknown.push(quantization);
        }
        if (unknown.length > 0) {
          return fail(
            'VALIDATION_ERROR',
            `${modelId}에 없는 양자화입니다: ${unknown.join(', ')}`,
          );
        }

        const hardware = input.data.hardware ?? deps.getStoredHardware();
        if (!hardware) {
          return fail(
            'VALIDATION_ERROR',
            '저장된 하드웨어 프로필이 없어 hardware를 함께 보내야 합니다',
          );
        }

        return ok(
          estimateCompatibility({
            model: {
              id: model.id,
              name: model.name,
              numLayers: model.numLayers,
              numKvHeads: model.numKvHeads,
              headDim: model.headDim,
            },
            variants,
            contextLengths: [...new Set(contextLengths)],
            hardware: {
              availableBytes: hardware.availableBytes,
              bandwidthBytesPerSec: hardware.bandwidthBytesPerSec,
            },
          }),
        );
      } catch (e) {
        const failure = hfFailure(e);
        if (failure) return failure;
        log.error('실행 가능 판정 실패', e);
        return fail('INTERNAL_ERROR', '실행 가능 여부를 판정하지 못했습니다');
      }
    },
  };
}
