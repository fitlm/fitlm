import { HfSearchError } from '../adapters/hf-search';
import { describe, expect, it, vi } from 'vitest';
import { loadModels } from '../seed/models';
import type { HardwareInput } from '../../shared/ipc';
import {
  createCompatHandlers,
  type CompatHandlerDeps,
} from './compat-handlers';

const GIB = 1024 ** 3;
// 실제 기준 데이터 모델. Q4_K_M 5,225,373,760B, 36층·KV 헤드 8·헤드 차원 128
const MODEL_ID = 'deepseek-r1-0528-qwen3-8b';

const HARDWARE: HardwareInput = {
  availableBytes: 8 * GIB,
  bandwidthBytesPerSec: 200_000_000_000,
};

function setup(
  overrides: Partial<CompatHandlerDeps> = {},
): ReturnType<typeof createCompatHandlers> {
  return createCompatHandlers({
    findModel: async (id) => loadModels().find((m) => m.id === id) ?? null,
    getStoredHardware: () => null,
    ...overrides,
  });
}

const BASE = {
  modelId: MODEL_ID,
  quantizations: ['Q4_K_M'],
  contextLengths: [4096],
};

describe('compat:estimate 판정', () => {
  it('실제 models.json 모델로 명세 수식의 결과를 돌려준다', async () => {
    const result = await setup().estimate({ ...BASE, hardware: HARDWARE });
    expect(result).toEqual({
      ok: true,
      data: {
        modelId: MODEL_ID,
        model: expect.any(String),
        availableBytes: 8 * GIB,
        estimates: [
          {
            quantization: 'Q4_K_M',
            contextLength: 4096,
            // 5,225,373,760 + KV 603,979,776 + 오버헤드 536,870,912 + 261,268,688
            requiredBytes: 6_627_493_136,
            usagePct: 77.2,
            status: 'ok',
            estTokensPerSec: 38.3,
          },
        ],
      },
    });
  });

  it('양자화×문맥 길이 조합을 양자화 순서대로 돌려주고 메모리가 모자라면 no다', async () => {
    const result = await setup().estimate({
      modelId: MODEL_ID,
      quantizations: ['Q8_0', 'Q4_K_M'],
      contextLengths: [4096, 131072],
      hardware: { availableBytes: 10 * GIB, bandwidthBytesPerSec: null },
    });
    if (!result.ok) throw new Error(result.message);
    expect(
      result.data.estimates.map((e) => [
        e.quantization,
        e.contextLength,
        e.status,
      ]),
    ).toEqual([
      ['Q8_0', 4096, 'tight'],
      ['Q8_0', 131072, 'no'],
      ['Q4_K_M', 4096, 'ok'],
      ['Q4_K_M', 131072, 'no'],
    ]);
  });

  it('같은 양자화·문맥 길이를 중복해 보내도 한 번씩만 계산한다', async () => {
    const result = await setup().estimate({
      modelId: MODEL_ID,
      quantizations: ['Q4_K_M', 'Q4_K_M'],
      contextLengths: [4096, 4096],
      hardware: HARDWARE,
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.data.estimates).toHaveLength(1);
  });

  it('대역폭을 모르면 estTokensPerSec이 null이다', async () => {
    const result = await setup().estimate({
      ...BASE,
      hardware: { availableBytes: 8 * GIB, bandwidthBytesPerSec: null },
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.data.estimates[0]?.estTokensPerSec).toBeNull();
  });
});

describe('compat:estimate 모델·양자화', () => {
  it('없는 modelId면 MODEL_NOT_FOUND', async () => {
    const result = await setup().estimate({
      ...BASE,
      modelId: 'no-such-model',
      hardware: HARDWARE,
    });
    expect(result).toEqual({
      ok: false,
      code: 'MODEL_NOT_FOUND',
      message: 'modelId=no-such-model',
    });
  });

  it('모델에 없는 양자화가 하나라도 있으면 VALIDATION_ERROR', async () => {
    const result = await setup().estimate({
      ...BASE,
      quantizations: ['Q4_K_M', 'Q2_K'],
      hardware: HARDWARE,
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('Q2_K'),
    });
  });
});

describe('compat:estimate 하드웨어', () => {
  it('hardware를 생략하면 저장된 사양을 쓴다', async () => {
    const getStoredHardware = vi.fn(() => HARDWARE);
    const result = await setup({ getStoredHardware }).estimate(BASE);
    expect(result).toMatchObject({
      ok: true,
      data: { availableBytes: 8 * GIB },
    });
    expect(getStoredHardware).toHaveBeenCalledOnce();
  });

  it('hardware를 직접 보내면 저장된 사양을 읽지 않는다', async () => {
    const getStoredHardware = vi.fn(() => HARDWARE);
    const result = await setup({ getStoredHardware }).estimate({
      ...BASE,
      hardware: { availableBytes: 16 * GIB, bandwidthBytesPerSec: null },
    });
    expect(result).toMatchObject({
      ok: true,
      data: { availableBytes: 16 * GIB },
    });
    expect(getStoredHardware).not.toHaveBeenCalled();
  });

  it('저장된 사양도 hardware도 없으면 VALIDATION_ERROR', async () => {
    expect(await setup().estimate(BASE)).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: '저장된 하드웨어 프로필이 없어 hardware를 함께 보내야 합니다',
    });
  });
});

describe('compat:estimate 입력 검증', () => {
  it.each([
    ['입력이 객체가 아님', undefined],
    ['modelId 없음', { ...BASE, modelId: undefined }],
    ['modelId가 빈 문자열', { ...BASE, modelId: '' }],
    ['quantizations가 빈 배열', { ...BASE, quantizations: [] }],
    ['quantizations에 빈 문자열', { ...BASE, quantizations: [''] }],
    ['contextLengths가 빈 배열', { ...BASE, contextLengths: [] }],
    ['contextLengths가 0', { ...BASE, contextLengths: [0] }],
    ['contextLengths가 소수', { ...BASE, contextLengths: [4096.5] }],
    ['contextLengths가 상한 초과', { ...BASE, contextLengths: [1_048_577] }],
    ['알 수 없는 필드', { ...BASE, extra: 1 }],
    [
      'hardware.availableBytes가 0',
      { ...BASE, hardware: { availableBytes: 0, bandwidthBytesPerSec: null } },
    ],
  ])('%s이면 VALIDATION_ERROR', async (_name, raw) => {
    const getStoredHardware = vi.fn(() => HARDWARE);
    const result = await setup({ getStoredHardware }).estimate(raw);
    expect(result).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    expect(getStoredHardware).not.toHaveBeenCalled();
  });
});

describe('compat:estimate 내부 오류', () => {
  it('저장된 사양 읽기가 실패하면 INTERNAL_ERROR', async () => {
    const result = await setup({
      getStoredHardware: () => {
        throw new Error('db 오류');
      },
    }).estimate(BASE);
    expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });
});

describe('compat:estimate 후보 넓히기 hf: 모델 (F1-3)', () => {
  const HF_MODEL = {
    ...loadModels()[0]!,
    id: 'hf:bartowski/Tiny-1B-GGUF',
    variants: [
      {
        quantization: 'Q8_0',
        fileSizeBytes: 1_300_000_000,
        ollamaTag: 'hf.co/bartowski/Tiny-1B-GGUF:Q8_0',
      },
    ],
  };
  const HW = { availableBytes: 8 * 1024 ** 3, bandwidthBytesPerSec: null };

  it('findModel이 찾은 hf: 모델로 판정한다', async () => {
    const handlers = setup({ findModel: async () => HF_MODEL });
    await expect(
      handlers.estimate({
        modelId: HF_MODEL.id,
        quantizations: ['Q8_0'],
        contextLengths: [4096],
        hardware: HW,
      }),
    ).resolves.toMatchObject({
      ok: true,
      data: { modelId: HF_MODEL.id, estimates: [{ quantization: 'Q8_0' }] },
    });
  });

  it.each([
    [429, 'UPSTREAM_RATE_LIMITED'],
    [null, 'NETWORK_UNAVAILABLE'],
  ])('Hugging Face 실패(%s)는 %s', async (status, code) => {
    const handlers = setup({
      findModel: async () => {
        throw new HfSearchError('x', { status });
      },
    });
    await expect(
      handlers.estimate({
        modelId: HF_MODEL.id,
        quantizations: ['Q8_0'],
        contextLengths: [4096],
        hardware: HW,
      }),
    ).resolves.toMatchObject({ ok: false, code });
  });
});
