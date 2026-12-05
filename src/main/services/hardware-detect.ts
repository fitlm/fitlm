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
import type { HardwareDetectInput, HardwareProfile } from '../../shared/ipc';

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

export interface HardwareDetectDeps {
  readSystem: () => Promise<SystemHardwareInput>;
  probeNative: () => Promise<NativeProbeResult>;
  loadCatalog: () => readonly GpuCatalogEntry<string>[];
  repository: Pick<HardwareProfileRepository, 'get' | 'saveDetected'>;
  platform?: NodeJS.Platform;
  arch?: string;
  /** 테스트용. 기본값은 `HARDWARE_DETECT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface HardwareDetector {
  detect: (input?: HardwareDetectInput) => Promise<HardwareProfile>;
}

// 저장 형식(StoredHardwareProfile)에서 화면에 줄 필드만 고른다.
// 수동 보정(override)은 F3-3이 이 함수에서 반영한다. 지금은 보정을 저장하는 경로가 없어 항상 null이다.
function toHardwareProfile(stored: StoredHardwareProfile): HardwareProfile {
  return {
    gpus: stored.gpus,
    memoryType: stored.memoryType,
    availableBytes: stored.availableBytes,
    bandwidthBytesPerSec: stored.bandwidthBytesPerSec,
    ramBytes: stored.ramBytes,
    cpuCores: stored.cpuCores,
    cpuModel: stored.cpuModel,
    os: stored.os,
    confidence: stored.confidence,
  };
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
    return toHardwareProfile(deps.repository.saveDetected(profile));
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

  return {
    async detect(input) {
      if (input?.force !== true) {
        const stored = readStored();
        if (stored !== null) {
          return toHardwareProfile(stored);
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
    },
  };
}
