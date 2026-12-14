// 설치 모델 스캔(F4-1): Ollama `/api/tags`를 카탈로그와 맞춰 installed_models에 반영한다.
import type { OllamaModelInfo } from '../adapters/ollama';
import type {
  InstalledModelRecord,
  InstalledRepository,
} from '../db/installed-repository';
import type { SeedModel } from '../seed/models';
import {
  computeInstalledSyncDiff,
  type CatalogVariantRef,
  type OllamaTagsResponse,
} from './installed-sync';
import { HF_ID_PREFIX, parseHfTag } from './hf-candidates';

export type InstalledScanDeps = {
  listModels: () => Promise<OllamaModelInfo[]>;
  loadCatalogVariants: () => readonly CatalogVariantRef<string>[];
  repository: Pick<InstalledRepository, 'listActive' | 'applyOllamaSyncDiff'>;
  now: () => Date;
};

export type InstalledScanResult = {
  // 스캔 뒤 현재 설치된 항목(ollama·hf 모두). `installed:scan` 응답의 `items`로 쓴다.
  items: InstalledModelRecord[];
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  skippedInvalid: number;
};

/** 기준 데이터 모델에서 `ollamaTag`가 있는 변형만 매칭용 참조로 펼친다. */
export function toCatalogVariants(
  models: readonly SeedModel[],
): CatalogVariantRef<string>[] {
  return models.flatMap((model) =>
    model.variants.flatMap((variant) =>
      variant.ollamaTag === null
        ? []
        : [
            {
              modelId: model.id,
              model: model.name,
              ollamaTag: variant.ollamaTag,
              quantization: variant.quantization,
            },
          ],
    ),
  );
}

// 어댑터 결과를 `/api/tags` 원본 모양으로 되돌려 diff 계산이 한 가지 입력만 받게 한다.
function toTagsResponse(
  models: readonly OllamaModelInfo[],
): OllamaTagsResponse {
  return {
    models: models.map((m) => ({
      name: m.name,
      // 크기를 모르면 diff가 잘못된 항목으로 보고 건너뛴다.
      size: m.sizeBytes ?? Number.NaN,
      digest: m.digest ?? '',
      details:
        m.quantization === null
          ? undefined
          : { quantization_level: m.quantization },
    })),
  };
}

// hf.co/{저장소}:{양자화} → hf:{저장소}. 저장소는 태그에 적힌 대소문자 그대로 쓴다.
// Ollama는 처음 받을 때의 대소문자를 남기므로, 이 id를 후보와 비교하는 곳은 대소문자를 무시해야 한다.
export function matchHfTag(rawTag: string): string | null {
  const parsed = parseHfTag(rawTag);
  return parsed ? `${HF_ID_PREFIX}${parsed.repoId}` : null;
}

export async function scanInstalledModels(
  deps: InstalledScanDeps,
): Promise<InstalledScanResult> {
  // Ollama가 꺼져 있으면 여기서 OllamaError가 나고 DB는 건드리지 않는다.
  const ollamaModels = await deps.listModels();

  // 아래는 await 없이 동기로 이어져, 동시에 스캔이 돌아도 읽기와 쓰기 사이에 다른 스캔이 끼지 않는다.
  const diff = computeInstalledSyncDiff<number, string>({
    tagsResponse: toTagsResponse(ollamaModels),
    catalogVariants: deps.loadCatalogVariants(),
    existingRecords: deps.repository.listActive(),
    nowIso: deps.now().toISOString(),
    // 기준 데이터에 없는 hf.co/{저장소}:{양자화} 태그는 후보 넓히기(F1-3) id로 매칭한다
    matchUnlisted: matchHfTag,
  });
  deps.repository.applyOllamaSyncDiff(diff);

  const updated = diff.upserts.filter((u) => u.existingId !== undefined).length;
  return {
    items: deps.repository.listActive(),
    added: diff.upserts.length - updated,
    updated,
    removed: diff.removals.length,
    unchanged: diff.unchangedCount,
    skippedInvalid: diff.skippedInvalidCount,
  };
}
