/** Ollama `/api/tags` 응답 내 모델 세부 메타데이터. */
export interface OllamaModelDetails {
  parent_model?: string;
  format?: string;
  family?: string;
  families?: string[];
  parameter_size?: string;
  quantization_level?: string;
}

/** Ollama `GET /api/tags` 응답의 개별 설치 모델 항목. */
export interface OllamaTagModel {
  name: string;
  model?: string;
  modified_at?: string;
  size: number;
  digest: string;
  details?: OllamaModelDetails;
}

/** Ollama `GET /api/tags` 응답 페이로드. */
export interface OllamaTagsResponse {
  models: readonly OllamaTagModel[];
}

/** 기준 데이터(`src/main/seed/models.json`)의 모델 양자화 변형 참조 정보. */
export interface CatalogVariantRef<TModelId extends string | number = string> {
  modelId: TModelId;
  model: string;
  ollamaTag: string | null;
  quantization?: string | null;
}

/** `user.db`의 `installed_models` 기존 저장 레코드 구조. */
export interface ExistingInstalledRecord<
  TId extends string | number = number,
  TModelId extends string | number = string,
> {
  id: TId;
  modelId: TModelId | null;
  model: string;
  ollamaTag: string | null;
  quantization: string | null;
  revisionSha: string | null;
  digest: string | null;
  installedAt: string;
  source: 'ollama' | 'hf';
  sizeBytes: number;
  filePath: string | null;
  removedAt: string | null;
}

/** `installed_models`에 upsert할 Ollama 설치 모델 레코드. */
export interface InstalledOllamaUpsert<
  TModelId extends string | number = string,
> {
  modelId: TModelId | null;
  model: string;
  ollamaTag: string;
  quantization: string | null;
  revisionSha: null;
  digest: string | null;
  installedAt: string;
  source: 'ollama';
  sizeBytes: number;
  filePath: null;
  removedAt: null;
}

/** Ollama 목록에서 사라진 기존 레코드에 `removedAt`을 기록하기 위한 마킹 항목. */
export interface InstalledRemovalMark<TId extends string | number = number> {
  id: TId;
  ollamaTag: string | null;
  removedAt: string;
}

/** 설치 모델 동기화 diff 계산 결과. */
export interface InstalledSyncDiff<
  TId extends string | number = number,
  TModelId extends string | number = string,
> {
  upserts: InstalledOllamaUpsert<TModelId>[];
  removals: InstalledRemovalMark<TId>[];
  unchangedCount: number;
  skippedInvalidCount: number;
}

/** `computeInstalledSyncDiff` 입력 파라미터. */
export interface InstalledSyncInput<
  TId extends string | number = number,
  TModelId extends string | number = string,
> {
  tagsResponse: OllamaTagsResponse;
  catalogVariants: readonly CatalogVariantRef<TModelId>[];
  existingRecords: readonly ExistingInstalledRecord<TId, TModelId>[];
  nowIso: string;
}

interface NormalizedOllamaCandidate<TModelId extends string | number> {
  modelId: TModelId | null;
  model: string;
  ollamaTag: string;
  quantization: string | null;
  digest: string | null;
  sizeBytes: number;
}

function normalizeOptionalText(
  value: string | null | undefined,
): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Ollama 모델 태그를 trim·소문자화하고, 마지막 `/` 뒤에 `:tag`가 없으면
 * `:latest`를 붙여 정규화한다. (`localhost:5000/org/model` 포트 오판 방지)
 */
export function normalizeOllamaTag(rawTag: string): string {
  const trimmed = rawTag.trim().toLowerCase();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    throw new RangeError(
      'Ollama 모델 태그는 비어 있거나 내부 공백을 포함할 수 없습니다.',
    );
  }

  const lastSlashIndex = trimmed.lastIndexOf('/');
  if (lastSlashIndex === trimmed.length - 1) {
    throw new RangeError('Ollama 모델 태그는 슬래시(/)로 끝날 수 없습니다.');
  }

  const lastColonIndex = trimmed.lastIndexOf(':');
  if (lastColonIndex === trimmed.length - 1) {
    throw new RangeError(
      'Ollama 모델 태그의 콜론(:) 뒤 태그명이 비어 있습니다.',
    );
  }

  if (lastColonIndex === lastSlashIndex + 1) {
    throw new RangeError('Ollama 모델 태그의 모델명이 비어 있습니다.');
  }

  // 마지막 '/' 이후에 ':'가 있을 때만 태그 구분자로 간주한다.
  if (lastColonIndex <= lastSlashIndex) {
    return `${trimmed}:latest`;
  }

  return trimmed;
}

function tryNormalizeOllamaTag(
  rawTag: string | null | undefined,
): string | null {
  if (typeof rawTag !== 'string') {
    return null;
  }

  try {
    return normalizeOllamaTag(rawTag);
  } catch {
    return null;
  }
}

/**
 * 정규화된 Ollama 태그에서 마지막 `/` 뒤의 `:tag` 접미사를 제거해 표시 이름을 추출한다.
 */
export function extractModelDisplayName(normalizedTag: string): string {
  const trimmed = normalizedTag.trim();
  if (trimmed.length === 0) {
    throw new RangeError('모델 표시 이름을 추출할 태그가 비어 있습니다.');
  }

  const lastSlashIndex = trimmed.lastIndexOf('/');
  const lastColonIndex = trimmed.lastIndexOf(':');

  if (lastColonIndex > lastSlashIndex + 1) {
    return trimmed.slice(0, lastColonIndex);
  }

  return trimmed;
}

function hasOllamaRecordChanged<
  TId extends string | number,
  TModelId extends string | number,
>(
  existing: ExistingInstalledRecord<TId, TModelId>,
  candidate: NormalizedOllamaCandidate<TModelId>,
): boolean {
  return (
    existing.ollamaTag !== candidate.ollamaTag ||
    existing.modelId !== candidate.modelId ||
    existing.model !== candidate.model ||
    existing.quantization !== candidate.quantization ||
    existing.digest !== candidate.digest ||
    existing.sizeBytes !== candidate.sizeBytes
  );
}

/**
 * Ollama `/api/tags` 응답, 기준 데이터(`models.json`) 변형 목록, 기존 `installed_models` 레코드를 비교해
 * 반영할 upsert 목록과 삭제 마킹(`removedAt`) diff를 계산한다.
 */
export function computeInstalledSyncDiff<
  TId extends string | number = number,
  TModelId extends string | number = string,
>(input: InstalledSyncInput<TId, TModelId>): InstalledSyncDiff<TId, TModelId> {
  const normalizedNowIso = input.nowIso.trim();
  if (normalizedNowIso.length === 0) {
    throw new RangeError('동기화 기준 시각(nowIso)은 비어 있을 수 없습니다.');
  }

  const variantByTag = new Map<string, CatalogVariantRef<TModelId>>();
  for (const variant of input.catalogVariants) {
    const normalizedVariantTag = tryNormalizeOllamaTag(variant.ollamaTag);
    if (normalizedVariantTag === null) {
      continue;
    }
    if (!variantByTag.has(normalizedVariantTag)) {
      variantByTag.set(normalizedVariantTag, variant);
    }
  }

  const currentCandidates = new Map<
    string,
    NormalizedOllamaCandidate<TModelId>
  >();
  let skippedInvalidCount = 0;

  for (const tagModel of input.tagsResponse.models) {
    if (
      typeof tagModel.name !== 'string' ||
      !Number.isSafeInteger(tagModel.size) ||
      tagModel.size <= 0
    ) {
      skippedInvalidCount += 1;
      continue;
    }

    const normalizedTag = tryNormalizeOllamaTag(tagModel.name);
    if (normalizedTag === null) {
      skippedInvalidCount += 1;
      continue;
    }

    if (currentCandidates.has(normalizedTag)) {
      continue;
    }

    const matchedVariant = variantByTag.get(normalizedTag);
    const modelId = matchedVariant ? matchedVariant.modelId : null;
    const model = matchedVariant
      ? matchedVariant.model
      : extractModelDisplayName(normalizedTag);
    // 실제 Ollama에 설치된 양자화 레벨을 우선 반영하고, 없으면 기준 데이터 값을 사용한다.
    const quantization =
      normalizeOptionalText(tagModel.details?.quantization_level) ??
      normalizeOptionalText(matchedVariant?.quantization) ??
      null;
    const digest = normalizeOptionalText(tagModel.digest);

    currentCandidates.set(normalizedTag, {
      modelId,
      model,
      ollamaTag: normalizedTag,
      quantization,
      digest,
      sizeBytes: tagModel.size,
    });
  }

  // source === 'hf' 수동 등록 레코드는 Ollama 동기화 대상에서 완전히 제외한다.
  const existingOllamaByTag = new Map<
    string,
    ExistingInstalledRecord<TId, TModelId>
  >();
  const removals: InstalledRemovalMark<TId>[] = [];

  for (const record of input.existingRecords) {
    if (record.source !== 'ollama') {
      continue;
    }

    const normalizedRecordTag = tryNormalizeOllamaTag(record.ollamaTag);
    if (normalizedRecordTag === null) {
      if (record.removedAt === null) {
        removals.push({
          id: record.id,
          ollamaTag: record.ollamaTag,
          removedAt: normalizedNowIso,
        });
      }
      continue;
    }

    const prev = existingOllamaByTag.get(normalizedRecordTag);
    // 동일 태그의 이력이 복수 존재할 경우 활성 레코드를 비교 기준으로 우선한다.
    if (!prev || (prev.removedAt !== null && record.removedAt === null)) {
      existingOllamaByTag.set(normalizedRecordTag, record);
    }

    if (
      record.removedAt === null &&
      !currentCandidates.has(normalizedRecordTag)
    ) {
      removals.push({
        id: record.id,
        ollamaTag: record.ollamaTag,
        removedAt: normalizedNowIso,
      });
    }
  }

  const upserts: InstalledOllamaUpsert<TModelId>[] = [];
  let unchangedCount = 0;

  for (const candidate of currentCandidates.values()) {
    const existing = existingOllamaByTag.get(candidate.ollamaTag);

    if (!existing || existing.removedAt !== null) {
      upserts.push({
        modelId: candidate.modelId,
        model: candidate.model,
        ollamaTag: candidate.ollamaTag,
        quantization: candidate.quantization,
        revisionSha: null,
        digest: candidate.digest,
        installedAt: normalizedNowIso,
        source: 'ollama',
        sizeBytes: candidate.sizeBytes,
        filePath: null,
        removedAt: null,
      });
      continue;
    }

    if (hasOllamaRecordChanged(existing, candidate)) {
      upserts.push({
        modelId: candidate.modelId,
        model: candidate.model,
        ollamaTag: candidate.ollamaTag,
        quantization: candidate.quantization,
        revisionSha: null,
        digest: candidate.digest,
        installedAt: existing.installedAt,
        source: 'ollama',
        sizeBytes: candidate.sizeBytes,
        filePath: null,
        removedAt: null,
      });
      continue;
    }

    unchangedCount += 1;
  }

  return {
    upserts,
    removals,
    unchangedCount,
    skippedInvalidCount,
  };
}
