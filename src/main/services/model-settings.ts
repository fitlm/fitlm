// F4-6 모델 실행 설정. 저장 전 범위를 검증하고, 해결 대화(F5-4)·비교 플레이그라운드(F1-10)가 쓸 값을 읽어 준다.
// 테스트(F1-6)는 두 모델을 같은 조건으로 재야 하므로 쓰지 않는다. electron을 import하지 않아 IPC 없이 테스트한다.
import type { OllamaShowResult } from '../adapters/ollama';
import type { ModelSettingsRepository } from '../db/model-settings-repository';
import { log } from '../logger';
import type { SeedModel } from '../seed/models';
import type {
  ModelSettingsResponse,
  ModelSettingsSetRequest,
} from '../../shared/ipc';
import { HF_ID_PREFIX, HF_QUANTIZATIONS, parseHfTag } from './hf-candidates';
import { InstalledNotFoundError } from './installed-remove';
import { normalizeOllamaTag } from './installed-sync';

// 명세 F4-6의 문맥 길이 하한. db-schema 6.9의 CHECK와 같다.
export const NUM_CTX_MIN = 1024;
// 앱 전체의 문맥 길이 최대(추천 입력·호환 판정과 같다). 모델 상한을 모르거나 이보다 커도 넘지 않는다.
// 메모리 미리 보기(compat:estimate)가 이보다 큰 값을 받지 않고, 터무니없는 값이 Ollama로 가지 않게 한다.
export const NUM_CTX_MAX = 1_048_576;

export class ModelSettingsValidationError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ModelSettingsValidationError';
  }
}

export type ModelSettingsServiceDeps = {
  repo: ModelSettingsRepository;
  loadModels: () => SeedModel[];
  // 카탈로그 밖 모델의 상한을 읽는다. 없는 모델이면 null, Ollama가 꺼져 있으면 OllamaError를 던진다.
  showModel: (ollamaTag: string) => Promise<OllamaShowResult | null>;
};

type CatalogVariant = {
  modelId: string;
  quantization: string;
  maxContext: number;
};

function findCatalogVariant(
  models: readonly SeedModel[],
  ollamaTag: string,
): CatalogVariant | null {
  const wanted = normalizeOllamaTag(ollamaTag);
  for (const model of models) {
    for (const variant of model.variants) {
      if (
        variant.ollamaTag !== null &&
        normalizeOllamaTag(variant.ollamaTag) === wanted
      ) {
        return {
          modelId: model.id,
          quantization: variant.quantization,
          maxContext: model.maxContext,
        };
      }
    }
  }
  return null;
}

type PreviewTarget = { modelId: string; quantization: string };

// hf.co/{저장소}:{양자화} 태그를 메모리 미리 보기(compat:estimate)에 넘길 hf: id와 양자화로 바꾼다(F1-3).
// compat:estimate는 양자화 이름을 그대로 비교하므로 후보 넓히기가 쓰는 이름(Q4_K_M 등)으로 맞추고,
// 후보 넓히기가 다루지 않는 양자화(IQ4_XS 등)면 판정할 수 없어 null이다.
function hfPreviewTarget(ollamaTag: string): PreviewTarget | null {
  const parsed = parseHfTag(ollamaTag);
  if (!parsed) return null;
  const wanted = parsed.quantization.toUpperCase();
  const quantization = HF_QUANTIZATIONS.find((q) => q === wanted);
  return quantization
    ? { modelId: `${HF_ID_PREFIX}${parsed.repoId}`, quantization }
    : null;
}

function previewTargetOf(
  catalog: CatalogVariant | null,
  ollamaTag: string,
): PreviewTarget | null {
  return catalog
    ? { modelId: catalog.modelId, quantization: catalog.quantization }
    : hfPreviewTarget(ollamaTag);
}

// 모델이 알려 준 상한을 앱 최대로 자른다. 모르면 null 그대로 둔다(응답에서 "모름"을 알리려고).
function capMax(max: number | null): number | null {
  return max === null ? null : Math.min(max, NUM_CTX_MAX);
}

function checkNumCtx(numCtx: number, max: number | null): void {
  const upper = max ?? NUM_CTX_MAX;
  if (Number.isInteger(numCtx) && numCtx >= NUM_CTX_MIN && numCtx <= upper) {
    return;
  }
  throw new ModelSettingsValidationError(
    `문맥 길이는 ${NUM_CTX_MIN}~${upper} 사이의 정수여야 합니다`,
  );
}

export class ModelSettingsService {
  constructor(private readonly deps: ModelSettingsServiceDeps) {}

  async get(ollamaTag: string): Promise<ModelSettingsResponse> {
    const tag = ollamaTag.trim();
    const catalog = findCatalogVariant(this.deps.loadModels(), tag);
    const max = capMax(
      catalog ? catalog.maxContext : await this.tryOllamaMax(tag),
    );
    return this.toResponse(tag, catalog, max, this.deps.repo.get(tag)?.numCtx);
  }

  /**
   * 값을 검증한 뒤 일부만 저장한다. 범위 밖이면 ModelSettingsValidationError.
   * 카탈로그 밖 모델에 값을 넣을 때는 상한을 Ollama에 물어야 해서, 모델이 없으면 InstalledNotFoundError,
   * Ollama가 꺼져 있으면 OllamaError를 던진다. 기본값으로 되돌리기(null)는 상한이 필요 없어 막지 않는다.
   */
  async set(input: ModelSettingsSetRequest): Promise<ModelSettingsResponse> {
    const tag = input.ollamaTag.trim();
    const { numCtx } = input.settings;
    const catalog = findCatalogVariant(this.deps.loadModels(), tag);
    let max: number | null;
    if (catalog) {
      max = catalog.maxContext;
    } else if (numCtx === undefined || numCtx === null) {
      max = await this.tryOllamaMax(tag);
    } else {
      const shown = await this.deps.showModel(tag);
      if (!shown) throw new InstalledNotFoundError(tag);
      // Ollama가 상한을 알려 주지 않는 모델은 앱 최대(NUM_CTX_MAX)까지 받는다
      max = shown.contextLength;
    }
    max = capMax(max);
    if (numCtx !== undefined && numCtx !== null) checkNumCtx(numCtx, max);
    const saved = this.deps.repo.update(tag, input.settings);
    return this.toResponse(tag, catalog, max, saved.numCtx);
  }

  /**
   * 생성 요청에 넣을 문맥 길이. 저장한 값이 없으면 null이고, 호출하는 쪽이 자기 기본값을 쓴다.
   * 설정을 읽지 못해도 대화는 이어 가야 하므로 오류는 로그만 남기고 null을 돌려준다.
   */
  numCtxFor(ollamaTag: string): number | null {
    try {
      return this.deps.repo.get(ollamaTag)?.numCtx ?? null;
    } catch (e) {
      log.warn('모델 실행 설정을 읽지 못해 기본 문맥 길이를 씁니다', e);
      return null;
    }
  }

  // 조회는 Ollama가 꺼져 있어도 저장된 값을 보여 줘야 하므로 상한만 비운다.
  private async tryOllamaMax(ollamaTag: string): Promise<number | null> {
    try {
      return (await this.deps.showModel(ollamaTag))?.contextLength ?? null;
    } catch (e) {
      log.warn('Ollama에서 문맥 길이 상한을 읽지 못했습니다', e);
      return null;
    }
  }

  private toResponse(
    ollamaTag: string,
    catalog: CatalogVariant | null,
    max: number | null,
    numCtx: number | null | undefined,
  ): ModelSettingsResponse {
    const preview = previewTargetOf(catalog, ollamaTag);
    return {
      ollamaTag,
      settings: { numCtx: numCtx ?? null },
      numCtxRange: { min: NUM_CTX_MIN, max },
      modelId: preview?.modelId ?? null,
      quantization: preview?.quantization ?? null,
    };
  }
}
