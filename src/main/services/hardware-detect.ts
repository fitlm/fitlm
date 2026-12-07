// F3-1 PC 사양 감지 서비스. 조회(systeminformation·nvidia-smi·sysfs) → 프로필 계산 → user.db 저장을 묶는다.
// 외부 조회와 저장소는 모두 주입받아 IPC·실제 장치 없이 테스트한다.
//
// 주의: systeminformation은 내부에서 execSync(Linux dmidecode, Windows PowerShell 등)를 써서
// 조회 동안 Main 이벤트 루프를 잠깐 막는다. 아래 전체 타임아웃은 비동기로 멈춘 조회만 끊을 수 있고
// 이 동기 차단은 끊지 못한다. 근본 해결은 utilityProcess 분리이며 이 서비스의 범위 밖이다.
import {
  buildHardwareProfile,
  type GpuCatalogEntry,
  type NativeHardwareProfile,
  type NativeProbeResult,
  type SystemHardwareInput,
} from '../adapters/hardware-native';
import { SystemInfoError } from '../adapters/system-info';
import type {
  HardwareProfileRepository,
  StoredHardwareProfile,
} from '../db/hardware-profile-repository';
import { log } from '../logger';
import type {
  HardwareDetectInput,
  HardwareOverrideInput,
  HardwareProfile,
} from '../../shared/ipc';
import { toHardwareProfile } from './hardware-resolve';

/**
 * 감지 전체(시스템 조회 + 네이티브 보조 조회 + 프로필 계산)에 주는 상한(ms).
 * 외부 명령은 따로 5초에 끊기고(`NATIVE_COMMAND_TIMEOUT_MS`), systeminformation이 여러 명령을 차례로 부르는
 * 느린 PC(Windows PowerShell 콜드 스타트 등)도 끝낼 수 있는 값이다.
 */
export const HARDWARE_DETECT_TIMEOUT_MS = 30_000;

/** 감지 단계의 모든 실패. IPC 핸들러가 `HARDWARE_DETECT_FAILED`로 바꾼다. 저장소(DB) 오류는 포함하지 않는다. */
export class HardwareDetectError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HardwareDetectError';
  }
}

/** 수동 보정 입력이 잘못됐을 때 던진다. IPC 핸들러가 code 그대로 응답 코드로 쓴다. */
export class HardwareOverrideError extends Error {
  readonly code: 'VALIDATION_ERROR' | 'GPU_NOT_FOUND';

  constructor(
    code: 'VALIDATION_ERROR' | 'GPU_NOT_FOUND',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'HardwareOverrideError';
    this.code = code;
  }
}

export interface HardwareDetectDeps {
  readSystem: () => Promise<SystemHardwareInput>;
  probeNative: () => Promise<NativeProbeResult>;
  loadCatalog: () => readonly GpuCatalogEntry<string>[];
  repository: Pick<
    HardwareProfileRepository,
    'get' | 'saveDetected' | 'saveOverride' | 'clearOverride'
  >;
  /**
   * 저장된 프로필이 없고 자동 감지도 실패했을 때 보정 저장에 쓸 OS·CPU·RAM(GPU 없음) 조회. 없으면 감지 오류를 그대로 낸다.
   * 감지가 실패한 직후에도 사용자가 GPU를 직접 고를 수 있어야 한다(F3-3).
   */
  readFallbackSystem?: () => SystemHardwareInput;
  platform?: NodeJS.Platform;
  arch?: string;
  /** 테스트용. 기본값은 `HARDWARE_DETECT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface HardwareDetector {
  detect: (input?: HardwareDetectInput) => Promise<HardwareProfile>;
  /** F3-3. null이면 보정을 지우고 다시 감지한다. */
  saveOverride: (
    input: HardwareOverrideInput | null,
  ) => Promise<HardwareProfile>;
}

// 원인 메시지에는 어떤 값이 들어올지 알 수 없어(명령 출력, 경로 등) 우리가 만든 SystemInfoError만 그대로 쓴다.
function describeFailure(error: unknown): string {
  if (error instanceof SystemInfoError) {
    return error.message;
  }
  return error instanceof Error ? error.name : '알 수 없는 오류';
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new HardwareDetectError(
            `PC 사양 조회가 ${Math.round(ms / 1000)}초 안에 끝나지 않았습니다`,
          ),
        ),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createHardwareDetector(
  deps: HardwareDetectDeps,
): HardwareDetector {
  const timeoutMs = deps.timeoutMs ?? HARDWARE_DETECT_TIMEOUT_MS;
  // 앱 시작 감지와 화면 호출이 겹쳐도 조회는 한 번만 한다.
  let inFlight: Promise<HardwareProfile> | null = null;

  async function detectProfile(): Promise<NativeHardwareProfile<string>> {
    try {
      const [system, nativeProbe] = await Promise.all([
        deps.readSystem(),
        deps.probeNative(),
      ]);
      return buildHardwareProfile({
        system,
        nativeProbe,
        catalog: deps.loadCatalog(),
        platform: deps.platform,
        arch: deps.arch,
      });
    } catch (error: unknown) {
      throw new HardwareDetectError(
        `PC 사양을 조회하지 못했습니다 (${describeFailure(error)})`,
        { cause: error },
      );
    }
  }

  async function runDetection(): Promise<HardwareProfile> {
    // 시간 초과로 포기한 조회가 나중에 끝나도 그 결과는 저장하지 않는다(저장은 여기서만 한다).
    const profile = await withTimeout(detectProfile(), timeoutMs);
    return toHardwareProfile(
      deps.repository.saveDetected(profile),
      deps.loadCatalog(),
    );
  }

  // 저장된 프로필이 없을 때 보정 행을 만들 기본값. 감지가 실패해도 가능한 범위(OS·CPU·RAM)로 채운다.
  async function detectFallback(): Promise<NativeHardwareProfile<string>> {
    try {
      return await withTimeout(detectProfile(), timeoutMs);
    } catch (error: unknown) {
      if (!deps.readFallbackSystem) {
        throw error;
      }
      log.warn('사양 감지에 실패해 기본 조회값으로 보정을 저장합니다', error);
      try {
        return buildHardwareProfile({
          system: deps.readFallbackSystem(),
          nativeProbe: {
            nvidiaGpus: [],
            linuxAmdGpus: [],
            wiredLimitBytes: null,
          },
          catalog: deps.loadCatalog(),
          platform: deps.platform,
          arch: deps.arch,
        });
      } catch (fallbackError: unknown) {
        throw new HardwareDetectError(
          `PC 사양을 조회하지 못했습니다 (${describeFailure(fallbackError)})`,
          { cause: fallbackError },
        );
      }
    }
  }

  function validateOverride(input: HardwareOverrideInput): {
    gpuId: string | null;
    availableBytes: number | null;
  } {
    if (input.gpuId === undefined && input.availableBytes === undefined) {
      throw new HardwareOverrideError(
        'VALIDATION_ERROR',
        'gpuId와 availableBytes 중 하나는 필요합니다',
      );
    }
    if (input.gpuId !== undefined) {
      const gpu = deps.loadCatalog().find((entry) => entry.id === input.gpuId);
      if (!gpu) {
        throw new HardwareOverrideError(
          'GPU_NOT_FOUND',
          `gpuId=${input.gpuId}`,
        );
      }
      // 통합 메모리 GPU는 VRAM이 없어 사용할 메모리를 직접 받아야 한다.
      if (
        (gpu.vramBytes ?? null) === null &&
        input.availableBytes === undefined
      ) {
        throw new HardwareOverrideError(
          'VALIDATION_ERROR',
          '통합 메모리 GPU는 availableBytes를 함께 보내야 합니다',
        );
      }
    }
    return {
      gpuId: input.gpuId ?? null,
      availableBytes: input.availableBytes ?? null,
    };
  }

  function readStored(): StoredHardwareProfile | null {
    try {
      return deps.repository.get();
    } catch (error: unknown) {
      // 저장된 행이 깨져 있어도 다시 감지하면 덮어써서 복구된다.
      log.warn('저장된 하드웨어 프로필을 읽지 못해 다시 감지합니다', error);
      return null;
    }
  }

  async function detect(input?: HardwareDetectInput): Promise<HardwareProfile> {
    if (input?.force !== true) {
      const stored = readStored();
      if (stored !== null) {
        return toHardwareProfile(stored, deps.loadCatalog());
      }
    }

    // force 여부와 관계없이 진행 중인 감지가 있으면 그 결과를 함께 받는다.
    if (inFlight !== null) {
      return inFlight;
    }
    const current = runDetection();
    inFlight = current;
    try {
      return await current;
    } finally {
      if (inFlight === current) {
        inFlight = null;
      }
    }
  }

  async function saveOverride(
    input: HardwareOverrideInput | null,
  ): Promise<HardwareProfile> {
    if (input === null) {
      // saveDetected는 clearOverride 옵션이 없으면 보정 컬럼을 보존하므로, 먼저 지운 뒤 다시 감지한다.
      deps.repository.clearOverride();
      return detect({ force: true });
    }

    const override = validateOverride(input);
    // 행이 있으면 보정 컬럼만 갱신하므로 기본값은 행이 없을 때만 만든다.
    const hasStored = readStored() !== null;
    const fallback = hasStored ? undefined : await detectFallback();
    const saved = deps.repository.saveOverride(override, fallback);
    return toHardwareProfile(saved, deps.loadCatalog());
  }

  return { detect, saveOverride };
}
