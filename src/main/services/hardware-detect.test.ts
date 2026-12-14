import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BYTES_PER_MIB,
  type NativeProbeResult,
  type SystemHardwareInput,
} from '../adapters/hardware-native';
import { SystemInfoError } from '../adapters/system-info';
import { IN_MEMORY, openUserDb } from '../db/connection';
import {
  createHardwareProfileReader,
  createHardwareProfileRepository,
} from '../db/hardware-profile-repository';
import { log } from '../logger';
import { loadGpus } from '../seed/gpus';
import {
  createHardwareDetector,
  HARDWARE_DETECT_TIMEOUT_MS,
  HARDWARE_RECHECK_DELAY_MS,
  HardwareConsentError,
  HardwareDetectError,
  HardwareOverrideError,
  isSameDetection,
  type HardwareDetectDeps,
  type HardwareDetector,
} from './hardware-detect';
import { createStoredHardwareReader } from './hardware-resolve';

const GIB = 1024 ** 3;

const NO_NATIVE: NativeProbeResult = {
  nvidiaGpus: [],
  linuxAmdGpus: [],
  wiredLimitBytes: null,
  metalRecommendedBytes: null,
};

// GPU 없는 Linux PC
function cpuOnlySystem(
  overrides: Partial<SystemHardwareInput> = {},
): SystemHardwareInput {
  return {
    gpus: [],
    ramBytes: 8 * GIB,
    cpuCores: 2,
    cpuModel: 'Test CPU',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function memoryConsent(initial: boolean | null) {
  let granted = initial;
  return {
    get: () => granted,
    set: (value: boolean) => {
      granted = value;
    },
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('거부되어야 하는데 성공했습니다');
}

function asDetectError(value: unknown): HardwareDetectError {
  if (!(value instanceof HardwareDetectError)) {
    throw new Error(`HardwareDetectError가 아닙니다: ${String(value)}`);
  }
  return value;
}

describe('createHardwareDetector (F3-1)', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(overrides: Partial<HardwareDetectDeps> = {}) {
    const {
      readSystem: readSystemImpl,
      probeNative: probeNativeImpl,
      ...rest
    } = overrides;
    const readSystem = vi.fn<HardwareDetectDeps['readSystem']>(
      readSystemImpl ?? (async () => cpuOnlySystem()),
    );
    const probeNative = vi.fn<HardwareDetectDeps['probeNative']>(
      probeNativeImpl ?? (async () => NO_NATIVE),
    );
    const repository = createHardwareProfileRepository(db);
    const detector = createHardwareDetector({
      readSystem,
      probeNative,
      loadCatalog: loadGpus,
      repository,
      consent: memoryConsent(true),
      platform: 'linux',
      arch: 'x64',
      ...rest,
    });
    return {
      detector,
      readSystem,
      probeNative,
      repository,
      reader: createHardwareProfileReader(db),
    };
  }

  describe('감지와 저장', () => {
    it('저장된 프로필이 없으면 감지해 cpu_only 프로필을 저장하고, 추천이 읽는 getStoredHardware()가 null이 아니게 된다', async () => {
      const { detector, reader } = setup();
      expect(reader.getStoredHardware()).toBeNull();

      const profile = await detector.detect();

      expect(profile).toEqual({
        gpus: [],
        memoryType: 'cpu_only',
        availableBytes: Math.floor((8 * GIB * 7) / 10),
        bandwidthBytesPerSec: null,
        ramBytes: 8 * GIB,
        cpuCores: 2,
        cpuModel: 'Test CPU',
        os: 'linux',
        confidence: 'detected',
      });
      expect(reader.getStoredHardware()).toEqual({
        availableBytes: Math.floor((8 * GIB * 7) / 10),
        bandwidthBytesPerSec: null,
        memoryType: 'cpu_only',
        ramBytes: 8 * GIB,
        os: 'linux',
        gpus: [],
      });
    });

    it('응답에는 저장 전용 필드(detectedAt, override)를 싣지 않는다', async () => {
      const { detector } = setup();

      const profile = await detector.detect();

      expect(Object.keys(profile).sort()).toEqual([
        'availableBytes',
        'bandwidthBytesPerSec',
        'confidence',
        'cpuCores',
        'cpuModel',
        'gpus',
        'memoryType',
        'os',
        'ramBytes',
      ]);
    });

    it('시스템 조회와 네이티브 보조 조회를 합쳐 외장 GPU 프로필을 만든다', async () => {
      const { detector, reader } = setup({
        readSystem: async () =>
          cpuOnlySystem({
            ramBytes: 32 * GIB,
            gpus: [
              {
                name: 'NVIDIA GeForce RTX 4090',
                vendor: 'nvidia',
                // WMI AdapterRAM 4GiB 한계
                vramBytes: 4 * GIB,
                vramDynamic: false,
                pciBusId: '0000:01:00.0',
              },
            ],
          }),
        probeNative: async () => ({
          ...NO_NATIVE,
          nvidiaGpus: [
            {
              index: 0,
              name: 'NVIDIA GeForce RTX 4090',
              vramBytes: 24564 * BYTES_PER_MIB,
              pciBusId: '0000:01:00.0',
            },
          ],
        }),
      });

      const profile = await detector.detect();

      expect(profile.memoryType).toBe('dedicated');
      expect(profile.availableBytes).toBe(24564 * BYTES_PER_MIB);
      expect(profile.gpus).toHaveLength(1);
      expect(profile.gpus[0]).toMatchObject({
        id: 'nvidia-rtx-4090',
        vendor: 'nvidia',
        vramBytes: 24564 * BYTES_PER_MIB,
      });
      expect(reader.getStoredHardware()?.availableBytes).toBe(
        24564 * BYTES_PER_MIB,
      );
    });

    it('nvidia-smi로만 잡힌 GPU도 소문자 vendor로 저장된다', async () => {
      const { detector, repository } = setup({
        probeNative: async () => ({
          ...NO_NATIVE,
          nvidiaGpus: [
            {
              index: 0,
              name: 'NVIDIA GeForce RTX 4090',
              vramBytes: 24564 * BYTES_PER_MIB,
              pciBusId: null,
            },
          ],
        }),
      });

      await detector.detect();

      expect(repository.get()?.gpus[0]?.vendor).toBe('nvidia');
    });

    it('같은 이름 변형(RTX 4060 Ti)은 감지한 VRAM으로 실제 기준 데이터 항목에 붙는다', async () => {
      const { detector } = setup({
        readSystem: async () =>
          cpuOnlySystem({
            gpus: [
              {
                name: 'NVIDIA GeForce RTX 4060 Ti',
                vendor: 'nvidia',
                vramBytes: 16380 * BYTES_PER_MIB,
                vramDynamic: false,
              },
            ],
          }),
      });

      const profile = await detector.detect();

      expect(profile.gpus[0]?.id).toBe('nvidia-rtx-4060-ti-16gb');
      expect(profile.availableBytes).toBe(16380 * BYTES_PER_MIB);
      expect(profile.bandwidthBytesPerSec).not.toBeNull();
    });
  });

  describe('캐시와 force', () => {
    it('저장본이 있으면 다시 감지하지 않고 저장본을 돌려준다', async () => {
      const { detector, readSystem, probeNative } = setup();
      const first = await detector.detect();
      readSystem.mockClear();
      probeNative.mockClear();

      const second = await detector.detect();
      const third = await detector.detect({ force: false });

      expect(second).toEqual(first);
      expect(third).toEqual(first);
      expect(readSystem).not.toHaveBeenCalled();
      expect(probeNative).not.toHaveBeenCalled();
    });

    it('앱을 다시 켠 것처럼 새 detector도 저장본을 먼저 쓴다', async () => {
      const first = setup();
      const saved = await first.detector.detect();

      const second = setup();
      const cached = await second.detector.detect();

      expect(cached).toEqual(saved);
      expect(second.readSystem).not.toHaveBeenCalled();
    });

    it('force: true면 저장본이 있어도 다시 감지해 저장한다', async () => {
      const { detector, readSystem, reader } = setup();
      await detector.detect();
      readSystem.mockImplementation(async () =>
        cpuOnlySystem({ ramBytes: 16 * GIB, cpuCores: 4 }),
      );

      const profile = await detector.detect({ force: true });

      expect(readSystem).toHaveBeenCalledTimes(2);
      expect(profile.ramBytes).toBe(16 * GIB);
      expect(profile.cpuCores).toBe(4);
      expect(reader.getStoredHardware()?.ramBytes).toBe(16 * GIB);
    });

    it('저장된 행이 깨져 있으면 저장본을 믿지 않고 다시 감지해 덮어쓴다', async () => {
      const { detector, readSystem, repository } = setup();
      await detector.detect();
      // gpus_json이 배열이 아니면 저장소 get()이 던진다.
      db.exec(`UPDATE hardware_profile SET gpus_json = '{}' WHERE id = 1`);
      expect(() => repository.get()).toThrow();
      readSystem.mockClear();

      const profile = await detector.detect();

      expect(readSystem).toHaveBeenCalledTimes(1);
      expect(profile.gpus).toEqual([]);
      expect(repository.get()?.gpus).toEqual([]);
    });

    it('재감지는 수동 보정 컬럼을 지우지 않는다', async () => {
      const { detector, repository } = setup();
      await detector.detect();
      repository.saveOverride({ gpuId: null, availableBytes: 3 * GIB });

      await detector.detect({ force: true });

      expect(repository.get()?.override?.availableBytes).toBe(3 * GIB);
    });

    it('보정이 있으면 응답에 availableBytes가 반영되고 confidence가 manual이다', async () => {
      const { detector, repository } = setup();
      const detected = await detector.detect();
      repository.saveOverride({ gpuId: null, availableBytes: 3 * GIB });

      const profile = await detector.detect();

      expect(profile).toEqual({
        ...detected,
        availableBytes: 3 * GIB,
        confidence: 'manual',
      });
    });
  });

  describe('수동 보정 (F3-3)', () => {
    const RTX_4090 = 'nvidia-rtx-4090';
    const APPLE_M4_PRO = 'apple-m4-pro';

    it('보정 GPU의 메모리·대역폭·memoryType을 응답과 추천이 읽는 값 모두에 읽을 때 반영한다', async () => {
      const { detector, repository } = setup();
      const detected = await detector.detect();
      expect(detected.memoryType).toBe('cpu_only');
      const gpu = loadGpus().find((g) => g.id === RTX_4090);

      const saved = await detector.saveOverride({ gpuId: RTX_4090 });

      expect(saved).toMatchObject({
        availableBytes: gpu?.vramBytes,
        bandwidthBytesPerSec: gpu?.bandwidthBytesPerSec,
        memoryType: 'dedicated',
        confidence: 'manual',
        ramBytes: detected.ramBytes,
      });
      // 저장 행은 감지 값 그대로이고(마이그레이션·재계산 없음) 읽는 쪽에서 푼다.
      expect(repository.get()?.availableBytes).toBe(detected.availableBytes);
      expect(repository.get()?.memoryType).toBe('cpu_only');
      expect(await detector.detect()).toEqual(saved);
      expect(
        createStoredHardwareReader({
          getStored: repository.get,
          loadCatalog: loadGpus,
        })(),
      ).toMatchObject({
        availableBytes: gpu?.vramBytes,
        bandwidthBytesPerSec: gpu?.bandwidthBytesPerSec,
        memoryType: 'dedicated',
      });
    });

    it('gpuId와 availableBytes를 함께 주면 availableBytes가 우선하고 대역폭은 GPU 값이다', async () => {
      const { detector } = setup();

      const saved = await detector.saveOverride({
        gpuId: RTX_4090,
        availableBytes: 10 * GIB,
      });

      expect(saved.availableBytes).toBe(10 * GIB);
      expect(saved.bandwidthBytesPerSec).toBe(1_008_000_000_000);
      expect(saved.memoryType).toBe('dedicated');
    });

    it('통합 메모리 GPU는 availableBytes와 함께 주면 unified로 반영된다', async () => {
      const { detector } = setup();

      const saved = await detector.saveOverride({
        gpuId: APPLE_M4_PRO,
        availableBytes: 20 * GIB,
      });

      expect(saved).toMatchObject({
        availableBytes: 20 * GIB,
        bandwidthBytesPerSec: 273_000_000_000,
        memoryType: 'unified',
        confidence: 'manual',
      });
    });

    it('availableBytes만 주면 대역폭과 memoryType은 감지 값이다', async () => {
      const { detector } = setup();
      const detected = await detector.detect();

      const saved = await detector.saveOverride({ availableBytes: 3 * GIB });

      expect(saved).toEqual({
        ...detected,
        availableBytes: 3 * GIB,
        confidence: 'manual',
      });
    });

    it('{}와 unified GPU의 availableBytes 누락은 VALIDATION_ERROR이고 저장하지 않는다', async () => {
      const { detector, repository } = setup();
      await detector.detect();

      const empty = await rejection(detector.saveOverride({}));
      const unified = await rejection(
        detector.saveOverride({ gpuId: APPLE_M4_PRO }),
      );

      for (const error of [empty, unified]) {
        expect(error).toBeInstanceOf(HardwareOverrideError);
        expect(error).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
      expect(repository.get()?.override).toBeNull();
    });

    it('없는 gpuId는 GPU_NOT_FOUND다', async () => {
      const { detector, repository } = setup();
      await detector.detect();

      const error = await rejection(
        detector.saveOverride({ gpuId: 'no-such-gpu' }),
      );

      expect(error).toMatchObject({ code: 'GPU_NOT_FOUND' });
      expect(repository.get()?.override).toBeNull();
    });

    it('저장된 프로필이 없으면 기본 조회값(OS·CPU·RAM)으로 채워 보정을 저장한다', async () => {
      const { detector, repository } = setup();

      const saved = await detector.saveOverride({ gpuId: RTX_4090 });

      expect(saved).toMatchObject({
        os: 'linux',
        cpuCores: 2,
        cpuModel: 'Test CPU',
        ramBytes: 8 * GIB,
        confidence: 'manual',
      });
      expect(repository.get()?.override?.gpuId).toBe(RTX_4090);
    });

    it('저장된 프로필이 없고 감지도 실패하면 readFallbackSystem 값으로 채운다', async () => {
      const readFallbackSystem = vi.fn(() =>
        cpuOnlySystem({ ramBytes: 16 * GIB, cpuCores: 4, cpuModel: 'Basic' }),
      );
      const { detector, repository } = setup({
        readSystem: async () => {
          throw new SystemInfoError('mem', 'RAM 용량을 조회하지 못했습니다.');
        },
        readFallbackSystem,
      });

      const saved = await detector.saveOverride({ availableBytes: 6 * GIB });

      expect(readFallbackSystem).toHaveBeenCalledTimes(1);
      expect(saved).toMatchObject({
        ramBytes: 16 * GIB,
        cpuCores: 4,
        cpuModel: 'Basic',
        availableBytes: 6 * GIB,
        confidence: 'manual',
      });
      expect(repository.get()).not.toBeNull();
    });

    it('감지가 실패하고 대체 조회도 없으면 HardwareDetectError를 던지고 저장하지 않는다', async () => {
      const { detector, repository } = setup({
        readSystem: async () => {
          throw new SystemInfoError('mem', 'RAM 용량을 조회하지 못했습니다.');
        },
      });

      const error = await rejection(
        detector.saveOverride({ availableBytes: 6 * GIB }),
      );

      expect(error).toBeInstanceOf(HardwareDetectError);
      expect(repository.get()).toBeNull();
    });

    it('null이면 보정을 지우고 강제로 다시 감지해 detected 프로필을 돌려준다', async () => {
      const { detector, repository, readSystem } = setup();
      await detector.saveOverride({ gpuId: RTX_4090 });
      expect(readSystem).toHaveBeenCalledTimes(1);

      const restored = await detector.saveOverride(null);

      expect(readSystem).toHaveBeenCalledTimes(2);
      expect(restored.confidence).toBe('detected');
      expect(restored.memoryType).toBe('cpu_only');
      expect(repository.get()?.override).toBeNull();
    });

    it('null 뒤 감지가 실패해도 보정은 이미 지워져 있다', async () => {
      let fail = false;
      const { detector, repository } = setup({
        readSystem: async () => {
          if (fail) {
            throw new SystemInfoError('mem', 'RAM 용량을 조회하지 못했습니다.');
          }
          return cpuOnlySystem();
        },
      });
      await detector.saveOverride({ availableBytes: 3 * GIB });
      fail = true;

      const error = await rejection(detector.saveOverride(null));

      expect(error).toBeInstanceOf(HardwareDetectError);
      expect(repository.get()?.override).toBeNull();
    });

    it('보정 뒤 재감지해도 보정이 응답에 남는다', async () => {
      const { detector } = setup();
      await detector.saveOverride({ availableBytes: 3 * GIB });

      const profile = await detector.detect({ force: true });

      expect(profile.availableBytes).toBe(3 * GIB);
      expect(profile.confidence).toBe('manual');
    });
  });

  describe('동시 호출', () => {
    it('여러 번 겹쳐 불려도 감지는 한 번만 하고 같은 결과를 돌려준다', async () => {
      const gate = deferred<SystemHardwareInput>();
      const { detector, readSystem, probeNative } = setup({
        readSystem: () => gate.promise,
      });

      const calls = [
        detector.detect(),
        detector.detect({ force: true }),
        detector.detect({ force: false }),
      ];
      gate.resolve(cpuOnlySystem());
      const results = await Promise.all(calls);

      expect(readSystem).toHaveBeenCalledTimes(1);
      expect(probeNative).toHaveBeenCalledTimes(1);
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
    });

    it('끝난 뒤에는 새 감지를 시작할 수 있다', async () => {
      const { detector, readSystem } = setup();

      await Promise.all([detector.detect(), detector.detect()]);
      await detector.detect({ force: true });

      expect(readSystem).toHaveBeenCalledTimes(2);
    });

    it('실패한 감지도 겹친 호출 모두에 같은 오류를 주고, 다음 호출은 다시 시도한다', async () => {
      const gate = deferred<SystemHardwareInput>();
      let calls = 0;
      const { detector, readSystem, reader } = setup({
        readSystem: () =>
          ++calls === 1 ? gate.promise : Promise.resolve(cpuOnlySystem()),
      });

      const first = rejection(detector.detect());
      const second = rejection(detector.detect());
      gate.reject(
        new SystemInfoError('mem', 'RAM 용량을 조회하지 못했습니다.'),
      );
      const errors = await Promise.all([first, second]);

      expect(asDetectError(errors[0])).toBe(asDetectError(errors[1]));
      expect(readSystem).toHaveBeenCalledTimes(1);
      expect(reader.getStoredHardware()).toBeNull();

      await expect(detector.detect()).resolves.toMatchObject({
        memoryType: 'cpu_only',
      });
      expect(readSystem).toHaveBeenCalledTimes(2);
    });
  });

  describe('실패', () => {
    it('RAM·CPU를 못 읽으면(SystemInfoError) HardwareDetectError로 바꾸고 아무것도 저장하지 않는다', async () => {
      const cause = new SystemInfoError(
        'mem',
        'RAM 용량을 조회하지 못했습니다.',
      );
      const { detector, reader } = setup({
        readSystem: async () => {
          throw cause;
        },
      });

      const error = asDetectError(await rejection(detector.detect()));

      expect(error.message).toContain('RAM 용량을 조회하지 못했습니다.');
      expect(error.cause).toBe(cause);
      expect(reader.getStoredHardware()).toBeNull();
    });

    it('그 밖의 오류도 HardwareDetectError이고 메시지에 원인의 내용을 싣지 않는다', async () => {
      const { detector } = setup({
        probeNative: async () => {
          throw new Error('spawn /home/someone/secret ENOENT');
        },
      });

      const error = asDetectError(await rejection(detector.detect()));

      expect(error.message).not.toContain('someone');
      expect(error.message).not.toContain('secret');
    });

    it('지원하지 않는 OS는 프로필 계산에서 던져도 HardwareDetectError다', async () => {
      const { detector } = setup({ platform: 'freebsd' });

      asDetectError(await rejection(detector.detect()));
    });

    it('감지에 실패해도 이미 저장된 프로필은 그대로다', async () => {
      const { detector, readSystem, reader } = setup();
      const saved = await detector.detect();
      readSystem.mockRejectedValue(new Error('boom'));

      asDetectError(await rejection(detector.detect({ force: true })));
      await expect(detector.detect()).resolves.toEqual(saved);
      expect(reader.getStoredHardware()?.ramBytes).toBe(8 * GIB);
    });
  });

  describe('전체 타임아웃', () => {
    it('조회가 끝나지 않으면 30초 뒤 HardwareDetectError로 끝난다', async () => {
      vi.useFakeTimers();
      const { detector, reader } = setup({
        readSystem: () => new Promise(() => undefined),
      });
      expect(HARDWARE_DETECT_TIMEOUT_MS).toBe(30_000);

      const pending = Symbol('pending');
      let outcome: unknown = pending;
      void (async () => {
        try {
          outcome = await detector.detect();
        } catch (error: unknown) {
          outcome = error;
        }
      })();

      await vi.advanceTimersByTimeAsync(HARDWARE_DETECT_TIMEOUT_MS - 1);
      expect(outcome).toBe(pending);

      await vi.advanceTimersByTimeAsync(1);
      expect(asDetectError(outcome).message).toContain('30초');
      expect(reader.getStoredHardware()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('시간 초과 뒤 늦게 끝난 조회는 저장하지 않고, 다음 호출은 새로 감지한다', async () => {
      vi.useFakeTimers();
      const gate = deferred<SystemHardwareInput>();
      let calls = 0;
      const { detector, readSystem, reader } = setup({
        readSystem: () =>
          ++calls === 1
            ? gate.promise
            : Promise.resolve(cpuOnlySystem({ cpuCores: 6 })),
        timeoutMs: 1_000,
      });

      const timedOut = rejection(detector.detect());
      await vi.advanceTimersByTimeAsync(1_000);
      asDetectError(await timedOut);

      gate.resolve(cpuOnlySystem({ cpuCores: 2 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(reader.getStoredHardware()).toBeNull();

      const profile = await detector.detect();
      expect(profile.cpuCores).toBe(6);
      expect(readSystem).toHaveBeenCalledTimes(2);
    });

    it('제때 끝나면 타이머를 남기지 않는다', async () => {
      vi.useFakeTimers();
      const { detector } = setup();

      await detector.detect();

      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('통합 메모리 사용 가능량 출처 (명세 F3-1)', () => {
    const APPLE_SYSTEM = cpuOnlySystem({
      ramBytes: 8 * GIB,
      gpus: [
        {
          name: 'Apple M1',
          vendor: 'Apple',
          vramBytes: 8 * GIB,
          vramDynamic: true,
        },
      ],
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['Metal 권장 상한', 5 * GIB, 7 * GIB, 5 * GIB],
      ['iogpu.wired_limit_mb', null, 7 * GIB, 7 * GIB],
      ['RAM 비율', null, null, 6 * GIB],
    ])(
      'Apple Silicon은 %s으로 정하고 출처만 로그에 남긴다',
      async (source, metalRecommendedBytes, wiredLimitBytes, expected) => {
        const info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
        const { detector } = setup({
          platform: 'darwin',
          arch: 'arm64',
          readSystem: async () => APPLE_SYSTEM,
          probeNative: async () => ({
            ...NO_NATIVE,
            metalRecommendedBytes,
            wiredLimitBytes,
          }),
        });

        const profile = await detector.detect();

        expect(profile.memoryType).toBe('unified');
        expect(profile.availableBytes).toBe(expected);
        expect(info).toHaveBeenCalledWith(
          `통합 메모리 사용 가능량 출처: ${source}`,
        );
        // 값은 기기 정보라 남기지 않는다.
        const logged = info.mock.calls.flat().join('\n');
        expect(logged).not.toContain(String(expected));
        expect(logged).not.toContain(String(expected / GIB));
      },
    );

    it('통합 메모리가 아니면 출처를 남기지 않는다', async () => {
      const info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
      const { detector } = setup();

      await detector.detect();

      expect(info).not.toHaveBeenCalled();
    });
  });

  describe('앱 시작 재감지 refreshInBackground (명세 F3-1)', () => {
    const RTX_SYSTEM = cpuOnlySystem({
      ramBytes: 32 * GIB,
      gpus: [
        {
          name: 'NVIDIA GeForce RTX 4090',
          vendor: 'nvidia',
          // WMI AdapterRAM 4GiB 한계. nvidia-smi가 실패하면 이 값이 남는다.
          vramBytes: 4 * GIB,
          vramDynamic: false,
          pciBusId: '0000:01:00.0',
        },
      ],
    });
    const RTX_NATIVE: NativeProbeResult = {
      ...NO_NATIVE,
      nvidiaGpus: [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24564 * BYTES_PER_MIB,
          pciBusId: '0000:01:00.0',
        },
      ],
    };

    let info: ReturnType<typeof vi.spyOn>;
    let warn: ReturnType<typeof vi.spyOn>;
    let error: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
      warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
      error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function settled(promise: Promise<void>): () => boolean {
      let done = false;
      void promise.then(() => {
        done = true;
      });
      return () => done;
    }

    // 8GiB cpu_only로 저장해 두고, 이후 조회는 16GiB를 돌려주게 한다.
    async function storedThenChanged() {
      const ctx = setup();
      await ctx.detector.detect();
      const stored = ctx.repository.get();
      ctx.readSystem.mockImplementation(async () =>
        cpuOnlySystem({ ramBytes: 16 * GIB }),
      );
      const saveDetected = vi.spyOn(ctx.repository, 'saveDetected');
      return { ...ctx, stored, saveDetected };
    }

    it('기다리는 간격은 60초다', () => {
      expect(HARDWARE_RECHECK_DELAY_MS).toBe(60_000);
    });

    it('저장본이 없으면 감지해 바로 저장한다', async () => {
      const { detector, readSystem, reader } = setup();

      await detector.refreshInBackground();

      expect(readSystem).toHaveBeenCalledTimes(1);
      expect(reader.getStoredHardware()?.ramBytes).toBe(8 * GIB);
      expect(vi.getTimerCount()).toBe(0);
      expect(info).toHaveBeenCalledWith(
        '시작 감지: 저장된 사양이 없어 감지해 저장했습니다',
      );
    });

    it('저장된 행이 깨져 있으면 저장본이 없는 것처럼 감지해 덮어쓴다', async () => {
      const { detector, readSystem, repository } = setup();
      await detector.detect();
      db.exec(`UPDATE hardware_profile SET gpus_json = '{}' WHERE id = 1`);
      readSystem.mockClear();

      await detector.refreshInBackground();

      expect(readSystem).toHaveBeenCalledTimes(1);
      expect(repository.get()?.gpus).toEqual([]);
    });

    it('저장본이 없고 감지도 실패하면 로그만 남기고 던지지 않는다', async () => {
      const { detector, reader } = setup({
        readSystem: async () => {
          throw new Error('boom');
        },
      });

      await expect(detector.refreshInBackground()).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledTimes(1);
      expect(reader.getStoredHardware()).toBeNull();
    });

    it.each([
      ['cpu_only', cpuOnlySystem(), NO_NATIVE],
      ['외장 GPU', RTX_SYSTEM, RTX_NATIVE],
    ])(
      '%s 결과가 저장본과 같으면 저장하지 않고 기다리지도 않는다',
      async (_label, system, native) => {
        const { detector, readSystem, repository } = setup({
          readSystem: async () => system,
          probeNative: async () => native,
        });
        await detector.detect();
        const stored = repository.get();
        const saveDetected = vi.spyOn(repository, 'saveDetected');

        await detector.refreshInBackground();

        expect(readSystem).toHaveBeenCalledTimes(2);
        expect(saveDetected).not.toHaveBeenCalled();
        expect(repository.get()).toEqual(stored);
        expect(vi.getTimerCount()).toBe(0);
        expect(info).toHaveBeenCalledWith(
          '시작 재감지: 저장된 사양과 같습니다',
        );
      },
    );

    it('다르면 바로 저장하지 않고, 간격 뒤 같은 결과가 나오면 저장한다', async () => {
      const { detector, readSystem, reader, saveDetected } =
        await storedThenChanged();

      const refresh = detector.refreshInBackground();
      const isDone = settled(refresh);
      await vi.advanceTimersByTimeAsync(0);
      expect(readSystem).toHaveBeenCalledTimes(2);
      expect(saveDetected).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(
        '시작 재감지: 저장된 사양과 달라 60초 뒤 다시 감지합니다',
      );

      await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS - 1);
      expect(readSystem).toHaveBeenCalledTimes(2);
      expect(isDone()).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await refresh;
      expect(readSystem).toHaveBeenCalledTimes(3);
      expect(saveDetected).toHaveBeenCalledTimes(1);
      expect(reader.getStoredHardware()?.ramBytes).toBe(16 * GIB);
      expect(info).toHaveBeenCalledWith(
        '시작 재감지: 바뀐 사양을 저장했습니다',
      );
      expect(vi.getTimerCount()).toBe(0);
    });

    it('간격 뒤 결과가 첫 결과와 다르면 저장본을 두고 경고만 남긴다', async () => {
      const { detector, readSystem, repository, stored, saveDetected } =
        await storedThenChanged();
      readSystem
        .mockResolvedValueOnce(cpuOnlySystem({ ramBytes: 16 * GIB }))
        .mockResolvedValueOnce(cpuOnlySystem({ ramBytes: 32 * GIB }));

      const refresh = detector.refreshInBackground();
      await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);
      await refresh;

      expect(readSystem).toHaveBeenCalledTimes(3);
      expect(saveDetected).not.toHaveBeenCalled();
      expect(repository.get()).toEqual(stored);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it.each([
      // systeminformation과 nvidia-smi가 함께 GPU를 놓친 경우. 하나만 놓치면 병합이 메운다.
      ['GPU가 0개인 결과', { ...RTX_SYSTEM, gpus: [] }, NO_NATIVE],
      ['nvidia-smi가 실패해 VRAM만 다른 결과', RTX_SYSTEM, NO_NATIVE],
    ])(
      '%s가 한 번만 나오면 저장하지 않는다',
      async (_label, transientSystem, transientNative) => {
        const { detector, readSystem, probeNative, repository } = setup({
          readSystem: async () => RTX_SYSTEM,
          probeNative: async () => RTX_NATIVE,
        });
        await detector.detect();
        const stored = repository.get();
        readSystem.mockResolvedValueOnce(transientSystem);
        probeNative.mockResolvedValueOnce(transientNative);

        const refresh = detector.refreshInBackground();
        await vi.advanceTimersByTimeAsync(0);
        // 첫 결과가 저장본과 달라 두 번째 감지를 기다린다.
        expect(vi.getTimerCount()).toBe(1);

        await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);
        await refresh;

        expect(readSystem).toHaveBeenCalledTimes(3);
        expect(repository.get()).toEqual(stored);
        expect(warn).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['첫 감지', 1],
      ['두 번째 감지', 2],
    ])(
      '%s가 실패해도 저장본이 남고 던지지 않는다',
      async (_label, failingCall) => {
        const { detector, readSystem, repository, stored, saveDetected } =
          await storedThenChanged();
        let calls = 0;
        readSystem.mockImplementation(async () => {
          calls += 1;
          if (calls === failingCall) {
            throw new Error('boom');
          }
          return cpuOnlySystem({ ramBytes: 16 * GIB });
        });

        const refresh = detector.refreshInBackground();
        await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);

        await expect(refresh).resolves.toBeUndefined();
        expect(calls).toBe(failingCall);
        expect(saveDetected).not.toHaveBeenCalled();
        expect(repository.get()).toEqual(stored);
        expect(warn).toHaveBeenCalledWith(
          '시작 재감지 실패, 저장된 사양을 그대로 둡니다',
          expect.any(HardwareDetectError),
        );
      },
    );

    it('감지가 끝나지 않으면 전체 타임아웃 뒤 저장본을 두고 끝난다', async () => {
      const { detector, readSystem, repository, stored } =
        await storedThenChanged();
      readSystem.mockImplementation(() => new Promise(() => undefined));

      const refresh = detector.refreshInBackground();
      await vi.advanceTimersByTimeAsync(HARDWARE_DETECT_TIMEOUT_MS);

      await expect(refresh).resolves.toBeUndefined();
      expect(repository.get()).toEqual(stored);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each<[string, (detector: HardwareDetector) => Promise<unknown>, number]>(
      [
        ['detect({ force: true })', (d) => d.detect({ force: true }), 16 * GIB],
        ['saveOverride(null)', (d) => d.saveOverride(null), 16 * GIB],
        [
          'saveOverride(availableBytes)',
          (d) => d.saveOverride({ availableBytes: 3 * GIB }),
          8 * GIB,
        ],
      ],
    )(
      '기다리는 중에 %s가 오면 그 결과를 바로 저장하고, 간격이 지나도 더 감지·저장하지 않는다',
      async (_label, userSave, expectedRam) => {
        const { detector, readSystem, reader, saveDetected } =
          await storedThenChanged();

        const refresh = detector.refreshInBackground();
        const isDone = settled(refresh);
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(1);

        await userSave(detector);
        await vi.advanceTimersByTimeAsync(0);
        expect(isDone()).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        expect(info).toHaveBeenCalledWith(
          '시작 재감지: 사용자가 사양을 저장해 그만둡니다',
        );
        const probes = readSystem.mock.calls.length;
        const saves = saveDetected.mock.calls.length;

        await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);

        expect(readSystem).toHaveBeenCalledTimes(probes);
        expect(saveDetected).toHaveBeenCalledTimes(saves);
        expect(reader.getStoredHardware()?.ramBytes).toBe(expectedRam);
      },
    );

    it('백그라운드 첫 감지 중에 detect({ force: true })가 오면 조회는 한 번이고 바로 저장하며, 뒤따르는 백그라운드 저장이 없다', async () => {
      const { detector, readSystem, reader, saveDetected } =
        await storedThenChanged();
      const gate = deferred<SystemHardwareInput>();
      readSystem.mockImplementationOnce(() => gate.promise);

      const refresh = detector.refreshInBackground();
      const userDetect = detector.detect({ force: true });
      gate.resolve(cpuOnlySystem({ ramBytes: 16 * GIB }));

      await expect(userDetect).resolves.toMatchObject({ ramBytes: 16 * GIB });
      await vi.advanceTimersByTimeAsync(0);
      await refresh;
      await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);

      expect(readSystem).toHaveBeenCalledTimes(2);
      expect(saveDetected).toHaveBeenCalledTimes(1);
      expect(reader.getStoredHardware()?.ramBytes).toBe(16 * GIB);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('두 번째 감지 중에 보정을 저장하면 그 뒤 백그라운드 결과로 덮지 않는다', async () => {
      const { detector, readSystem, reader, saveDetected } =
        await storedThenChanged();
      const gate = deferred<SystemHardwareInput>();
      readSystem
        .mockResolvedValueOnce(cpuOnlySystem({ ramBytes: 16 * GIB }))
        .mockImplementationOnce(() => gate.promise);

      const refresh = detector.refreshInBackground();
      await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);
      expect(readSystem).toHaveBeenCalledTimes(3);
      // 저장본이 있으면 보정 저장은 조회 없이 끝난다. 사용자는 8GiB 감지값과 보정을 받는다.
      await expect(
        detector.saveOverride({ availableBytes: 3 * GIB }),
      ).resolves.toMatchObject({ ramBytes: 8 * GIB, availableBytes: 3 * GIB });
      gate.resolve(cpuOnlySystem({ ramBytes: 16 * GIB }));
      await refresh;

      expect(saveDetected).not.toHaveBeenCalled();
      expect(reader.getStoredHardware()?.ramBytes).toBe(8 * GIB);
      expect(info).toHaveBeenCalledWith(
        '시작 재감지: 사용자가 사양을 저장해 그만둡니다',
      );
    });

    it('백그라운드 저장도 수동 보정 컬럼을 지우지 않는다', async () => {
      const { detector, repository } = await storedThenChanged();
      repository.saveOverride({ gpuId: null, availableBytes: 3 * GIB });

      const refresh = detector.refreshInBackground();
      await vi.advanceTimersByTimeAsync(HARDWARE_RECHECK_DELAY_MS);
      await refresh;

      expect(repository.get()?.ramBytes).toBe(16 * GIB);
      expect(repository.get()?.override?.availableBytes).toBe(3 * GIB);
    });
  });

  describe('수집 동의 (F3-1)', () => {
    it('동의하지 않았으면 새 감지는 HardwareConsentError이고 시스템을 조회하지 않는다', async () => {
      const { detector, readSystem, probeNative, repository } = setup({
        consent: memoryConsent(null),
      });

      const error = await rejection(detector.detect({ force: true }));

      expect(error).toBeInstanceOf(HardwareConsentError);
      expect(readSystem).not.toHaveBeenCalled();
      expect(probeNative).not.toHaveBeenCalled();
      expect(repository.get()).toBeNull();
    });

    it('거부했으면 수동 보정은 자동 감지 없이 기본 조회값으로 저장하고, 저장본은 detect로 받는다', async () => {
      const readFallbackSystem = vi.fn(() => cpuOnlySystem());
      const { detector, readSystem } = setup({
        consent: memoryConsent(false),
        readFallbackSystem,
      });

      const saved = await detector.saveOverride({ availableBytes: 6 * GIB });

      expect(readSystem).not.toHaveBeenCalled();
      expect(readFallbackSystem).toHaveBeenCalledTimes(1);
      expect(saved).toMatchObject({
        availableBytes: 6 * GIB,
        confidence: 'manual',
      });
      await expect(detector.detect()).resolves.toEqual(saved);
    });

    it('거부했으면 보정 지우기는 보정을 남긴 채 HardwareConsentError다', async () => {
      const { detector, repository } = setup({
        consent: memoryConsent(false),
        readFallbackSystem: () => cpuOnlySystem(),
      });
      await detector.saveOverride({ availableBytes: 6 * GIB });

      const error = await rejection(detector.saveOverride(null));

      expect(error).toBeInstanceOf(HardwareConsentError);
      expect(repository.get()?.override?.availableBytes).toBe(6 * GIB);
    });

    it('동의하지 않았으면 시작 감지를 하지 않는다', async () => {
      const { detector, readSystem, repository } = setup({
        consent: memoryConsent(null),
      });

      await detector.refreshInBackground();

      expect(readSystem).not.toHaveBeenCalled();
      expect(repository.get()).toBeNull();
    });

    it('철회하면 저장된 사양(보정 포함)을 지운다', async () => {
      const { detector, repository } = setup();
      await detector.detect();
      await detector.saveOverride({ availableBytes: 6 * GIB });

      detector.setConsent(false);

      expect(detector.getConsent()).toBe(false);
      expect(repository.get()).toBeNull();
    });

    it('감지 중에 철회하면 결과를 저장하지 않는다', async () => {
      const system = deferred<SystemHardwareInput>();
      const { detector, repository } = setup({
        readSystem: () => system.promise,
      });

      const detecting = detector.detect();
      detector.setConsent(false);
      system.resolve(cpuOnlySystem());

      expect(await rejection(detecting)).toBeInstanceOf(HardwareConsentError);
      expect(repository.get()).toBeNull();
    });
  });
});

describe('isSameDetection', () => {
  const BASE = {
    gpus: [
      {
        id: 'a',
        name: 'GPU A',
        vendor: 'nvidia',
        vramBytes: 8 * GIB,
        bandwidthBytesPerSec: 1,
        memoryType: 'dedicated' as const,
      },
      {
        id: null,
        name: 'GPU B',
        vendor: 'amd',
        vramBytes: 4 * GIB,
        bandwidthBytesPerSec: null,
        memoryType: 'dedicated' as const,
      },
    ],
    memoryType: 'dedicated' as const,
    availableBytes: 8 * GIB,
    bandwidthBytesPerSec: 1,
    ramBytes: 16 * GIB,
    cpuCores: 8,
    cpuModel: 'Test CPU',
    os: 'linux' as const,
    confidence: 'detected' as const,
  };

  it('저장 전용 필드(detectedAt, override)는 보지 않는다', () => {
    expect(
      isSameDetection(BASE, {
        ...BASE,
        detectedAt: '2026-01-01T00:00:00.000Z',
        override: { gpuId: null, availableBytes: GIB },
      } as typeof BASE),
    ).toBe(true);
  });

  it('GPU 순서가 다르면 다르다', () => {
    expect(
      isSameDetection(BASE, { ...BASE, gpus: [...BASE.gpus].reverse() }),
    ).toBe(false);
  });

  it('GPU 항목의 필드 하나만 달라도 다르다', () => {
    const [first, second] = BASE.gpus;
    expect(
      isSameDetection(BASE, {
        ...BASE,
        gpus: [first, { ...second, vramBytes: 2 * GIB }],
      }),
    ).toBe(false);
  });

  it('프로필 필드 하나만 달라도 다르다', () => {
    expect(isSameDetection(BASE, { ...BASE, cpuCores: 4 })).toBe(false);
  });
});
