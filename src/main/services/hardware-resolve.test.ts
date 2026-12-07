import { describe, expect, it } from 'vitest';
import type { StoredHardwareProfile } from '../db/hardware-profile-repository';
import {
  createStoredHardwareReader,
  toHardwareInput,
  toHardwareProfile,
} from './hardware-resolve';

const GIB = 1024 ** 3;

const CATALOG = [
  {
    id: 'big-gpu',
    name: 'Big GPU',
    vendor: 'nvidia',
    vramBytes: 24 * GIB,
    bandwidthBytesPerSec: 1_000,
    memoryType: 'dedicated' as const,
  },
  {
    id: 'soc',
    name: 'SoC',
    vendor: 'apple',
    vramBytes: null,
    bandwidthBytesPerSec: 200,
    memoryType: 'unified' as const,
  },
];

function stored(
  override: StoredHardwareProfile['override'],
): StoredHardwareProfile {
  return {
    gpus: [
      {
        id: null,
        name: 'Detected GPU',
        vendor: 'nvidia',
        vramBytes: 8 * GIB,
        bandwidthBytesPerSec: null,
        memoryType: 'dedicated',
      },
    ],
    memoryType: 'dedicated',
    availableBytes: 8 * GIB,
    bandwidthBytesPerSec: 50,
    ramBytes: 32 * GIB,
    cpuCores: 8,
    cpuModel: 'CPU',
    os: 'linux',
    confidence: 'partial',
    detectedAt: '2026-12-01T00:00:00.000Z',
    override,
  };
}

const at = '2026-12-02T00:00:00.000Z';

describe('hardware-resolve (F3-3)', () => {
  it('보정이 없으면 감지 값과 감지 confidence를 그대로 쓴다', () => {
    const profile = toHardwareProfile(stored(null), CATALOG);

    expect(profile).toMatchObject({
      availableBytes: 8 * GIB,
      bandwidthBytesPerSec: 50,
      memoryType: 'dedicated',
      confidence: 'partial',
    });
  });

  it('응답에는 저장 전용 필드를 싣지 않는다', () => {
    const profile = toHardwareProfile(stored(null), CATALOG);

    expect(profile).not.toHaveProperty('detectedAt');
    expect(profile).not.toHaveProperty('override');
  });

  it('우선순위는 availableBytes, GPU vramBytes, 감지 값 순이다', () => {
    const direct = toHardwareProfile(
      stored({ gpuId: 'big-gpu', availableBytes: 10 * GIB, updatedAt: at }),
      CATALOG,
    );
    const fromGpu = toHardwareProfile(
      stored({ gpuId: 'big-gpu', availableBytes: null, updatedAt: at }),
      CATALOG,
    );
    const fromDetected = toHardwareProfile(
      stored({ gpuId: 'soc', availableBytes: null, updatedAt: at }),
      CATALOG,
    );

    expect(direct.availableBytes).toBe(10 * GIB);
    expect(fromGpu.availableBytes).toBe(24 * GIB);
    expect(fromDetected.availableBytes).toBe(8 * GIB);
  });

  it('보정 GPU의 대역폭과 memoryType을 쓴다', () => {
    const profile = toHardwareProfile(
      stored({ gpuId: 'soc', availableBytes: 20 * GIB, updatedAt: at }),
      CATALOG,
    );

    expect(profile).toMatchObject({
      bandwidthBytesPerSec: 200,
      memoryType: 'unified',
      confidence: 'manual',
    });
  });

  it('카탈로그에서 사라진 gpuId는 GPU 값을 건너뛰고 감지 값을 쓰되 manual이다', () => {
    const profile = toHardwareProfile(
      stored({ gpuId: 'removed', availableBytes: null, updatedAt: at }),
      CATALOG,
    );

    expect(profile).toMatchObject({
      availableBytes: 8 * GIB,
      bandwidthBytesPerSec: 50,
      memoryType: 'dedicated',
      confidence: 'manual',
    });
  });

  it('HardwareInput도 같은 규칙을 쓰고 GPU 이름은 감지된 것이다', () => {
    const input = toHardwareInput(
      stored({ gpuId: 'big-gpu', availableBytes: null, updatedAt: at }),
      CATALOG,
    );

    expect(input).toEqual({
      availableBytes: 24 * GIB,
      bandwidthBytesPerSec: 1_000,
      memoryType: 'dedicated',
      ramBytes: 32 * GIB,
      os: 'linux',
      gpus: [{ name: 'Detected GPU' }],
    });
  });

  it('createStoredHardwareReader는 저장본이 없으면 null이다', () => {
    const read = createStoredHardwareReader({
      getStored: () => null,
      loadCatalog: () => CATALOG,
    });

    expect(read()).toBeNull();
  });
});
