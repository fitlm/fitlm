/**
 * FP16 KV 캐시의 원소당 바이트 크기.
 */
export const KV_CACHE_BYTES_PER_ELEMENT = 2;

/**
 * 표준 어텐션의 K·V 텐서 개수.
 */
export const KV_CACHE_TENSOR_COUNT = 2;

/**
 * 기능명세서 F3-4 기준 런타임 고정 오버헤드(512 MiB).
 */
export const RUNTIME_OVERHEAD_BASE_BYTES = 536_870_912;

/**
 * 기능명세서 F3-4 기준 파일 크기 비례 런타임 오버헤드 비율(%).
 */
export const RUNTIME_OVERHEAD_FILE_RATIO_PCT = 5;

/**
 * 여유 실행(`ok`)으로 판정하는 최대 메모리 사용률(%).
 */
export const OK_USAGE_THRESHOLD_PCT = 85;

/**
 * 타이트 실행(`tight`)으로 판정하는 최대 메모리 사용률(%).
 */
export const TIGHT_USAGE_THRESHOLD_PCT = 100;

const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const KV_CACHE_BYTES_PER_UNIT_BIGINT = BigInt(
  KV_CACHE_TENSOR_COUNT * KV_CACHE_BYTES_PER_ELEMENT,
);
const RUNTIME_OVERHEAD_BASE_BIGINT = BigInt(RUNTIME_OVERHEAD_BASE_BYTES);
const RUNTIME_OVERHEAD_FILE_RATIO_PCT_BIGINT = BigInt(
  RUNTIME_OVERHEAD_FILE_RATIO_PCT,
);
const OK_USAGE_THRESHOLD_PCT_BIGINT = BigInt(OK_USAGE_THRESHOLD_PCT);
const PERCENT_DENOMINATOR_BIGINT = 100n;

export type CompatibilityStatus = 'ok' | 'tight' | 'no';

export interface KvCacheSpec {
  numLayers: number;
  numKvHeads: number;
  headDim: number;
}

export interface CompatibilityModel<
  TId extends string | number = number,
> extends KvCacheSpec {
  id: TId;
  name: string;
}

export interface ModelVariantSpec {
  quantization: string;
  fileSizeBytes: number;
}

export interface HardwareMemorySpec {
  availableBytes: number;
  /**
   * 메모리 대역폭(십진 바이트/초, GB/s × 10⁹). 미확인 시 null.
   */
  bandwidthBytesPerSec: number | null;
}

export interface CompatibilityEstimate {
  quantization: string;
  contextLength: number;
  requiredBytes: number;
  usagePct: number;
  status: CompatibilityStatus;
  estTokensPerSec: number | null;
}

export interface CompatibilityResponse<TId extends string | number = number> {
  modelId: TId;
  model: string;
  availableBytes: number;
  estimates: CompatibilityEstimate[];
}

export interface EstimateVariantInput {
  model: KvCacheSpec;
  variant: ModelVariantSpec;
  contextLength: number;
  hardware: HardwareMemorySpec;
}

export interface EstimateCompatibilityInput<
  TId extends string | number = number,
> {
  model: CompatibilityModel<TId>;
  variants: readonly ModelVariantSpec[];
  contextLengths: readonly number[];
  hardware: HardwareMemorySpec;
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(
      `${name}은(는) 1 이상의 안전 정수여야 합니다: ${value}`,
    );
  }
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${name}은(는) 0 이상의 안전 정수여야 합니다: ${value}`,
    );
  }
}

function assertNonEmptyString(value: string, name: string): void {
  if (value.trim().length === 0) {
    throw new RangeError(`${name}은(는) 비어 있을 수 없습니다`);
  }
}

function assertModelId(id: string | number): void {
  if (typeof id === 'string') {
    assertNonEmptyString(id, 'model.id');
    return;
  }
  assertPositiveInteger(id, 'model.id');
}

function assertFiniteResult(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} 계산 결과가 유한수 범위를 벗어났습니다`);
  }
}

function toSafeInteger(value: bigint, name: string): number {
  if (value < 0n || value > MAX_SAFE_INTEGER_BIGINT) {
    throw new RangeError(`${name} 계산 결과가 안전 정수 범위를 벗어났습니다`);
  }
  return Number(value);
}

function assertKvCacheSpec(spec: KvCacheSpec): void {
  assertPositiveInteger(spec.numLayers, 'numLayers');
  assertPositiveInteger(spec.numKvHeads, 'numKvHeads');
  assertPositiveInteger(spec.headDim, 'headDim');
}

function assertVariantSpec(variant: ModelVariantSpec): void {
  assertNonEmptyString(variant.quantization, 'quantization');
  assertPositiveInteger(variant.fileSizeBytes, 'fileSizeBytes');
}

function assertHardwareMemorySpec(hardware: HardwareMemorySpec): void {
  assertPositiveInteger(hardware.availableBytes, 'availableBytes');
  if (hardware.bandwidthBytesPerSec !== null) {
    assertPositiveInteger(
      hardware.bandwidthBytesPerSec,
      'bandwidthBytesPerSec',
    );
  }
}

function computeKvCacheBytesBigInt(
  spec: KvCacheSpec,
  contextLength: number,
): bigint {
  return (
    KV_CACHE_BYTES_PER_UNIT_BIGINT *
    BigInt(spec.numLayers) *
    BigInt(contextLength) *
    BigInt(spec.numKvHeads) *
    BigInt(spec.headDim)
  );
}

function computeRuntimeOverheadBytesBigInt(fileSizeBytes: number): bigint {
  // 부동소수점 fileSizeBytes * 0.05의 이진 표현 오차 없이 정수 올림을 계산한다.
  return (
    RUNTIME_OVERHEAD_BASE_BIGINT +
    (BigInt(fileSizeBytes) * RUNTIME_OVERHEAD_FILE_RATIO_PCT_BIGINT +
      (PERCENT_DENOMINATOR_BIGINT - 1n)) /
      PERCENT_DENOMINATOR_BIGINT
  );
}

function classifyCompatibilityStatusBigInt(
  requiredBytes: bigint,
  availableBytes: bigint,
): CompatibilityStatus {
  // 교차 곱셈으로 비교하면 85%·100% 경계에서 부동소수점 엡실론 없이 판정할 수 있다.
  if (
    requiredBytes * PERCENT_DENOMINATOR_BIGINT <=
    availableBytes * OK_USAGE_THRESHOLD_PCT_BIGINT
  ) {
    return 'ok';
  }
  if (requiredBytes <= availableBytes) {
    return 'tight';
  }
  return 'no';
}

function roundRatioToOneDecimal(
  numerator: bigint,
  denominator: bigint,
): number {
  const tenths = (numerator * 20n + denominator) / (denominator * 2n);
  let result: number;
  if (tenths <= MAX_SAFE_INTEGER_BIGINT) {
    result = Number(tenths) / 10;
  } else {
    // tenths가 안전 정수를 넘을 때 Number(tenths)의 조기 반올림 뒤 / 10으로 거짓 소수가 생기는 것을 막는다.
    const whole = tenths / 10n;
    const frac = tenths % 10n;
    result = frac === 0n ? Number(whole) : Number(`${whole}.${frac}`);
  }
  assertFiniteResult(result, 'rounded');
  return result;
}

function computeTokensPerSec(
  bandwidthBytesPerSec: number | null,
  fileSizeBytes: number,
): number | null {
  if (bandwidthBytesPerSec === null) {
    return null;
  }
  const tokensPerSec = bandwidthBytesPerSec / fileSizeBytes;
  assertFiniteResult(tokensPerSec, 'estTokensPerSec');
  return tokensPerSec;
}

function roundTokensPerSec(
  bandwidthBytesPerSec: number | null,
  fileSizeBytesBigInt: bigint,
): number | null {
  if (bandwidthBytesPerSec === null) {
    return null;
  }
  return roundRatioToOneDecimal(
    BigInt(bandwidthBytesPerSec),
    fileSizeBytesBigInt,
  );
}

interface BuildEstimateParams {
  quantization: string;
  contextLength: number;
  fileSizeBytesBigInt: bigint;
  kvCacheBytesBigInt: bigint;
  overheadBytesBigInt: bigint;
  availableBytesBigInt: bigint;
  estTokensPerSec: number | null;
}

function buildCompatibilityEstimate(
  params: BuildEstimateParams,
): CompatibilityEstimate {
  const requiredBytesBigInt =
    params.fileSizeBytesBigInt +
    params.kvCacheBytesBigInt +
    params.overheadBytesBigInt;
  const requiredBytes = toSafeInteger(requiredBytesBigInt, 'requiredBytes');

  // 반올림 전 원시 비율로 판정해야 85.04%·100.04% 같은 경계 초과가 오분류되지 않는다.
  const status = classifyCompatibilityStatusBigInt(
    requiredBytesBigInt,
    params.availableBytesBigInt,
  );
  const usagePct = roundRatioToOneDecimal(
    requiredBytesBigInt * PERCENT_DENOMINATOR_BIGINT,
    params.availableBytesBigInt,
  );

  return {
    quantization: params.quantization,
    contextLength: params.contextLength,
    requiredBytes,
    usagePct,
    status,
    estTokensPerSec: params.estTokensPerSec,
  };
}

/**
 * 표준 MHA/GQA 모델의 FP16 KV 캐시 크기(바이트)를 계산한다.
 */
export function calculateKvCacheBytes(
  spec: KvCacheSpec,
  contextLength: number,
): number {
  assertKvCacheSpec(spec);
  assertPositiveInteger(contextLength, 'contextLength');

  return toSafeInteger(
    computeKvCacheBytesBigInt(spec, contextLength),
    'kvCacheBytes',
  );
}

/**
 * 모델 파일 크기에 따른 런타임 오버헤드(512 MiB + ⌈fileSizeBytes × 0.05⌉ 바이트)를 계산한다.
 */
export function calculateRuntimeOverheadBytes(fileSizeBytes: number): number {
  assertPositiveInteger(fileSizeBytes, 'fileSizeBytes');

  return toSafeInteger(
    computeRuntimeOverheadBytesBigInt(fileSizeBytes),
    'overheadBytes',
  );
}

/**
 * 모델 가중치, KV 캐시, 런타임 오버헤드를 합산한 필요 메모리(바이트)를 계산한다.
 */
export function calculateRequiredMemoryBytes(
  fileSizeBytes: number,
  kvCacheBytes: number,
): number {
  assertPositiveInteger(fileSizeBytes, 'fileSizeBytes');
  assertNonNegativeInteger(kvCacheBytes, 'kvCacheBytes');

  const requiredBytes =
    BigInt(fileSizeBytes) +
    BigInt(kvCacheBytes) +
    computeRuntimeOverheadBytesBigInt(fileSizeBytes);
  return toSafeInteger(requiredBytes, 'requiredBytes');
}

/**
 * 필요 메모리와 가용 메모리(바이트) 비율의 85%·100% 임계값 기준으로 실행 가능 상태를 판정한다.
 */
export function classifyCompatibilityStatus(
  requiredBytes: number,
  availableBytes: number,
): CompatibilityStatus {
  assertNonNegativeInteger(requiredBytes, 'requiredBytes');
  assertPositiveInteger(availableBytes, 'availableBytes');

  return classifyCompatibilityStatusBigInt(
    BigInt(requiredBytes),
    BigInt(availableBytes),
  );
}

/**
 * 메모리 대역폭(바이트/초)과 파일 크기(바이트)로 이론 상한 속도(tok/s)를 추정한다.
 */
export function estimateTokensPerSec(
  bandwidthBytesPerSec: number | null,
  fileSizeBytes: number,
): number | null {
  assertPositiveInteger(fileSizeBytes, 'fileSizeBytes');
  if (bandwidthBytesPerSec !== null) {
    assertPositiveInteger(bandwidthBytesPerSec, 'bandwidthBytesPerSec');
  }

  return computeTokensPerSec(bandwidthBytesPerSec, fileSizeBytes);
}

/**
 * 단일 양자화·문맥 길이 조합의 실행 가능 판정과 예상 속도를 계산한다.
 */
export function estimateVariantCompatibility(
  input: EstimateVariantInput,
): CompatibilityEstimate {
  assertKvCacheSpec(input.model);
  assertVariantSpec(input.variant);
  assertPositiveInteger(input.contextLength, 'contextLength');
  assertHardwareMemorySpec(input.hardware);

  const fileSizeBytesBigInt = BigInt(input.variant.fileSizeBytes);
  const kvCacheBytesBigInt = computeKvCacheBytesBigInt(
    input.model,
    input.contextLength,
  );
  const overheadBytesBigInt = computeRuntimeOverheadBytesBigInt(
    input.variant.fileSizeBytes,
  );
  const availableBytesBigInt = BigInt(input.hardware.availableBytes);
  const estTokensPerSec = roundTokensPerSec(
    input.hardware.bandwidthBytesPerSec,
    fileSizeBytesBigInt,
  );

  return buildCompatibilityEstimate({
    quantization: input.variant.quantization,
    contextLength: input.contextLength,
    fileSizeBytesBigInt,
    kvCacheBytesBigInt,
    overheadBytesBigInt,
    availableBytesBigInt,
    estTokensPerSec,
  });
}

/**
 * 모델의 양자화·문맥 길이 조합 전체에 대한 실행 가능 판정 표를 계산한다.
 */
export function estimateCompatibility<TId extends string | number = number>(
  input: EstimateCompatibilityInput<TId>,
): CompatibilityResponse<TId> {
  // 빈 배열 입력에서도 모델·하드웨어 스펙과 비어 있지 않은 배열 오류를 즉시 거부하기 위해 루프 전에 모두 검증한다.
  assertModelId(input.model.id);
  assertNonEmptyString(input.model.name, 'model.name');
  assertKvCacheSpec(input.model);
  assertHardwareMemorySpec(input.hardware);
  for (const variant of input.variants) {
    assertVariantSpec(variant);
  }
  for (const contextLength of input.contextLengths) {
    assertPositiveInteger(contextLength, 'contextLength');
  }

  const preparedContexts = input.contextLengths.map((contextLength) => {
    const kvCacheBytesBigInt = computeKvCacheBytesBigInt(
      input.model,
      contextLength,
    );
    toSafeInteger(kvCacheBytesBigInt, 'kvCacheBytes');
    return { contextLength, kvCacheBytesBigInt };
  });

  const preparedVariants = input.variants.map((variant) => {
    const fileSizeBytesBigInt = BigInt(variant.fileSizeBytes);
    return {
      quantization: variant.quantization,
      fileSizeBytesBigInt,
      overheadBytesBigInt: computeRuntimeOverheadBytesBigInt(
        variant.fileSizeBytes,
      ),
      estTokensPerSec: roundTokensPerSec(
        input.hardware.bandwidthBytesPerSec,
        fileSizeBytesBigInt,
      ),
    };
  });

  const availableBytesBigInt = BigInt(input.hardware.availableBytes);
  const estimates: CompatibilityEstimate[] = [];
  for (const preparedVariant of preparedVariants) {
    for (const preparedContext of preparedContexts) {
      estimates.push(
        buildCompatibilityEstimate({
          quantization: preparedVariant.quantization,
          contextLength: preparedContext.contextLength,
          fileSizeBytesBigInt: preparedVariant.fileSizeBytesBigInt,
          kvCacheBytesBigInt: preparedContext.kvCacheBytesBigInt,
          overheadBytesBigInt: preparedVariant.overheadBytesBigInt,
          availableBytesBigInt,
          estTokensPerSec: preparedVariant.estTokensPerSec,
        }),
      );
    }
  }

  return {
    modelId: input.model.id,
    model: input.model.name,
    availableBytes: input.hardware.availableBytes,
    estimates,
  };
}
