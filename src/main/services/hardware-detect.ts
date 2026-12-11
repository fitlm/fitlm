// F3-1 PC 사양 감지 서비스. 조회(systeminformation·nvidia-smi·sysfs) → 프로필 계산 → user.db 저장을 묶는다.
// 외부 조회와 저장소는 모두 주입받아 IPC·실제 장치 없이 테스트한다.
//
// 주의: systeminformation의 일부 조회는 동기 호출이라 Main 이벤트 루프를 잠깐 막는다
// (Windows graphics()의 nvidia-smi execFileSync, Linux dmidecode, macOS ioreg 등. Windows PowerShell은 spawn이라 비동기다).
// 아래 전체 타임아웃은 비동기로 멈춘 조회만 끊을 수 있고 이 동기 차단은 끊지 못한다.
// 대시보드 모니터도 같은 조회를 주기적으로 부르므로, 감지만 utilityProcess로 옮겨서는 해결되지 않는다.
import { isDeepStrictEqual } from 'node:util';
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
  GpuInfo,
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

/**
 * 시작 재감지 결과가 저장본과 다를 때 한 번 더 감지하기까지 기다리는 시간(ms). 가정값이다.
 * 일시적인 조회 실패(PowerShell·nvidia-smi가 잠깐 실패)가 지나갈 만큼 두되, 바뀐 사양이 너무 늦게 반영되지 않게 한다.
 */
export const HARDWARE_RECHECK_DELAY_MS = 60_000;

/** 감지 단계의 모든 실패. IPC 핸들러가 `HARDWARE_DETECT_FAILED`로 바꾼다. 저장소(DB) 오류는 포함하지 않는다. */
export class HardwareDetectError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HardwareDetectError';
  }
}

/** 하드웨어 정보 수집에 동의하지 않았는데 자동 감지가 필요할 때 던진다. IPC 핸들러가 `HARDWARE_CONSENT_REQUIRED`로 바꾼다. */
export class HardwareConsentError extends Error {
  constructor() {
    super('하드웨어 정보 수집에 동의해야 자동 감지할 수 있습니다');
    this.name = 'HardwareConsentError';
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
    'get' | 'saveDetected' | 'saveOverride' | 'clearOverride' | 'delete'
  >;
  /** F3-1 수집 동의. null은 아직 묻지 않음. true일 때만 자동 감지(GPU·드라이버·Metal 조회)를 한다. */
  consent: {
    get: () => boolean | null;
    set: (granted: boolean) => void;
  };
  /**
   * 저장된 프로필이 없고 자동 감지도 실패했을 때 보정 저장에 쓸 OS·CPU·RAM(GPU 없음) 조회. 없으면 감지 오류를 그대로 낸다.
   * 감지가 실패한 직후에도 사용자가 GPU를 직접 고를 수 있어야 한다(F3-3).
   */
  readFallbackSystem?: () => SystemHardwareInput;
  platform?: NodeJS.Platform;
  arch?: string;
  /** 테스트용. 기본값은 `HARDWARE_DETECT_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** 테스트용. 기본값은 `HARDWARE_RECHECK_DELAY_MS`. */
  recheckDelayMs?: number;
}

export interface HardwareDetector {
  detect: (input?: HardwareDetectInput) => Promise<HardwareProfile>;
  /** F3-3. null이면 보정을 지우고 다시 감지한다. */
  saveOverride: (
    input: HardwareOverrideInput | null,
  ) => Promise<HardwareProfile>;
  /**
   * 앱 시작 때 부른다(명세 F3-1). 저장본이 없으면 감지해 저장한다. 있으면 다시 감지해 저장본과 비교하고,
   * 다르면 `recheckDelayMs` 뒤 한 번 더 감지해 두 결과가 같을 때만 저장한다. 보정 값은 건드리지 않는다.
   * 기다리는 동안 사용자가 감지·보정으로 저장하면 그만둔다. 던지지 않는다.
   */
  refreshInBackground: () => Promise<void>;
  getConsent: () => boolean | null;
  /** false(거부·철회)면 저장된 사양을 지우고 기다리던 재감지를 버린다. */
  setConsent: (granted: boolean) => void;
}

// 원인 메시지에는 어떤 값이 들어올지 알 수 없어(명령 출력, 경로 등) 우리가 만든 SystemInfoError만 그대로 쓴다.
function describeFailure(error: unknown): string {
  if (error instanceof SystemInfoError) {
    return error.message;
  }
  return error instanceof Error ? error.name : '알 수 없는 오류';
}

// 비교용으로 감지 필드만 같은 모양으로 꺼낸다. 저장본의 detectedAt·override는 빠진다.
// 반환 타입을 명시해 두어 프로필이나 GPU에 필드가 늘면 여기서 타입 오류가 난다.
function detectedFields(
  profile: NativeHardwareProfile<string>,
): NativeHardwareProfile<string> {
  return {
    gpus: profile.gpus.map(
      (gpu): GpuInfo<string> => ({
        id: gpu.id,
        name: gpu.name,
        vendor: gpu.vendor,
        vramBytes: gpu.vramBytes,
        bandwidthBytesPerSec: gpu.bandwidthBytesPerSec,
        memoryType: gpu.memoryType,
      }),
    ),
    memoryType: profile.memoryType,
    availableBytes: profile.availableBytes,
    bandwidthBytesPerSec: profile.bandwidthBytesPerSec,
    ramBytes: profile.ramBytes,
    cpuCores: profile.cpuCores,
    cpuModel: profile.cpuModel,
    os: profile.os,
    confidence: profile.confidence,
  };
}

/** 두 감지 결과의 감지 필드가 모두 같은지. GPU는 순서까지 본다. 보정 값은 비교하지 않는다. */
export function isSameDetection(
  a: NativeHardwareProfile<string>,
  b: NativeHardwareProfile<string>,
): boolean {
  return isDeepStrictEqual(detectedFields(a), detectedFields(b));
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
  const recheckDelayMs = deps.recheckDelayMs ?? HARDWARE_RECHECK_DELAY_MS;
  // 화면의 감지 호출이 겹쳐도 감지·저장은 한 번만 한다.
  let inFlight: Promise<HardwareProfile> | null = null;
  // 저장하지 않는 조회. 시작 재감지와 화면 호출이 겹쳐도 조회는 한 번만 한다.
  let probeInFlight: Promise<NativeHardwareProfile<string>> | null = null;
  // 사용자가 감지·보정으로 저장할 때마다 올린다. 시작 재감지는 매 단계 뒤 다시 보고, 바뀌었으면 그만둔다.
  // 1분 전 결과가 사용자가 방금 받은 결과를 덮으면 안 되기 때문이다.
  let userSaveGeneration = 0;
  let pendingRecheck: {
    timer: ReturnType<typeof setTimeout>;
    wake: () => void;
  } | null = null;

  async function detectProfile(): Promise<NativeHardwareProfile<string>> {
    try {
      const [system, nativeProbe] = await Promise.all([
        deps.readSystem(),
        deps.probeNative(),
      ]);
      const profile = buildHardwareProfile({
        system,
        nativeProbe,
        catalog: deps.loadCatalog(),
        platform: deps.platform,
        arch: deps.arch,
        useWiredLimit: true,
      });
      logUnifiedMemorySource(profile, nativeProbe);
      return profile;
    } catch (error: unknown) {
      throw new HardwareDetectError(
        `PC 사양을 조회하지 못했습니다 (${describeFailure(error)})`,
        { cause: error },
      );
    }
  }

  // 통합 메모리(Apple Silicon만)면 어느 값으로 availableBytes를 정했는지 남긴다. 값은 남기지 않는다(기기 정보).
  // Metal 값과 RAM 비율은 화면에서 구분되지 않아, 패키징한 앱에서 Metal 조회가 됐는지 볼 곳이 로그뿐이다.
  function logUnifiedMemorySource(
    profile: NativeHardwareProfile<string>,
    nativeProbe: NativeProbeResult,
  ): void {
    if (profile.memoryType !== 'unified') {
      return;
    }
    const source =
      nativeProbe.metalRecommendedBytes !== null
        ? 'Metal 권장 상한'
        : nativeProbe.wiredLimitBytes !== null
          ? 'iogpu.wired_limit_mb'
          : 'RAM 비율';
    log.info(`통합 메모리 사용 가능량 출처: ${source}`);
  }

  // 저장하지 않는 감지 한 번. 시간 초과로 포기한 조회가 나중에 끝나도 그 결과는 쓰지 않는다.
  function probeOnce(): Promise<NativeHardwareProfile<string>> {
    if (probeInFlight === null) {
      const current = withTimeout(detectProfile(), timeoutMs).finally(() => {
        if (probeInFlight === current) {
          probeInFlight = null;
        }
      });
      probeInFlight = current;
    }
    return probeInFlight;
  }

  // 사용자가 저장했으니 기다리던 시작 재감지를 버린다.
  function supersedeBackgroundRecheck(): void {
    userSaveGeneration += 1;
    if (pendingRecheck !== null) {
      clearTimeout(pendingRecheck.timer);
      pendingRecheck.wake();
      pendingRecheck = null;
    }
  }

  // 시간이 다 되면 true, 그 전에 사용자가 저장하면 false. 타이머는 앱 종료를 붙잡지 않는다.
  function waitForRecheck(): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingRecheck = null;
        resolve(true);
      }, recheckDelayMs);
      timer.unref?.();
      pendingRecheck = { timer, wake: () => resolve(false) };
    });
  }

  const consented = () => deps.consent.get() === true;

  async function runDetection(): Promise<HardwareProfile> {
    if (!consented()) {
      throw new HardwareConsentError();
    }
    const profile = await probeOnce();
    // 조회 중에 철회했으면 지운 사양을 되살리지 않는다.
    if (!consented()) {
      throw new HardwareConsentError();
    }
    const saved = deps.repository.saveDetected(profile);
    supersedeBackgroundRecheck();
    return toHardwareProfile(saved, deps.loadCatalog());
  }

  // 저장된 프로필이 없을 때 보정 행을 만들 기본값. 감지가 실패해도 가능한 범위(OS·CPU·RAM)로 채운다.
  // 동의하지 않았으면 자동 감지 없이 OS 기본값(OS·CPU·RAM)만 읽는다.
  async function detectFallback(): Promise<NativeHardwareProfile<string>> {
    try {
      if (!consented()) {
        throw new HardwareConsentError();
      }
      return await withTimeout(detectProfile(), timeoutMs);
    } catch (error: unknown) {
      if (!deps.readFallbackSystem) {
        throw error;
      }
      if (!(error instanceof HardwareConsentError)) {
        log.warn('사양 감지에 실패해 기본 조회값으로 보정을 저장합니다', error);
      }
      try {
        return buildHardwareProfile({
          system: deps.readFallbackSystem(),
          nativeProbe: {
            nvidiaGpus: [],
            linuxAmdGpus: [],
            wiredLimitBytes: null,
            metalRecommendedBytes: null,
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
      // 다시 감지할 수 없으면 보정을 지우기 전에 멈춘다. 지우고 나면 감지되지 않은 기본값만 남는다.
      if (!consented()) {
        throw new HardwareConsentError();
      }
      // saveDetected는 clearOverride 옵션이 없으면 보정 컬럼을 보존하므로, 먼저 지운 뒤 다시 감지한다.
      deps.repository.clearOverride();
      return detect({ force: true });
    }

    const override = validateOverride(input);
    // 행이 있으면 보정 컬럼만 갱신하므로 기본값은 행이 없을 때만 만든다.
    const hasStored = readStored() !== null;
    const fallback = hasStored ? undefined : await detectFallback();
    const saved = deps.repository.saveOverride(override, fallback);
    supersedeBackgroundRecheck();
    return toHardwareProfile(saved, deps.loadCatalog());
  }

  // 일시적인 조회 실패(GPU 0개, 값이 빈 컨트롤러, nvidia-smi 대신 다른 출처의 VRAM)는 두 번 똑같이 나오지 않고,
  // 하드웨어·드라이버·감지 규칙이 바뀐 결과는 똑같이 나온다. 그래서 결과 모양을 가리지 않고 두 번 같을 때만 저장한다.
  // 갈림길마다 결과를 한 줄 남긴다(값은 남기지 않는다). 아무 줄도 없으면 같음·저장본 없음·기다리는 중을 구분할 수 없다.
  async function recheckStored(stored: StoredHardwareProfile): Promise<void> {
    const generation = userSaveGeneration;
    const superseded = () => {
      if (generation === userSaveGeneration) {
        return false;
      }
      log.info('시작 재감지: 사용자가 사양을 저장해 그만둡니다');
      return true;
    };

    const first = await probeOnce();
    if (superseded()) {
      return;
    }
    if (isSameDetection(first, stored)) {
      log.info('시작 재감지: 저장된 사양과 같습니다');
      return;
    }
    log.info(
      `시작 재감지: 저장된 사양과 달라 ${Math.round(recheckDelayMs / 1000)}초 뒤 다시 감지합니다`,
    );
    // 사용자 저장으로 깨어났으면 세대가 이미 올라 있어 superseded()가 그만둔다는 줄을 남긴다.
    const elapsed = await waitForRecheck();
    if (superseded() || !elapsed) {
      return;
    }
    const second = await probeOnce();
    if (superseded()) {
      return;
    }
    if (!isSameDetection(first, second)) {
      log.warn('시작 재감지: 두 번의 결과가 달라 저장된 사양을 그대로 둡니다');
      return;
    }
    if (!consented()) {
      log.info('시작 재감지: 동의를 철회해 저장하지 않습니다');
      return;
    }
    // 사용자 감지가 이 조회를 함께 받았다면 여기가 먼저 같은 결과를 저장하고 사용자 저장이 뒤따른다.
    // 같은 값을 두 번 쓸 뿐 사용자 결과를 덮지는 않는다.
    deps.repository.saveDetected(second);
    log.info('시작 재감지: 바뀐 사양을 저장했습니다');
  }

  async function refreshInBackground(): Promise<void> {
    if (!consented()) {
      log.info(
        '시작 감지: 하드웨어 정보 수집에 동의하지 않아 감지하지 않습니다',
      );
      return;
    }
    const stored = readStored();
    if (stored === null) {
      // 첫 실행이거나 저장된 행이 깨졌다. 비교할 것이 없으니 감지해 바로 저장한다.
      try {
        await detect();
        log.info('시작 감지: 저장된 사양이 없어 감지해 저장했습니다');
      } catch (error: unknown) {
        log.error('시작 때 사양 감지 실패', error);
      }
      return;
    }
    try {
      await recheckStored(stored);
    } catch (error: unknown) {
      log.warn('시작 재감지 실패, 저장된 사양을 그대로 둡니다', error);
    }
  }

  function setConsent(granted: boolean): void {
    deps.consent.set(granted);
    if (!granted) {
      deps.repository.delete();
      supersedeBackgroundRecheck();
    }
  }

  return {
    detect,
    saveOverride,
    refreshInBackground,
    getConsent: deps.consent.get,
    setConsent,
  };
}
