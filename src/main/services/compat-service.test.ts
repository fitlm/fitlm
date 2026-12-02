import { describe, expect, it } from 'vitest';
import {
  calculateKvCacheBytes,
  calculateRequiredMemoryBytes,
  calculateRuntimeOverheadBytes,
  classifyCompatibilityStatus,
  estimateCompatibility,
  estimateTokensPerSec,
  estimateVariantCompatibility,
} from './compat-service';

const GIB = 1024 ** 3;

const LLAMA_8B_MODEL = {
  id: 1,
  name: 'Llama 3.1 8B',
  numLayers: 32,
  numKvHeads: 8,
  headDim: 128,
};

const QWEN_14B_MODEL = {
  id: 2,
  name: 'Qwen2.5-Coder 14B',
  numLayers: 48,
  numKvHeads: 8,
  headDim: 128,
};

const QWEN_32B_MODEL = {
  id: 3,
  name: 'Qwen2.5 32B',
  numLayers: 64,
  numKvHeads: 8,
  headDim: 128,
};

const MIN_KV_MODEL = {
  numLayers: 1,
  numKvHeads: 1,
  headDim: 1,
};

const LLAMA_8B_Q4_BYTES = 4_920_739_232;
const LLAMA_8B_Q8_BYTES = 8_540_774_400;
const QWEN_14B_Q4_BYTES = 8_988_124_064;
const QWEN_32B_Q4_BYTES = 19_851_349_856;

const RTX_4060_8GB = {
  availableBytes: 8 * GIB,
  bandwidthBytesPerSec: 272_000_000_000,
};

const RTX_4070_12GB = {
  availableBytes: 12 * GIB,
  bandwidthBytesPerSec: 504_000_000_000,
};

const RTX_3090_24GB = {
  availableBytes: 24 * GIB,
  bandwidthBytesPerSec: 936_000_000_000,
};

const RTX_4090_24GB = {
  availableBytes: 24 * GIB,
  bandwidthBytesPerSec: 1_008_000_000_000,
};

const M4_PRO_10GB = {
  availableBytes: 10 * GIB,
  bandwidthBytesPerSec: 273_000_000_000,
};

describe('calculateKvCacheBytes', () => {
  it('표준 MHA/GQA 메타데이터와 문맥 길이로 FP16 KV 캐시 바이트를 정확히 계산한다', () => {
    expect(calculateKvCacheBytes(LLAMA_8B_MODEL, 8192)).toBe(1_073_741_824);
    expect(calculateKvCacheBytes(LLAMA_8B_MODEL, 16384)).toBe(2_147_483_648);
    expect(calculateKvCacheBytes(QWEN_14B_MODEL, 8192)).toBe(1_610_612_736);
    expect(calculateKvCacheBytes(QWEN_32B_MODEL, 4096)).toBe(1_073_741_824);
  });

  it('레이어·KV 헤드·헤드 차원·문맥 길이가 안전 정수 범위의 양의 정수가 아니면 RangeError를 던진다', () => {
    for (const badContext of [
      0,
      -4096,
      4096.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      1e20,
    ]) {
      expect(() => calculateKvCacheBytes(LLAMA_8B_MODEL, badContext)).toThrow(
        RangeError,
      );
    }

    expect(() =>
      calculateKvCacheBytes({ ...LLAMA_8B_MODEL, numLayers: 0 }, 8192),
    ).toThrow(RangeError);
    expect(() =>
      calculateKvCacheBytes(
        { ...LLAMA_8B_MODEL, numLayers: Number.MAX_SAFE_INTEGER + 1 },
        8192,
      ),
    ).toThrow(RangeError);
    expect(() =>
      calculateKvCacheBytes({ ...LLAMA_8B_MODEL, numKvHeads: -1 }, 8192),
    ).toThrow(RangeError);
    expect(() =>
      calculateKvCacheBytes({ ...LLAMA_8B_MODEL, headDim: 128.5 }, 8192),
    ).toThrow(RangeError);
  });

  it('곱셈 결과가 Number.MAX_SAFE_INTEGER를 초과하면 RangeError를 던진다', () => {
    expect(() =>
      calculateKvCacheBytes(
        { numLayers: 1_000_000, numKvHeads: 1_000_000, headDim: 128 },
        1000,
      ),
    ).toThrow(RangeError);
  });
});

describe('calculateRuntimeOverheadBytes', () => {
  it('512 MiB + ceil(fileSizeBytes * 0.05) 정수 올림 경계를 정확히 계산한다', () => {
    expect(calculateRuntimeOverheadBytes(1)).toBe(536_870_913);
    expect(calculateRuntimeOverheadBytes(20)).toBe(536_870_913);
    expect(calculateRuntimeOverheadBytes(21)).toBe(536_870_914);
    expect(calculateRuntimeOverheadBytes(100)).toBe(536_870_917);
    expect(calculateRuntimeOverheadBytes(101)).toBe(536_870_918);
  });

  it('실측 3개 모델의 런타임 오버헤드 바이트와 정확히 일치한다', () => {
    expect(calculateRuntimeOverheadBytes(LLAMA_8B_Q4_BYTES)).toBe(782_907_874);
    expect(calculateRuntimeOverheadBytes(QWEN_14B_Q4_BYTES)).toBe(986_277_116);
    expect(calculateRuntimeOverheadBytes(QWEN_32B_Q4_BYTES)).toBe(
      1_529_438_405,
    );
  });

  it('파일 크기가 양의 안전 정수가 아니면 RangeError를 던진다', () => {
    for (const badBytes of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => calculateRuntimeOverheadBytes(badBytes)).toThrow(RangeError);
    }
  });
});

describe('calculateRequiredMemoryBytes', () => {
  it('파일 크기, KV 캐시(0 포함), 런타임 오버헤드 바이트를 합산한다', () => {
    expect(calculateRequiredMemoryBytes(LLAMA_8B_Q4_BYTES, 1_073_741_824)).toBe(
      6_777_388_930,
    );
    expect(calculateRequiredMemoryBytes(1_000, 0)).toBe(536_871_962);
  });

  it('잘못된 입력이나 합산 결과 안전 정수 초과 시 RangeError를 던진다', () => {
    for (const badFileSize of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => calculateRequiredMemoryBytes(badFileSize, 0)).toThrow(
        RangeError,
      );
    }

    for (const badKvCache of [
      -1,
      0.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        calculateRequiredMemoryBytes(LLAMA_8B_Q4_BYTES, badKvCache),
      ).toThrow(RangeError);
    }

    expect(() =>
      calculateRequiredMemoryBytes(Number.MAX_SAFE_INTEGER, 0),
    ).toThrow(RangeError);
    expect(() =>
      calculateRequiredMemoryBytes(
        Number.MAX_SAFE_INTEGER - 1_000_000_000,
        2_000_000_000,
      ),
    ).toThrow(RangeError);
  });
});

describe('classifyCompatibilityStatus', () => {
  it('85% 이하는 ok, 85% 초과~100% 이하는 tight, 100% 초과는 no로 판정한다', () => {
    expect(classifyCompatibilityStatus(0, 1_000)).toBe('ok');
    expect(classifyCompatibilityStatus(850_000, 1_000_000)).toBe('ok');
    expect(classifyCompatibilityStatus(850_001, 1_000_000)).toBe('tight');
    expect(classifyCompatibilityStatus(1_000_000, 1_000_000)).toBe('tight');
    expect(classifyCompatibilityStatus(1_000_001, 1_000_000)).toBe('no');
  });

  it('BigInt 교차 곱셈으로 부동소수점 드리프트 없이 85%·100% 경계를 정확히 판정한다', () => {
    expect(
      classifyCompatibilityStatus(1_020_000_000_000, 1_200_000_000_000),
    ).toBe('ok');
    expect(
      classifyCompatibilityStatus(1_020_000_000_001, 1_200_000_000_000),
    ).toBe('tight');
    expect(classifyCompatibilityStatus(85_040, 100_000)).toBe('tight');
    expect(classifyCompatibilityStatus(100_040, 100_000)).toBe('no');
    expect(
      classifyCompatibilityStatus(
        Number.MAX_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER,
      ),
    ).toBe('tight');
  });

  it('음수·소수·비유한수·안전 정수 초과 입력이나 0 이하 availableBytes에 RangeError를 던진다', () => {
    for (const badRequired of [
      -1,
      0.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => classifyCompatibilityStatus(badRequired, 1_000)).toThrow(
        RangeError,
      );
    }

    for (const badAvailable of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => classifyCompatibilityStatus(1_000, badAvailable)).toThrow(
        RangeError,
      );
    }
  });
});

describe('estimateTokensPerSec', () => {
  it('바이트 단위 대역폭과 파일 크기로 이론 상한 속도(tok/s)를 반환하고 null 대역폭은 null을 반환한다', () => {
    expect(
      estimateTokensPerSec(272_000_000_000, LLAMA_8B_Q4_BYTES),
    ).toBeCloseTo(272_000_000_000 / LLAMA_8B_Q4_BYTES, 12);
    expect(estimateTokensPerSec(null, LLAMA_8B_Q4_BYTES)).toBeNull();
  });

  it('대역폭 또는 파일 크기가 양의 안전 정수가 아니면 RangeError를 던진다', () => {
    for (const badBandwidth of [
      0,
      -100,
      272.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        estimateTokensPerSec(badBandwidth, LLAMA_8B_Q4_BYTES),
      ).toThrow(RangeError);
    }

    for (const badFileSize of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => estimateTokensPerSec(272_000_000_000, badFileSize)).toThrow(
        RangeError,
      );
    }
  });
});

describe('estimateVariantCompatibility', () => {
  it('실측 모델 3종 시나리오의 필요 바이트, 사용률, 판정, 예상 속도를 정확히 계산한다', () => {
    const llamaVariant = {
      quantization: 'Q4_K_M',
      fileSizeBytes: LLAMA_8B_Q4_BYTES,
    };
    expect(
      estimateVariantCompatibility({
        model: LLAMA_8B_MODEL,
        variant: llamaVariant,
        contextLength: 4096,
        hardware: RTX_4060_8GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 4096,
      requiredBytes: 6_240_518_018,
      usagePct: 72.6,
      status: 'ok',
      estTokensPerSec: 55.3,
    });
    expect(
      estimateVariantCompatibility({
        model: LLAMA_8B_MODEL,
        variant: llamaVariant,
        contextLength: 8192,
        hardware: RTX_4060_8GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 8192,
      requiredBytes: 6_777_388_930,
      usagePct: 78.9,
      status: 'ok',
      estTokensPerSec: 55.3,
    });
    expect(
      estimateVariantCompatibility({
        model: LLAMA_8B_MODEL,
        variant: llamaVariant,
        contextLength: 32768,
        hardware: RTX_4060_8GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 32768,
      requiredBytes: 9_998_614_402,
      usagePct: 116.4,
      status: 'no',
      estTokensPerSec: 55.3,
    });

    const qwen14Variant = {
      quantization: 'Q4_K_M',
      fileSizeBytes: QWEN_14B_Q4_BYTES,
    };
    expect(
      estimateVariantCompatibility({
        model: QWEN_14B_MODEL,
        variant: qwen14Variant,
        contextLength: 8192,
        hardware: RTX_4070_12GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 8192,
      requiredBytes: 11_585_013_916,
      usagePct: 89.9,
      status: 'tight',
      estTokensPerSec: 56.1,
    });
    expect(
      estimateVariantCompatibility({
        model: QWEN_14B_MODEL,
        variant: qwen14Variant,
        contextLength: 16384,
        hardware: RTX_4070_12GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 16384,
      requiredBytes: 13_195_626_652,
      usagePct: 102.4,
      status: 'no',
      estTokensPerSec: 56.1,
    });

    const qwen32Variant = {
      quantization: 'Q4_K_M',
      fileSizeBytes: QWEN_32B_Q4_BYTES,
    };
    expect(
      estimateVariantCompatibility({
        model: QWEN_32B_MODEL,
        variant: qwen32Variant,
        contextLength: 4096,
        hardware: RTX_3090_24GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 4096,
      requiredBytes: 22_454_530_085,
      usagePct: 87.1,
      status: 'tight',
      estTokensPerSec: 47.2,
    });
    expect(
      estimateVariantCompatibility({
        model: QWEN_32B_MODEL,
        variant: qwen32Variant,
        contextLength: 8192,
        hardware: RTX_4090_24GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 8192,
      requiredBytes: 23_528_271_909,
      usagePct: 91.3,
      status: 'tight',
      estTokensPerSec: 50.8,
    });
    expect(
      estimateVariantCompatibility({
        model: QWEN_32B_MODEL,
        variant: qwen32Variant,
        contextLength: 32768,
        hardware: RTX_4090_24GB,
      }),
    ).toEqual({
      quantization: 'Q4_K_M',
      contextLength: 32768,
      requiredBytes: 29_970_722_853,
      usagePct: 116.3,
      status: 'no',
      estTokensPerSec: 50.8,
    });
  });

  it('대역폭이 null이면 estTokensPerSec를 null로 반환한다', () => {
    const result = estimateVariantCompatibility({
      model: LLAMA_8B_MODEL,
      variant: { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
      contextLength: 8192,
      hardware: { availableBytes: 8 * GIB, bandwidthBytesPerSec: null },
    });

    expect(result.estTokensPerSec).toBeNull();
    expect(result.status).toBe('ok');
  });

  it('반올림 전 원시 비율이 85%·100%를 넘으면 표시상 경계값이어도 각각 tight·no로 판정한다', () => {
    const tightAtDisplay85 = estimateVariantCompatibility({
      model: MIN_KV_MODEL,
      variant: { quantization: 'Q6_K', fileSizeBytes: 2_000_000_000 },
      contextLength: 1_466_782_272,
      hardware: {
        availableBytes: 10_000_000_000,
        bandwidthBytesPerSec: 200_000_000_000,
      },
    });

    expect(tightAtDisplay85.requiredBytes).toBe(8_504_000_000);
    expect(tightAtDisplay85.usagePct).toBe(85);
    expect(tightAtDisplay85.status).toBe('tight');

    const noAtDisplay100 = estimateVariantCompatibility({
      model: MIN_KV_MODEL,
      variant: { quantization: 'Q8_0', fileSizeBytes: 2_000_000_000 },
      contextLength: 1_841_782_272,
      hardware: {
        availableBytes: 10_000_000_000,
        bandwidthBytesPerSec: 200_000_000_000,
      },
    });

    expect(noAtDisplay100.requiredBytes).toBe(10_004_000_000);
    expect(noAtDisplay100.usagePct).toBe(100);
    expect(noAtDisplay100.status).toBe('no');
  });

  it('BigInt half-up 반올림으로 정확히 .05는 올리고 .05보다 미세하게 작은 값은 내린다', () => {
    const exactHalfUpPct = estimateVariantCompatibility({
      model: MIN_KV_MODEL,
      variant: { quantization: 'Q4_K_M', fileSizeBytes: 2_000_000_000 },
      contextLength: 237_032_272,
      hardware: {
        availableBytes: 10_000_000_000,
        bandwidthBytesPerSec: 71_700_000_000,
      },
    });
    expect(exactHalfUpPct.requiredBytes).toBe(3_585_000_000);
    expect(exactHalfUpPct.usagePct).toBe(35.9);
    expect(exactHalfUpPct.estTokensPerSec).toBe(35.9);

    const exactHalfUp100 = estimateVariantCompatibility({
      model: MIN_KV_MODEL,
      variant: { quantization: 'Q4_K_M', fileSizeBytes: 2_000_000_000 },
      contextLength: 237_032_271,
      hardware: {
        availableBytes: 10_000_000_000,
        bandwidthBytesPerSec: 200_100_000_000,
      },
    });
    expect(exactHalfUp100.requiredBytes).toBe(3_584_999_996);
    expect(exactHalfUp100.usagePct).toBe(35.8);
    expect(exactHalfUp100.estTokensPerSec).toBe(100.1);

    const justBelowHalf = estimateVariantCompatibility({
      model: MIN_KV_MODEL,
      variant: { quantization: 'Q4_K_M', fileSizeBytes: 2_000_000_000 },
      contextLength: 592_032_271,
      hardware: {
        availableBytes: 10_000_000_000,
        bandwidthBytesPerSec: 200_099_999_999,
      },
    });
    expect(justBelowHalf.requiredBytes).toBe(5_004_999_996);
    expect(justBelowHalf.usagePct).toBe(50);
    expect(justBelowHalf.estTokensPerSec).toBe(100);
  });

  it('큰 스케일(extremeUsage)과 안전 정수 초과 tenths 구간에서도 거짓 소수 왜곡 없이 정수를 유지한다', () => {
    const againstSingleByte = estimateVariantCompatibility({
      model: LLAMA_8B_MODEL,
      variant: { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
      contextLength: 8192,
      hardware: { availableBytes: 1, bandwidthBytesPerSec: null },
    });
    expect(againstSingleByte.status).toBe('no');
    expect(Number.isFinite(againstSingleByte.usagePct)).toBe(true);
    expect(againstSingleByte.usagePct).toBe(677_738_893_000);

    // requiredBytes = 892_500_536_870_916, availableBytes = 10 -> tenths = 89_250_053_687_091_600 (> MAX_SAFE_INTEGER)
    const largeScaleTenths = estimateVariantCompatibility({
      model: MIN_KV_MODEL,
      variant: {
        quantization: 'Q8_0',
        fileSizeBytes: 850_000_000_000_000,
      },
      contextLength: 1,
      hardware: { availableBytes: 10, bandwidthBytesPerSec: null },
    });
    expect(largeScaleTenths.status).toBe('no');
    expect(Number.isFinite(largeScaleTenths.usagePct)).toBe(true);
    expect(Number.isInteger(largeScaleTenths.usagePct)).toBe(true);
    expect(largeScaleTenths.usagePct).toBe(8_925_005_368_709_160);
  });

  it('잘못된 양자화, 바이트, 문맥 길이, 대역폭과 안전 정수 초과 합산에는 RangeError를 던진다', () => {
    expect(() =>
      estimateVariantCompatibility({
        model: LLAMA_8B_MODEL,
        variant: { quantization: '   ', fileSizeBytes: LLAMA_8B_Q4_BYTES },
        contextLength: 8192,
        hardware: RTX_4060_8GB,
      }),
    ).toThrow(RangeError);

    for (const badFileSize of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        estimateVariantCompatibility({
          model: LLAMA_8B_MODEL,
          variant: { quantization: 'Q4_K_M', fileSizeBytes: badFileSize },
          contextLength: 8192,
          hardware: RTX_4060_8GB,
        }),
      ).toThrow(RangeError);
    }

    for (const badContext of [0, -1, 4096.5, 1e20]) {
      expect(() =>
        estimateVariantCompatibility({
          model: LLAMA_8B_MODEL,
          variant: { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
          contextLength: badContext,
          hardware: RTX_4060_8GB,
        }),
      ).toThrow(RangeError);
    }

    for (const availableBytes of [
      0,
      -1,
      8.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        estimateVariantCompatibility({
          model: LLAMA_8B_MODEL,
          variant: { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
          contextLength: 8192,
          hardware: { availableBytes, bandwidthBytesPerSec: 272_000_000_000 },
        }),
      ).toThrow(RangeError);
    }

    for (const bandwidthBytesPerSec of [
      0,
      -1,
      272.5,
      Number.NaN,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        estimateVariantCompatibility({
          model: LLAMA_8B_MODEL,
          variant: { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
          contextLength: 8192,
          hardware: { availableBytes: 8 * GIB, bandwidthBytesPerSec },
        }),
      ).toThrow(RangeError);
    }

    expect(() =>
      estimateVariantCompatibility({
        model: LLAMA_8B_MODEL,
        variant: {
          quantization: 'Q4_K_M',
          fileSizeBytes: Number.MAX_SAFE_INTEGER,
        },
        contextLength: 8192,
        hardware: { availableBytes: 8 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);
  });
});

describe('estimateCompatibility', () => {
  it('M4 Pro 기준으로 여러 양자화와 문맥 길이 조합을 variants 우선 순서로 계산하고 단건 함수와 일치한다', () => {
    const variants = [
      { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
      { quantization: 'Q8_0', fileSizeBytes: LLAMA_8B_Q8_BYTES },
    ];
    const contextLengths = [8192, 16384];

    const response = estimateCompatibility({
      model: LLAMA_8B_MODEL,
      variants,
      contextLengths,
      hardware: M4_PRO_10GB,
    });

    expect(response.modelId).toBe(1);
    expect(response.model).toBe('Llama 3.1 8B');
    expect(response.availableBytes).toBe(10 * GIB);
    expect(response.estimates).toHaveLength(4);
    expect(
      response.estimates.map((e) => `${e.quantization}@${e.contextLength}`),
    ).toEqual(['Q4_K_M@8192', 'Q4_K_M@16384', 'Q8_0@8192', 'Q8_0@16384']);
    expect(response.estimates.map((e) => e.status)).toEqual([
      'ok',
      'ok',
      'tight',
      'no',
    ]);

    const expected = variants.flatMap((variant) =>
      contextLengths.map((contextLength) =>
        estimateVariantCompatibility({
          model: LLAMA_8B_MODEL,
          variant,
          contextLength,
          hardware: M4_PRO_10GB,
        }),
      ),
    );
    expect(response.estimates).toEqual(expected);
  });

  it('문자열 model.id와 null 대역폭을 그대로 보존한다', () => {
    const response = estimateCompatibility({
      model: {
        ...LLAMA_8B_MODEL,
        id: 'llama-3.1-8b',
      },
      variants: [{ quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES }],
      contextLengths: [8192],
      hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
    });

    expect(response.modelId).toBe('llama-3.1-8b');
    expect(response.estimates[0]?.estTokensPerSec).toBeNull();
  });

  it('빈 조합 배열이면 빈 estimates를 반환하되 비어 있지 않은 배열 오류와 KV 캐시 오버플로는 먼저 거부한다', () => {
    expect(
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [],
        contextLengths: [8192],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toEqual({
      modelId: 1,
      model: 'Llama 3.1 8B',
      availableBytes: 16 * GIB,
      estimates: [],
    });

    expect(
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [
          { quantization: 'Q4_K_M', fileSizeBytes: LLAMA_8B_Q4_BYTES },
        ],
        contextLengths: [],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }).estimates,
    ).toEqual([]);

    expect(() =>
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [],
        contextLengths: [0],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);

    expect(() =>
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [],
        contextLengths: [Number.NaN],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);

    expect(() =>
      estimateCompatibility({
        model: {
          id: 1,
          name: 'Overflow KV Model',
          numLayers: 1_000_000,
          numKvHeads: 1_000_000,
          headDim: 128,
        },
        variants: [],
        contextLengths: [1000],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);

    expect(() =>
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [{ quantization: '   ', fileSizeBytes: LLAMA_8B_Q4_BYTES }],
        contextLengths: [],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);

    expect(() =>
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [{ quantization: 'Q4_K_M', fileSizeBytes: -1 }],
        contextLengths: [],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);
  });

  it('잘못된 model.id, model.name, KvCacheSpec, 하드웨어 스펙, 오버플로 조합에는 RangeError를 던진다', () => {
    expect(() =>
      estimateCompatibility({
        model: { ...LLAMA_8B_MODEL, name: '   ' },
        variants: [],
        contextLengths: [],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);

    for (const badId of [0, -1, 1.5, '  ', Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        estimateCompatibility({
          model: { ...LLAMA_8B_MODEL, id: badId },
          variants: [],
          contextLengths: [],
          hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
        }),
      ).toThrow(RangeError);
    }

    expect(() =>
      estimateCompatibility({
        model: { ...LLAMA_8B_MODEL, numLayers: 0 },
        variants: [],
        contextLengths: [],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);

    for (const availableBytes of [
      0,
      8.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        estimateCompatibility({
          model: LLAMA_8B_MODEL,
          variants: [],
          contextLengths: [],
          hardware: { availableBytes, bandwidthBytesPerSec: null },
        }),
      ).toThrow(RangeError);
    }

    for (const bandwidthBytesPerSec of [
      0,
      -1,
      272.5,
      Number.NaN,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        estimateCompatibility({
          model: LLAMA_8B_MODEL,
          variants: [],
          contextLengths: [],
          hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec },
        }),
      ).toThrow(RangeError);
    }

    expect(() =>
      estimateCompatibility({
        model: LLAMA_8B_MODEL,
        variants: [
          { quantization: 'Q4_K_M', fileSizeBytes: Number.MAX_SAFE_INTEGER },
        ],
        contextLengths: [8192],
        hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
      }),
    ).toThrow(RangeError);
  });
});
