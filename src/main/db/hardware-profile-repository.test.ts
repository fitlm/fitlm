import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NativeHardwareProfile } from '../adapters/hardware-native';
import { IN_MEMORY, openUserDb } from './connection';
import {
  createHardwareProfileReader,
  createHardwareProfileRepository,
} from './hardware-profile-repository';

const T1 = '2026-12-03T00:00:00.000Z';
const T2 = '2026-12-03T01:00:00.000Z';
const T3 = '2026-12-03T02:00:00.000Z';
const T4 = '2026-12-03T03:00:00.000Z';
const T5 = '2026-12-03T04:00:00.000Z';

function createMultiGpuProfile(
  overrides: Partial<NativeHardwareProfile<string>> = {},
): NativeHardwareProfile<string> {
  return {
    gpus: [
      {
        id: 'nvidia-rtx-4090',
        name: 'NVIDIA GeForce RTX 4090',
        vendor: 'NVIDIA',
        vramBytes: 25_769_803_776,
        bandwidthBytesPerSec: 1_008_000_000_000,
        memoryType: 'dedicated',
      },
      {
        id: null,
        name: 'AMD Radeon Graphics',
        vendor: 'AMD',
        vramBytes: null,
        bandwidthBytesPerSec: null,
        memoryType: 'unified',
      },
    ],
    memoryType: 'dedicated',
    availableBytes: 25_769_803_776,
    bandwidthBytesPerSec: 1_008_000_000_000,
    ramBytes: 68_719_476_736,
    cpuCores: 16,
    cpuModel: 'AMD Ryzen 9 7950X',
    os: 'win32',
    confidence: 'detected',
    ...overrides,
  };
}

function createCpuOnlyProfile(): NativeHardwareProfile<string> {
  return {
    gpus: [],
    memoryType: 'cpu_only',
    availableBytes: 12_025_908_428,
    bandwidthBytesPerSec: null,
    ramBytes: 17_179_869_184,
    cpuCores: 8,
    cpuModel: 'Intel Core i7-1360P',
    os: 'linux',
    confidence: 'partial',
  };
}

describe('createHardwareProfileRepository (F3-1·F3-3)', () => {
  let db: DatabaseSync;
  let now: Date;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    now = new Date(T1);
  });

  function createRepo() {
    return createHardwareProfileRepository(db, () => now);
  }

  it('프로필이 없으면 get()과 getStoredHardware() 모두 null을 반환한다', () => {
    const repo = createRepo();

    expect(repo.get()).toBeNull();
    expect(repo.getStoredHardware()).toBeNull();
  });

  it('saveDetected로 다중 GPU를 포함한 프로필을 저장하고 왕복 조회한다', () => {
    const repo = createRepo();
    const detected = createMultiGpuProfile();

    const saved = repo.saveDetected(detected);

    expect(saved).toEqual({
      ...detected,
      detectedAt: T1,
      override: null,
    });
    expect(repo.get()).toEqual(saved);
    expect(repo.getStoredHardware()).toEqual({
      availableBytes: detected.availableBytes,
      bandwidthBytesPerSec: detected.bandwidthBytesPerSec,
      memoryType: 'dedicated',
      ramBytes: detected.ramBytes,
      os: 'win32',
      gpus: [
        { name: 'NVIDIA GeForce RTX 4090' },
        { name: 'AMD Radeon Graphics' },
      ],
    });
  });

  it('saveDetected 재실행 시 기본값에서는 기존 보정을 보존하고 clearOverride: true면 초기화한다', () => {
    const repo = createRepo();
    repo.saveDetected(createMultiGpuProfile());

    now = new Date(T2);
    repo.saveOverride({
      gpuId: 'nvidia-rtx-4070',
      availableBytes: 12_884_901_888,
    });

    now = new Date(T3);
    const updatedDetected = createMultiGpuProfile({
      availableBytes: 17_179_869_184,
      confidence: 'partial',
    });
    const preserved = repo.saveDetected(updatedDetected);

    expect(preserved).toEqual({
      ...updatedDetected,
      detectedAt: T3,
      override: {
        gpuId: 'nvidia-rtx-4070',
        availableBytes: 12_884_901_888,
        updatedAt: T2,
      },
    });
    // reader는 보정이 있어도 감지 값을 돌려준다.
    expect(repo.getStoredHardware()?.availableBytes).toBe(17_179_869_184);

    now = new Date(T4);
    const stillPreserved = repo.saveDetected(updatedDetected, {
      clearOverride: false,
    });
    expect(stillPreserved.override).toEqual({
      gpuId: 'nvidia-rtx-4070',
      availableBytes: 12_884_901_888,
      updatedAt: T2,
    });

    now = new Date(T5);
    const cleared = repo.saveDetected(updatedDetected, {
      clearOverride: true,
    });
    expect(cleared).toEqual({
      ...updatedDetected,
      detectedAt: T5,
      override: null,
    });
    expect(repo.getStoredHardware()?.availableBytes).toBe(17_179_869_184);
  });

  it('saveOverride는 기존 행의 보정만 갱신하고 getStoredHardware()는 보정과 무관하게 감지 값을 돌려준다', () => {
    const repo = createRepo();
    const detected = createMultiGpuProfile();
    repo.saveDetected(detected);

    now = new Date(T2);
    const gpuOnlyOverride = repo.saveOverride({
      gpuId: 'apple-m4-pro',
      availableBytes: null,
    });
    expect(gpuOnlyOverride.override).toEqual({
      gpuId: 'apple-m4-pro',
      availableBytes: null,
      updatedAt: T2,
    });
    expect(repo.getStoredHardware()?.availableBytes).toBe(
      detected.availableBytes,
    );

    now = new Date(T3);
    const fallbackIgnored = createCpuOnlyProfile();
    const bytesOverride = repo.saveOverride(
      {
        gpuId: 'nvidia-rtx-4080',
        availableBytes: 17_179_869_184,
      },
      fallbackIgnored,
    );
    expect(bytesOverride).toEqual({
      ...detected,
      detectedAt: T1,
      override: {
        gpuId: 'nvidia-rtx-4080',
        availableBytes: 17_179_869_184,
        updatedAt: T3,
      },
    });
    // 보정 반영은 services/hardware-resolve가 한다. reader가 또 반영하면 이중 적용이 된다.
    expect(repo.getStoredHardware()?.availableBytes).toBe(
      detected.availableBytes,
    );
  });

  it('행이 없을 때 saveOverride는 fallbackDetected가 있으면 생성하고 없으면 에러를 던진다', () => {
    const repo = createRepo();

    expect(() =>
      repo.saveOverride({
        gpuId: 'nvidia-rtx-4070',
        availableBytes: 12_884_901_888,
      }),
    ).toThrow(/프로필/);
    expect(repo.get()).toBeNull();

    const fallback = createCpuOnlyProfile();
    const created = repo.saveOverride(
      {
        gpuId: 'nvidia-rtx-4070',
        availableBytes: 12_884_901_888,
      },
      fallback,
    );

    expect(created).toEqual({
      ...fallback,
      detectedAt: T1,
      override: {
        gpuId: 'nvidia-rtx-4070',
        availableBytes: 12_884_901_888,
        updatedAt: T1,
      },
    });
    expect(repo.getStoredHardware()).toEqual({
      availableBytes: fallback.availableBytes,
      bandwidthBytesPerSec: null,
      memoryType: 'cpu_only',
      ramBytes: fallback.ramBytes,
      os: 'linux',
      gpus: [],
    });
  });

  it('clearOverride()는 보정 컬럼만 초기화하고 감지 값은 유지하며 빈 테이블에서도 안전하다', () => {
    const repo = createRepo();

    expect(() => repo.clearOverride()).not.toThrow();
    expect(repo.get()).toBeNull();

    const detected = createMultiGpuProfile();
    repo.saveDetected(detected);
    now = new Date(T2);
    repo.saveOverride({
      gpuId: 'nvidia-rtx-4070',
      availableBytes: 12_884_901_888,
    });

    repo.clearOverride();

    expect(repo.get()).toEqual({
      ...detected,
      detectedAt: T1,
      override: null,
    });
    expect(repo.getStoredHardware()?.availableBytes).toBe(
      detected.availableBytes,
    );
  });

  it('gpus_json 형식이 유효하지 않으면 get()에서 오류를 던진다', () => {
    const repo = createRepo();
    const insertRawGpusJson = (gpusJson: string) => {
      db.prepare(
        `INSERT INTO hardware_profile
           (id, gpus_json, memory_type, available_bytes, ram_bytes,
            cpu_cores, cpu_model, os, confidence, detected_at)
         VALUES (1, ?, 'cpu_only', 100, 200, 4, 'CPU', 'linux', 'partial', ?)
         ON CONFLICT (id) DO UPDATE SET gpus_json = excluded.gpus_json`,
      ).run(gpusJson, T1);
    };

    insertRawGpusJson('{}');
    expect(() => repo.get()).toThrow(/배열/);

    insertRawGpusJson(JSON.stringify([{ name: 'Only Name' }]));
    expect(() => repo.get()).toThrow(/형식/);

    insertRawGpusJson(
      JSON.stringify([
        {
          id: 123,
          name: 'GPU',
          vendor: 'Vendor',
          vramBytes: null,
          bandwidthBytesPerSec: null,
          memoryType: 'dedicated',
        },
      ]),
    );
    expect(() => repo.get()).toThrow(/id/);

    insertRawGpusJson(
      JSON.stringify([
        {
          id: null,
          name: 'GPU',
          vendor: 'Vendor',
          vramBytes: null,
          bandwidthBytesPerSec: null,
          memoryType: 'hbm',
        },
      ]),
    );
    expect(() => repo.get()).toThrow(/memoryType/);
  });

  it('override_updated_at만 null인 비정상 보정 행도 detectedAt 폴백으로 안전하게 읽는다', () => {
    const repo = createRepo();
    repo.saveDetected(createMultiGpuProfile());
    db.prepare(
      'UPDATE hardware_profile SET override_available_bytes = 1024 WHERE id = 1',
    ).run();

    expect(repo.get()?.override).toEqual({
      gpuId: null,
      availableBytes: 1024,
      updatedAt: T1,
    });
  });
});

describe('createHardwareProfileReader 호환성 (F1-3)', () => {
  it('reader는 저장된 감지 값만 읽고 수동 보정은 반영하지 않는다', async () => {
    const db = await openUserDb(IN_MEMORY);
    const reader = createHardwareProfileReader(db);
    const repo = createHardwareProfileRepository(db, () => new Date(T1));

    expect(reader.getStoredHardware()).toBeNull();

    const detected = createMultiGpuProfile({
      os: 'darwin',
      memoryType: 'unified',
      availableBytes: 24_000_000_000,
    });
    repo.saveDetected(detected);

    expect(reader.getStoredHardware()).toEqual({
      availableBytes: 24_000_000_000,
      bandwidthBytesPerSec: detected.bandwidthBytesPerSec,
      memoryType: 'unified',
      ramBytes: detected.ramBytes,
      os: 'darwin',
      gpus: [
        { name: 'NVIDIA GeForce RTX 4090' },
        { name: 'AMD Radeon Graphics' },
      ],
    });

    repo.saveOverride({ gpuId: null, availableBytes: 18_000_000_000 });
    expect(reader.getStoredHardware()?.availableBytes).toBe(24_000_000_000);

    repo.clearOverride();
    expect(reader.getStoredHardware()?.availableBytes).toBe(24_000_000_000);
  });
});
