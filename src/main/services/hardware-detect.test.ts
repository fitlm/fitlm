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
import { loadGpus } from '../seed/gpus';
import {
  createHardwareDetector,
  HARDWARE_DETECT_TIMEOUT_MS,
  HardwareDetectError,
  type HardwareDetectDeps,
} from './hardware-detect';

const GIB = 1024 ** 3;

const NO_NATIVE: NativeProbeResult = {
  nvidiaGpus: [],
  linuxAmdGpus: [],
  wiredLimitBytes: null,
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

    it('보정이 있어도 응답은 저장된 감지 값이다(보정 반영은 F3-3)', async () => {
      const { detector, repository } = setup();
      const detected = await detector.detect();
      repository.saveOverride({ gpuId: null, availableBytes: 3 * GIB });

      const profile = await detector.detect();

      expect(profile).toEqual(detected);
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
});
