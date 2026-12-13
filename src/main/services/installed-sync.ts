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

/**
 * `installed_models`에 upsert할 Ollama 설치 모델 레코드.
 * `ollamaTag`는 Ollama가 준 원문(trim만)이다. 비교할 때만 정규화한다.
 */
export interface InstalledOllamaUpsert<
  TModelId extends string | number = string,
  TId extends string | number = number,
> {
  /**
   * 대소문자·`:latest`만 다른 태그로 이미 저장된 활성 행의 id.
   * 있으면 저장소는 그 행을 UPDATE하고(태그 원문도 갱신), 없을 때만 INSERT한다.
   */
  existingId?: TId;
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
  upserts: InstalledOllamaUpsert<TModelId, TId>[];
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
  // 기준 데이터에 없는 태그의 modelId를 찾는다(선택). Ollama가 준 원문 태그(trim)를 받고,
  // 모르면 null. 후보 넓히기(F1-3)의 hf.co/{저장소}:{양자화} → hf:{저장소} 매칭에 쓴다.
  matchUnlisted?: (rawTag: string) => TModelId | null;
}

interface NormalizedOllamaCandidate<TModelId extends string | number> {
  modelId: TModelId | null;
  model: string;
  // 저장할 값. Ollama가 준 원문(trim만)이며 비교 키는 맵 키로 따로 둔다.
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
 * 비교 키로만 쓴다. 저장·Ollama 요청에는 원문 태그를 쓴다(Ollama는 대소문자를 구분하지 않는다).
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

/**
 * 같은 모델의 활성 행 중 남길 하나를 고른다.
 * 태그 원문이 Ollama 값과 같은 행이 있으면 그 행(갱신 불필요), 없으면 가장 먼저 설치된 행이다.
 */
function pickRecordToKeep<
  TId extends string | number,
  TModelId extends string | number,
>(
  records: readonly ExistingInstalledRecord<TId, TModelId>[],
  candidateTag: string,
): ExistingInstalledRecord<TId, TModelId> {
  const exact = records.find((record) => record.ollamaTag === candidateTag);
  if (exact) {
    return exact;
  }

  return records.reduce((oldest, record) =>
    record.installedAt < oldest.installedAt ? record : oldest,
  );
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
    const modelId = matchedVariant
      ? matchedVariant.modelId
      : (input.matchUnlisted?.(tagModel.name.trim()) ?? null);
    const model = matchedVariant
      ? matchedVariant.model
      : // 표시 이름은 사용자가 보는 값이라 소문자로 바꾸지 않은 원문 태그에서 뽑는다.
        extractModelDisplayName(tagModel.name.trim());
    // 실제 Ollama에 설치된 양자화 레벨을 우선 반영하고, 없으면 기준 데이터 값을 사용한다.
    const quantization =
      normalizeOptionalText(tagModel.details?.quantization_level) ??
      normalizeOptionalText(matchedVariant?.quantization) ??
      null;
    const digest = normalizeOptionalText(tagModel.digest);

    currentCandidates.set(normalizedTag, {
      modelId,
      model,
      // Ollama에 다시 보낼 값이라 원문을 보존한다. 정규화는 비교 키에만 쓴다.
      ollamaTag: tagModel.name.trim(),
      quantization,
      digest,
      sizeBytes: tagModel.size,
    });
  }

  // source === 'hf' 수동 등록 레코드는 Ollama 동기화 대상에서 완전히 제외한다.
  // 삭제된 이력(removedAt)은 비교하지 않는다. 재설치는 새 행으로 들어간다.
  const activeByKey = new Map<
    string,
    ExistingInstalledRecord<TId, TModelId>[]
  >();
  const removals: InstalledRemovalMark<TId>[] = [];
  const markRemoval = (record: ExistingInstalledRecord<TId, TModelId>) => {
    removals.push({
      id: record.id,
      ollamaTag: record.ollamaTag,
      removedAt: normalizedNowIso,
    });
  };

  for (const record of input.existingRecords) {
    if (record.source !== 'ollama' || record.removedAt !== null) {
      continue;
    }

    const normalizedRecordTag = tryNormalizeOllamaTag(record.ollamaTag);
    if (normalizedRecordTag === null) {
      markRemoval(record);
      continue;
    }

    const group = activeByKey.get(normalizedRecordTag);
    if (group) {
      group.push(record);
    } else {
      activeByKey.set(normalizedRecordTag, [record]);
    }
  }

  // 같은 정규화 키의 활성 행이 여럿이면(과거 대소문자 중복 INSERT 버그) 하나만 남긴다.
  // 남기지 않은 행은 먼저 삭제 마킹해야 태그 갱신 UPDATE가 유일 인덱스와 충돌하지 않는다.
  const keptByKey = new Map<string, ExistingInstalledRecord<TId, TModelId>>();
  for (const [key, records] of activeByKey) {
    const candidate = currentCandidates.get(key);
    if (!candidate) {
      records.forEach(markRemoval);
      continue;
    }

    const kept = pickRecordToKeep(records, candidate.ollamaTag);
    keptByKey.set(key, kept);
    for (const record of records) {
      if (record !== kept) {
        markRemoval(record);
      }
    }
  }

  const upserts: InstalledOllamaUpsert<TModelId, TId>[] = [];
  let unchangedCount = 0;

  for (const [key, candidate] of currentCandidates) {
    const existing = keptByKey.get(key);

    if (!existing) {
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
        existingId: existing.id,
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
