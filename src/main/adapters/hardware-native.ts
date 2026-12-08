import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type {
  GpuInfo,
  HardwareConfidence,
  HardwareMemoryType,
  HardwareOs,
} from '../../shared/ipc';
import type { SeedGpu } from '../seed/gpus';

/** 1 MiB에 해당하는 바이트 수 (1024 × 1024). */
export const BYTES_PER_MIB = 1_048_576;

/**
 * 네이티브 OS 명령 한 개가 결과를 내야 하는 상한(ms).
 * `execFile`의 timeout은 SIGTERM을 보낸 뒤 프로세스가 끝나기를 기다려서 상한이 되지 못한다.
 * 그래서 호출 쪽에서도 이 시간에 결과를 끊는다(`runWithDeadline`).
 */
export const NATIVE_COMMAND_TIMEOUT_MS = 5_000;

/**
 * 같은 이름의 변형(예: RTX 4060 Ti 8GB·16GB)을 감지한 VRAM으로 고를 때 허용하는 오차 비율.
 * nvidia-smi의 MiB 값(8188 MiB)과 sysfs 값이 표기 용량(8 GiB)보다 조금 작은 것을 흡수한다.
 * 변형끼리 용량이 20% 이상 벌어져 있어 이 값으로는 두 변형이 겹치지 않는다.
 */
export const GPU_VRAM_MATCH_TOLERANCE_RATIO = 0.05;

/** Windows 환경에서 순차 탐색할 `nvidia-smi` 실행 후보 경로 목록. */
export const WINDOWS_NVIDIA_SMI_CANDIDATES: readonly string[] = [
  'nvidia-smi',
  path.win32.join('C:\\', 'Windows', 'System32', 'nvidia-smi.exe'),
  path.win32.join(
    'C:\\',
    'Program Files',
    'NVIDIA Corporation',
    'NVSMI',
    'nvidia-smi.exe',
  ),
];

/** 통합 메모리 및 CPU 전용 환경의 기본 가용 메모리 할당 비율. */
export const DEFAULT_MEMORY_ALLOCATION_RATIOS: Readonly<MemoryAllocationRatios> =
  {
    unifiedNumerator: 3,
    unifiedDenominator: 4,
    cpuOnlyNumerator: 7,
    cpuOnlyDenominator: 10,
  };

const NVIDIA_SMI_ARGS: readonly string[] = [
  '--query-gpu=index,name,memory.total,pci.bus_id',
  '--format=csv,noheader,nounits',
];

const NVIDIA_VENDOR: SeedGpu['vendor'] = 'nvidia';

const LINUX_DRM_SYSFS_ROOT = '/sys/class/drm';
const AMD_PCI_VENDOR_ID = '0x1002';

const LEADING_GPU_PREFIXES = new Set([
  'nvidia',
  'amd',
  'ati',
  'intel',
  'apple',
  'geforce',
  'radeon',
]);

const TRAILING_GPU_SUFFIXES = new Set(['gpu', 'graphics', 'series']);

/** 통합 메모리 및 CPU 전용 환경의 가용 메모리 산출 비율. */
export interface MemoryAllocationRatios {
  unifiedNumerator: number;
  unifiedDenominator: number;
  cpuOnlyNumerator: number;
  cpuOnlyDenominator: number;
}

/** `nvidia-smi` CSV 출력에서 파싱한 단일 GPU 정보. */
export interface NvidiaSmiGpu {
  index: number;
  name: string;
  vramBytes: number | null;
  pciBusId: string | null;
}

/** Linux AMD `sysfs`에서 읽은 단일 GPU 정보. */
export interface LinuxAmdSysfsGpu {
  cardName: string;
  vramBytes: number;
  pciBusId: string | null;
}

/** 시스템 조회 계층(`systeminformation` 등)에서 전달되는 단일 GPU 입력. */
export interface SystemGpuInput {
  name: string;
  // gpus.json의 vendor enum(`nvidia`·`amd`·`intel`·`apple`). 판정할 수 없으면 원문(`system-info.ts` normalizeGpuVendor).
  vendor: string;
  vramBytes: number | null;
  // Windows에서는 WMI VideoMemoryType 2(Unknown)라 nvidia·amd·intel GPU에는 쓰지 않는다(buildHardwareProfile).
  vramDynamic?: boolean;
  pciBusId?: string | null;
}

/** 시스템 조회 계층에서 전달되는 전체 하드웨어 원시 입력. */
export interface SystemHardwareInput {
  gpus: readonly SystemGpuInput[];
  ramBytes: number;
  cpuCores: number;
  cpuModel: string;
}

/** 기준 데이터(`src/main/seed/gpus.json`) GPU 카탈로그 항목. */
export interface GpuCatalogEntry<TId extends string | number = string> {
  id: TId;
  name: string;
  vendor: string;
  // 같은 이름의 변형을 감지한 VRAM으로 고를 때만 쓴다. 생략하거나 null(통합 메모리)이면 비교에서 빠진다.
  vramBytes?: number | null;
  bandwidthBytesPerSec: number | null;
  memoryType?: HardwareMemoryType;
  aliases?: readonly string[];
}

/** 자동 감지 단계에서 생성되는 하드웨어 프로필. */
export interface NativeHardwareProfile<TId extends string | number = string> {
  gpus: GpuInfo<TId>[];
  memoryType: HardwareMemoryType;
  availableBytes: number;
  bandwidthBytesPerSec: number | null;
  ramBytes: number;
  cpuCores: number;
  cpuModel: string;
  os: HardwareOs;
  confidence: Exclude<HardwareConfidence, 'manual'>;
}

/** 비동기 프로세스 실행 결과. */
export interface ExecFileResult {
  stdout: string;
  stderr: string;
}

/** 셸 없이 인자 배열로 외부 명령을 실행하는 함수 포트. */
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number },
) => Promise<ExecFileResult>;

/** sysfs 등 텍스트 파일과 디렉터리를 비동기로 읽는 파일시스템 포트. */
export interface NativeFsPort {
  readdir: (dirPath: string) => Promise<string[]>;
  readFile: (filePath: string) => Promise<string>;
}

/** 네이티브 하드웨어 조회 의존성 주입 포트. */
export interface NativeHardwareDeps {
  platform: NodeJS.Platform;
  arch: string;
  execFile: ExecFileFn;
  fs: NativeFsPort;
}

/** OS 네이티브 보조 조회를 병렬 실행한 통합 결과. */
export interface NativeProbeResult {
  nvidiaGpus: NvidiaSmiGpu[];
  linuxAmdGpus: LinuxAmdSysfsGpu[];
  wiredLimitBytes: number | null;
  /** Apple Silicon Metal 기본 장치의 권장 작업 메모리 상한(`recommendedMaxWorkingSetSize`). 못 읽으면 null. */
  metalRecommendedBytes: number | null;
}

/** 기본 `execFile` 구현. 타임아웃이면 SIGKILL로 자식을 끝내 콜백이 바로 오게 한다. */
export function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { timeout: number },
): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    // 셸 문자열 조합으로 인한 명령 주입을 막기 위해 인자 배열 그대로 execFile에 넘기고,
    // Windows에서 콘솔 창이 깜빡이지 않도록 windowsHide를 켠다.
    // 기본 killSignal(SIGTERM)은 무시되거나 늦게 처리될 수 있어 SIGKILL로 바꾼다.
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

/** 명령이 `NATIVE_COMMAND_TIMEOUT_MS` 안에 끝나지 않았을 때 던진다. */
export class NativeCommandTimeoutError extends Error {
  constructor(file: string) {
    super(
      `${file} 실행이 ${NATIVE_COMMAND_TIMEOUT_MS}ms 안에 끝나지 않았습니다.`,
    );
    this.name = 'NativeCommandTimeoutError';
  }
}

// 프로세스가 SIGKILL에도 끝나지 않는 상태(드라이버 대기 등)여도 감지 전체가 따라 멈추지 않도록,
// 주입된 execFile의 결과와 상관없이 자체 타이머로 결과를 끊는다. 늦게 끝난 결과는 버린다.
async function runWithDeadline(
  exec: ExecFileFn,
  file: string,
  args: readonly string[],
): Promise<ExecFileResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new NativeCommandTimeoutError(file)),
      NATIVE_COMMAND_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([
      exec(file, args, { timeout: NATIVE_COMMAND_TIMEOUT_MS }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const defaultFs: NativeFsPort = {
  readdir: (dirPath: string) => readdir(dirPath),
  readFile: (filePath: string) => readFile(filePath, 'utf8'),
};

function resolveDeps(deps?: Partial<NativeHardwareDeps>): NativeHardwareDeps {
  return {
    platform: deps?.platform ?? process.platform,
    arch: deps?.arch ?? process.arch,
    execFile: deps?.execFile ?? defaultExecFile,
    fs: deps?.fs ?? defaultFs,
  };
}

function isEnoentError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return error.code === 'ENOENT';
}

function toSafePositiveBigInt(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label}는 1 이상의 안전 정수여야 합니다.`);
  }
  return BigInt(value);
}

function toSafePositiveBytes(bytes: bigint, label: string): number {
  if (bytes < 1n || bytes > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(
      `${label} 값이 안전한 정수 바이트 범위를 벗어났습니다.`,
    );
  }
  return Number(bytes);
}

function isPositiveSafeByteNumber(
  value: number | null | undefined,
): value is number {
  return (
    value !== null &&
    value !== undefined &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

/** Apple Silicon(macOS arm64) 환경인지 판별한다. */
export function isAppleSilicon(
  platform: NodeJS.Platform,
  arch: string,
): boolean {
  return platform === 'darwin' && arch === 'arm64';
}

/** Node 플랫폼 식별자를 FitLLM 지원 OS 값으로 변환한다. */
export function toHardwareOs(platform: NodeJS.Platform): HardwareOs {
  if (platform === 'win32' || platform === 'darwin' || platform === 'linux') {
    return platform;
  }
  throw new RangeError(`지원하지 않는 OS 플랫폼입니다: ${platform}`);
}

/** PCI Bus ID를 소문자 4자리 도메인 형식으로 엄격하게 정규화한다. */
export function normalizePciBusId(
  busId: string | null | undefined,
): string | null {
  if (busId === null || busId === undefined) {
    return null;
  }

  const trimmed = busId.trim().toLowerCase();
  if (trimmed.length === 0) {
    return null;
  }

  // nvidia-smi는 8자리 0000-패딩 도메인(00000000:01:00.0)을 출력해 sysfs 4자리 형식과 맞추기 위해 앞 4자리를 제거한다.
  const zeroPaddedEightDigitMatch =
    /^0000([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f])$/.exec(trimmed);
  if (zeroPaddedEightDigitMatch !== null) {
    return zeroPaddedEightDigitMatch[1];
  }

  // 비영 상위 도메인(예: 00010000:01:00.0)과 표준 4~8자리 도메인은 원형을 유지한다.
  if (/^[0-9a-f]{4,8}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f]$/.test(trimmed)) {
    return trimmed;
  }

  // 도메인이 생략된 BDF 표기(01:00.0)는 기본 도메인 0000을 보완한다.
  if (/^[0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f]$/.test(trimmed)) {
    return `0000:${trimmed}`;
  }

  return null;
}

/** `nvidia-smi` CSV 출력 문자열을 GPU 목록으로 파싱한다. */
export function parseNvidiaSmiCsv(stdout: string): NvidiaSmiGpu[] {
  const gpus: NvidiaSmiGpu[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmedLine = rawLine.trim();
    if (trimmedLine.length === 0) {
      continue;
    }

    const parts = trimmedLine.split(',');
    if (parts.length < 4) {
      continue;
    }

    const rawIndex = parts[0].trim();
    if (!/^\d+$/.test(rawIndex)) {
      continue;
    }
    const index = Number.parseInt(rawIndex, 10);
    if (!Number.isSafeInteger(index)) {
      continue;
    }

    // GPU 이름에 콤마가 포함돼도 마지막 2컬럼(memory.total, pci.bus_id)의 위치는 고정되므로 뒤에서부터 분리한다.
    const rawMemory = parts[parts.length - 2].trim();
    const rawBusId = parts[parts.length - 1].trim();
    const name = parts.slice(1, -2).join(',').trim();
    if (name.length === 0) {
      continue;
    }

    let vramBytes: number | null = null;
    if (/^\d+$/.test(rawMemory)) {
      const memoryBytes = BigInt(rawMemory) * BigInt(BYTES_PER_MIB);
      // 비정상 행이 안전 정수를 넘더라도 해당 GPU의 VRAM만 null로 두고 나머지 정상 GPU 파싱은 계속한다.
      if (memoryBytes > 0n && memoryBytes <= BigInt(Number.MAX_SAFE_INTEGER)) {
        vramBytes = Number(memoryBytes);
      }
    }

    gpus.push({
      index,
      name,
      vramBytes,
      pciBusId: normalizePciBusId(rawBusId),
    });
  }

  return gpus;
}

/** `nvidia-smi`를 실행해 NVIDIA GPU의 정확한 VRAM과 PCI Bus ID를 조회한다. */
export async function queryNvidiaSmi(
  deps?: Partial<NativeHardwareDeps>,
): Promise<NvidiaSmiGpu[]> {
  const resolved = resolveDeps(deps);
  if (resolved.platform === 'darwin') {
    return [];
  }

  const candidates =
    resolved.platform === 'win32'
      ? WINDOWS_NVIDIA_SMI_CANDIDATES
      : ['nvidia-smi'];

  for (const executable of candidates) {
    try {
      const result = await runWithDeadline(
        resolved.execFile,
        executable,
        NVIDIA_SMI_ARGS,
      );
      return parseNvidiaSmiCsv(result.stdout);
    } catch (error: unknown) {
      // Windows에서는 PATH에 없더라도 기본 설치 경로에 있을 수 있어 ENOENT에 한해 다음 후보를 시도한다.
      if (resolved.platform === 'win32' && isEnoentError(error)) {
        continue;
      }
      return [];
    }
  }

  return [];
}

function parsePciSlotNameFromUevent(ueventContent: string): string | null {
  for (const line of ueventContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('PCI_SLOT_NAME=')) {
      return normalizePciBusId(trimmed.slice('PCI_SLOT_NAME='.length));
    }
  }
  return null;
}

/** Linux `/sys/class/drm`에서 AMD GPU의 물리 VRAM과 PCI 슬롯을 조회한다. */
export async function queryLinuxAmdSysfs(
  deps?: Partial<NativeHardwareDeps>,
): Promise<LinuxAmdSysfsGpu[]> {
  const resolved = resolveDeps(deps);
  if (resolved.platform !== 'linux') {
    return [];
  }

  let entries: string[];
  try {
    entries = await resolved.fs.readdir(LINUX_DRM_SYSFS_ROOT);
  } catch {
    return [];
  }

  const gpus: LinuxAmdSysfsGpu[] = [];

  for (const entry of entries) {
    // card0-DP-1 같은 디스플레이 커넥터나 renderD 노드를 제외하고 실제 카드 엔트리만 본다.
    if (!/^card\d+$/.test(entry)) {
      continue;
    }

    // Windows에서 테스트를 실행해도 Linux sysfs 경로 구분자('/')가 깨지지 않도록 posix.join을 쓴다.
    const deviceDir = path.posix.join(LINUX_DRM_SYSFS_ROOT, entry, 'device');

    let vendorId: string;
    let vramRaw: string;
    try {
      vendorId = await resolved.fs.readFile(
        path.posix.join(deviceDir, 'vendor'),
      );
      if (vendorId.trim().toLowerCase() !== AMD_PCI_VENDOR_ID) {
        continue;
      }
      vramRaw = await resolved.fs.readFile(
        path.posix.join(deviceDir, 'mem_info_vram_total'),
      );
    } catch {
      continue;
    }

    const vramText = vramRaw.trim();
    if (!/^\d+$/.test(vramText)) {
      continue;
    }

    const vramBigInt = BigInt(vramText);
    if (vramBigInt < 1n || vramBigInt > BigInt(Number.MAX_SAFE_INTEGER)) {
      continue;
    }

    let pciBusId: string | null = null;
    try {
      const ueventContent = await resolved.fs.readFile(
        path.posix.join(deviceDir, 'uevent'),
      );
      pciBusId = parsePciSlotNameFromUevent(ueventContent);
    } catch {
      pciBusId = null;
    }

    gpus.push({
      cardName: entry,
      vramBytes: Number(vramBigInt),
      pciBusId,
    });
  }

  return gpus;
}

/** Apple Silicon의 `sysctl iogpu.wired_limit_mb` 커스텀 메모리 상한을 바이트로 조회한다. */
export async function queryAppleSiliconWiredLimitBytes(
  deps?: Partial<NativeHardwareDeps>,
): Promise<number | null> {
  const resolved = resolveDeps(deps);
  if (!isAppleSilicon(resolved.platform, resolved.arch)) {
    return null;
  }

  try {
    const result = await runWithDeadline(resolved.execFile, 'sysctl', [
      '-n',
      'iogpu.wired_limit_mb',
    ]);
    const trimmed = result.stdout.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }

    const limitMiB = BigInt(trimmed);
    if (limitMiB <= 0n) {
      return null;
    }

    return toSafePositiveBytes(
      limitMiB * BigInt(BYTES_PER_MIB),
      'iogpu.wired_limit_mb',
    );
  } catch {
    return null;
  }
}

// JXA로 Metal 기본 장치의 권장 상한을 바이트 정수 문자열로 낸다. 네이티브 모듈 없이 macOS 내장 명령만 쓴다.
// 장치가 없으면(nil) "undefined"가 나와 숫자가 아니므로 null이 된다.
export const METAL_RECOMMENDED_WORKING_SET_SCRIPT =
  "ObjC.import('Metal'); String($.MTLCreateSystemDefaultDevice().recommendedMaxWorkingSetSize)";

/**
 * Apple Silicon의 Metal 권장 작업 메모리 상한(`recommendedMaxWorkingSetSize`)을 바이트로 조회한다.
 * Ollama가 Apple Silicon에서 GPU 총량으로 쓰는 값이고, 사용자가 올린 `iogpu.wired_limit_mb`도 따라간다.
 * RAM 대비 비율이 기기·macOS 버전마다 달라(약 2/3~9/10) 고정 비율보다 정확하다.
 */
export async function queryAppleSiliconMetalRecommendedBytes(
  deps?: Partial<NativeHardwareDeps>,
): Promise<number | null> {
  const resolved = resolveDeps(deps);
  if (!isAppleSilicon(resolved.platform, resolved.arch)) {
    return null;
  }

  try {
    const result = await runWithDeadline(
      resolved.execFile,
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', METAL_RECOMMENDED_WORKING_SET_SCRIPT],
    );
    const trimmed = result.stdout.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const bytes = BigInt(trimmed);
    if (bytes <= 0n) {
      return null;
    }
    return toSafePositiveBytes(bytes, 'recommendedMaxWorkingSetSize');
  } catch {
    return null;
  }
}

/** OS 네이티브 보조 하드웨어 조회 4종을 병렬 실행한다. */
export async function probeNativeHardware(
  deps?: Partial<NativeHardwareDeps>,
): Promise<NativeProbeResult> {
  const [nvidiaGpus, linuxAmdGpus, wiredLimitBytes, metalRecommendedBytes] =
    await Promise.all([
      queryNvidiaSmi(deps),
      queryLinuxAmdSysfs(deps),
      queryAppleSiliconWiredLimitBytes(deps),
      queryAppleSiliconMetalRecommendedBytes(deps),
    ]);

  return {
    nvidiaGpus,
    linuxAmdGpus,
    wiredLimitBytes,
    metalRecommendedBytes,
  };
}

function stripAffixTokens(rawTokens: readonly string[]): string {
  const tokens = [...rawTokens];

  // 모든 토큰이 지워져 다른 제조사의 통합 그래픽끼리 빈 문자열로 충돌하지 않게 최소 1개 토큰을 남긴다.
  while (tokens.length > 1) {
    const lastToken = tokens.at(-1);
    if (lastToken === undefined || !TRAILING_GPU_SUFFIXES.has(lastToken)) {
      break;
    }
    tokens.pop();
  }

  while (tokens.length > 1) {
    const firstToken = tokens.at(0);
    if (firstToken === undefined || !LEADING_GPU_PREFIXES.has(firstToken)) {
      break;
    }
    tokens.shift();
  }

  return tokens.join(' ');
}

/** GPU 모델명을 비교용으로 정규화하되 제품 등급·코어 수 구분 키워드는 보존한다. */
export function normalizeGpuName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replaceAll(/(?:\(r\)|\(tm\)|\(c\)|®|™|©)/g, ' ')
    .replaceAll(/[^a-z0-9\s]/g, ' ')
    .trim();

  if (cleaned.length === 0) {
    return '';
  }

  return stripAffixTokens(cleaned.split(/\s+/));
}

function splitNormalizedGpuNameAndGb(normalizedName: string): {
  base: string;
  gb: string | null;
} {
  const match = /\s+(\d+)\s*gb$/.exec(normalizedName);
  if (match === null) {
    return { base: normalizedName, gb: null };
  }

  const rawBase = normalizedName.slice(0, match.index).trim();
  if (rawBase.length === 0) {
    return { base: normalizedName, gb: null };
  }

  // GB 접미사 뒤에 가려져 있던 후미 일반어(예: "RTX 4060 Laptop GPU 8GB"의 "gpu")까지 한 번 더 정리한다.
  return {
    base: stripAffixTokens(rawBase.split(/\s+/)),
    gb: match[1],
  };
}

/**
 * 이름만으로 하나로 정해지지 않는 후보(예: RTX 4060 Ti 8GB·16GB)에서 감지한 VRAM에 맞는 변형을 고른다.
 * VRAM을 모르거나 허용 오차(`GPU_VRAM_MATCH_TOLERANCE_RATIO`) 안에 드는 후보가 없거나,
 * 가장 가까운 후보가 둘 이상이면 잘못 붙이는 것보다 낫도록 null이다.
 */
function pickCandidateByVram<TId extends string | number>(
  candidates: readonly GpuCatalogEntry<TId>[],
  vramBytes: number | null | undefined,
): GpuCatalogEntry<TId> | null {
  if (!isPositiveSafeByteNumber(vramBytes)) {
    return null;
  }

  let best: GpuCatalogEntry<TId> | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  let tied = false;
  for (const candidate of candidates) {
    const candidateVram = candidate.vramBytes;
    if (!isPositiveSafeByteNumber(candidateVram)) {
      continue;
    }
    const diff = Math.abs(candidateVram - vramBytes);
    if (diff > candidateVram * GPU_VRAM_MATCH_TOLERANCE_RATIO) {
      continue;
    }
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
      tied = false;
    } else if (diff === bestDiff) {
      tied = true;
    }
  }

  return tied ? null : best;
}

/**
 * 정규화된 GPU 이름 기준으로 카탈로그에서 대역폭·ID 기준 항목을 찾는다.
 * 같은 이름의 변형이 여럿이면 `vramBytes`(감지한 VRAM)로 고르고, 모르면 null이다.
 */
export function matchGpuCatalogEntry<TId extends string | number = string>(
  gpuName: string,
  catalog: readonly GpuCatalogEntry<TId>[],
  vramBytes?: number | null,
): GpuCatalogEntry<TId> | null {
  const normalizedTarget = normalizeGpuName(gpuName);
  if (normalizedTarget.length === 0) {
    return null;
  }

  const normalizedEntries = catalog.map((entry) => {
    const normalizedName = normalizeGpuName(entry.name);
    const normalizedAliases = new Set<string>();
    for (const alias of entry.aliases ?? []) {
      const normalizedAlias = normalizeGpuName(alias);
      if (normalizedAlias.length > 0) {
        normalizedAliases.add(normalizedAlias);
      }
    }
    return {
      entry,
      normalizedName,
      normalizedAliases,
    };
  });

  // 1순위: 대표 이름(name) 정확 일치
  for (const item of normalizedEntries) {
    if (item.normalizedName === normalizedTarget) {
      return item.entry;
    }
  }

  // 2순위: 별칭(aliases) 정확 일치 (복수 항목이 같은 별칭을 공유하면 모호하므로 VRAM으로 고르고, 못 고르면 제외)
  const aliasMatches: GpuCatalogEntry<TId>[] = [];
  for (const item of normalizedEntries) {
    if (item.normalizedAliases.has(normalizedTarget)) {
      aliasMatches.push(item.entry);
    }
  }
  if (aliasMatches.length > 0) {
    return aliasMatches.length === 1
      ? aliasMatches[0]
      : pickCandidateByVram(aliasMatches, vramBytes);
  }

  // 3순위: 정확 매칭 실패 시 후미 GB 표기를 분리해 재시도하되, 용량 충돌과 모호한 복수 후보는 배제한다.
  const targetParts = splitNormalizedGpuNameAndGb(normalizedTarget);
  if (targetParts.base.length === 0) {
    return null;
  }

  const candidates: GpuCatalogEntry<TId>[] = [];
  for (const item of normalizedEntries) {
    const candidateNames = new Set<string>();
    if (item.normalizedName.length > 0) {
      candidateNames.add(item.normalizedName);
    }
    for (const normalizedAlias of item.normalizedAliases) {
      candidateNames.add(normalizedAlias);
    }

    for (const candidateName of candidateNames) {
      const entryParts = splitNormalizedGpuNameAndGb(candidateName);
      if (
        entryParts.base.length === 0 ||
        entryParts.base !== targetParts.base
      ) {
        continue;
      }
      if (
        targetParts.gb !== null &&
        entryParts.gb !== null &&
        targetParts.gb !== entryParts.gb
      ) {
        continue;
      }
      candidates.push(item.entry);
      break;
    }
  }

  return candidates.length === 1
    ? candidates[0]
    : pickCandidateByVram(candidates, vramBytes);
}

function isAmdGpuHint(gpu: Pick<SystemGpuInput, 'name' | 'vendor'>): boolean {
  const vendor = gpu.vendor.toLowerCase();
  const name = gpu.name.toLowerCase();
  return (
    vendor.includes('amd') ||
    vendor.includes('radeon') ||
    name.includes('amd') ||
    name.includes('radeon')
  );
}

// Intel은 외장 Arc 계열만 골라내고 나머지는 모두 내장으로 본다.
// Panther Lake 내장 Arc B370·B390을 외장 Battlemage(B570·B580, Pro B50·B60)와 구분하려고 B 시리즈는 외장 모델 번호를 직접 나열한다.
const INTEL_DISCRETE_GPU_PATTERNS: readonly RegExp[] = [
  /\barc (?:pro )?a\d{2,3}m?\b/,
  /\barc (?:pro )?b(?:570|580|50|60)\b/,
  /\bxe (?:max|dedicated)\b/,
  /\bdg[12]\b/,
  /\bdata center gpu\b/,
];

// AMD는 내장 APU로 알려진 이름만 모은다. 여기에 없으면 외장으로 둔다(RX·Pro·Instinct 등).
const AMD_INTEGRATED_GPU_PATTERNS: readonly RegExp[] = [
  // Windows "AMD Radeon(TM) Graphics", lspci "[Radeon Graphics]"
  /\bradeon graphics\b/,
  // Radeon 680M·780M·890M, Strix Halo의 8060S처럼 RX·Pro 없이 모델 번호만 있는 이름
  /\bradeon \d{3,4}[ms]\b/,
  // Radeon Vega 8 Graphics, lspci "[Radeon Vega Series / Radeon Vega Mobile Series]". RX Vega 56·64는 "Graphics"가 붙지 않는다.
  /\bvega \d+ graphics\b/,
  /\bvega (?:mobile )?series\b/,
  // 구형 APU: Radeon R7 Graphics, Radeon HD 7660D
  /\bradeon r[2-9] graphics\b/,
  /\bradeon hd \d{4}d\b/,
  /\bryzen\b/,
  // lspci는 모델명 대신 코드명을 주기도 한다.
  /\b(?:renoir|cezanne|lucienne|barcelo|rembrandt|mendocino|phoenix\d?|hawk point|raphael|granite ridge|strix (?:point|halo)|krackan(?: point)?|picasso|raven(?: ridge)?|van ?gogh|kaveri|carrizo|stoney|kabini|wrestler|trinity|richland|llano|beema|mullins|godavari)\b/,
];

function toGpuClassificationText(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/(?:\(r\)|\(tm\)|\(c\)|®|™|©)/g, ' ')
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * 이름과 제조사만으로 내장 GPU(iGPU)·APU인지 판정한다.
 * Linux `systeminformation`은 `vramDynamic`을 항상 false로 주고 VRAM 칸에 PCI BAR 크기나 BIOS UMA 할당량을 넣어서,
 * 이 값만으로는 내장 GPU를 외장으로 오분류한다. Intel·AMD만 판정하고 그 밖의 제조사는 외장으로 둔다.
 */
export function isIntegratedGpu(
  gpu: Pick<SystemGpuInput, 'name' | 'vendor'>,
): boolean {
  const name = toGpuClassificationText(gpu.name);
  const vendor = toGpuClassificationText(gpu.vendor);

  if (/\bintel\b/.test(vendor) || /\bintel\b/.test(name)) {
    return !INTEL_DISCRETE_GPU_PATTERNS.some((pattern) => pattern.test(name));
  }

  if (isAmdGpuHint(gpu)) {
    return AMD_INTEGRATED_GPU_PATTERNS.some((pattern) => pattern.test(name));
  }

  return false;
}

/** 시스템 조회 GPU 목록에 `nvidia-smi`와 Linux AMD `sysfs` 감지 결과를 중복 없이 병합한다. */
export function mergeGpuDetections(
  systemGpus: readonly SystemGpuInput[],
  nvidiaGpus: readonly NvidiaSmiGpu[],
  linuxAmdGpus: readonly LinuxAmdSysfsGpu[],
): SystemGpuInput[] {
  const merged: SystemGpuInput[] = systemGpus.map((gpu) => ({ ...gpu }));
  const matchedSystemIndices = new Set<number>();
  const matchedNvidiaIndices = new Set<number>();

  // 1단계: 가장 정확한 PCI Bus ID 기준으로 NVIDIA GPU 매칭
  for (let nvIdx = 0; nvIdx < nvidiaGpus.length; nvIdx += 1) {
    const nvidia = nvidiaGpus[nvIdx];
    const nvBusId = normalizePciBusId(nvidia.pciBusId);
    if (nvBusId === null) {
      continue;
    }

    const sysIdx = merged.findIndex(
      (gpu, idx) =>
        !matchedSystemIndices.has(idx) &&
        normalizePciBusId(gpu.pciBusId) === nvBusId,
    );
    if (sysIdx === -1) {
      continue;
    }

    matchedSystemIndices.add(sysIdx);
    matchedNvidiaIndices.add(nvIdx);
    if (isPositiveSafeByteNumber(nvidia.vramBytes)) {
      merged[sysIdx].vramBytes = nvidia.vramBytes;
    }
  }

  // 2단계: PCI Bus ID가 불완전한 외장 GPU에 한해 정규화 GPU 이름 순서대로 1:1 매칭
  for (let nvIdx = 0; nvIdx < nvidiaGpus.length; nvIdx += 1) {
    if (matchedNvidiaIndices.has(nvIdx)) {
      continue;
    }

    const nvidia = nvidiaGpus[nvIdx];
    const nvNormName = normalizeGpuName(nvidia.name);
    if (nvNormName.length === 0) {
      continue;
    }
    const nvBusId = normalizePciBusId(nvidia.pciBusId);

    const sysIdx = merged.findIndex((gpu, idx) => {
      if (matchedSystemIndices.has(idx) || gpu.vramDynamic === true) {
        return false;
      }
      const sysBusId = normalizePciBusId(gpu.pciBusId);
      // 양쪽 모두 유효한 PCI Bus ID를 가졌다면 1단계 미매칭 시 서로 다른 슬롯이므로 이름만으로 오병합하지 않는다.
      if (sysBusId !== null && nvBusId !== null) {
        return false;
      }
      return normalizeGpuName(gpu.name) === nvNormName;
    });
    if (sysIdx === -1) {
      continue;
    }

    matchedSystemIndices.add(sysIdx);
    matchedNvidiaIndices.add(nvIdx);
    if (isPositiveSafeByteNumber(nvidia.vramBytes)) {
      merged[sysIdx].vramBytes = nvidia.vramBytes;
    }
    if (
      normalizePciBusId(merged[sysIdx].pciBusId) === null &&
      nvBusId !== null
    ) {
      merged[sysIdx].pciBusId = nvBusId;
    }
  }

  // 3단계: 시스템 조회에서 누락된 nvidia-smi 외장 GPU 추가
  for (let nvIdx = 0; nvIdx < nvidiaGpus.length; nvIdx += 1) {
    if (matchedNvidiaIndices.has(nvIdx)) {
      continue;
    }

    const nvidia = nvidiaGpus[nvIdx];
    const addedIdx = merged.length;
    merged.push({
      name: nvidia.name,
      // gpus.json의 vendor enum과 같은 값이어야 카탈로그·화면에서 같은 제조사로 묶인다.
      vendor: NVIDIA_VENDOR,
      vramBytes: nvidia.vramBytes,
      vramDynamic: false,
      pciBusId: normalizePciBusId(nvidia.pciBusId),
    });
    matchedSystemIndices.add(addedIdx);
  }

  // 4단계: Linux AMD sysfs 결과를 PCI Bus ID 기준으로 매칭하고, 누락 시 유일한 1:1 AMD 외장 GPU에 폴백 보강
  const unmatchedAmdGpus: LinuxAmdSysfsGpu[] = [];

  for (const amd of linuxAmdGpus) {
    const amdBusId = normalizePciBusId(amd.pciBusId);
    if (amdBusId === null) {
      unmatchedAmdGpus.push(amd);
      continue;
    }

    const sysIdx = merged.findIndex(
      (gpu, idx) =>
        !matchedSystemIndices.has(idx) &&
        normalizePciBusId(gpu.pciBusId) === amdBusId,
    );
    if (sysIdx === -1) {
      unmatchedAmdGpus.push(amd);
      continue;
    }

    matchedSystemIndices.add(sysIdx);
    if (isPositiveSafeByteNumber(amd.vramBytes)) {
      merged[sysIdx].vramBytes = amd.vramBytes;
    }
  }

  if (unmatchedAmdGpus.length === 1) {
    const unmatchedAmd = unmatchedAmdGpus[0];
    const amdBusId = normalizePciBusId(unmatchedAmd.pciBusId);
    const amdCandidateIndices: number[] = [];

    for (let idx = 0; idx < merged.length; idx += 1) {
      if (matchedSystemIndices.has(idx)) {
        continue;
      }
      const gpu = merged[idx];
      // Linux에서는 vramDynamic이 항상 false라 내장 APU도 이름으로 걸러야 sysfs의 외장 VRAM이 APU로 가지 않는다.
      if (
        gpu.vramDynamic === true ||
        !isAmdGpuHint(gpu) ||
        isIntegratedGpu(gpu)
      ) {
        continue;
      }
      const sysBusId = normalizePciBusId(gpu.pciBusId);
      if (amdBusId !== null && sysBusId !== null && amdBusId !== sysBusId) {
        continue;
      }
      amdCandidateIndices.push(idx);
    }

    if (amdCandidateIndices.length === 1) {
      const targetIdx = amdCandidateIndices[0];
      matchedSystemIndices.add(targetIdx);
      if (isPositiveSafeByteNumber(unmatchedAmd.vramBytes)) {
        merged[targetIdx].vramBytes = unmatchedAmd.vramBytes;
      }
      if (
        normalizePciBusId(merged[targetIdx].pciBusId) === null &&
        amdBusId !== null
      ) {
        merged[targetIdx].pciBusId = amdBusId;
      }
    }
  }

  return merged;
}

function calculateRatioMemoryBytes(
  ramBytesBigInt: bigint,
  numeratorValue: number,
  denominatorValue: number,
  numeratorLabel: string,
  denominatorLabel: string,
): number {
  const numerator = toSafePositiveBigInt(numeratorValue, numeratorLabel);
  const denominator = toSafePositiveBigInt(denominatorValue, denominatorLabel);
  if (numerator > denominator) {
    throw new RangeError(
      `${numeratorLabel}는 ${denominatorLabel}보다 클 수 없습니다.`,
    );
  }
  // 부동소수점 오차를 피하기 위해 BigInt 정수 나눗셈으로 바이트 단위 내림을 수행한다.
  return toSafePositiveBytes(
    (ramBytesBigInt * numerator) / denominator,
    'availableBytes',
  );
}

/** 메모리 유형과 시스템 사양에 따라 LLM이 사용할 수 있는 정수 바이트 메모리를 계산한다. */
export function calculateAvailableMemoryBytes(
  memoryType: HardwareMemoryType,
  params: {
    ramBytes: number;
    maxDedicatedVramBytes?: number | null;
    metalRecommendedBytes?: number | null;
    wiredLimitBytes?: number | null;
    useWiredLimit?: boolean;
    ratios?: MemoryAllocationRatios;
  },
): number {
  const ram = toSafePositiveBigInt(params.ramBytes, 'ramBytes');
  const ratios = params.ratios ?? DEFAULT_MEMORY_ALLOCATION_RATIOS;

  if (memoryType === 'dedicated') {
    const vram = params.maxDedicatedVramBytes;
    if (vram === null || vram === undefined) {
      throw new RangeError(
        'dedicated 메모리 계산에는 maxDedicatedVramBytes가 필요합니다.',
      );
    }
    const vramBigInt = toSafePositiveBigInt(vram, 'maxDedicatedVramBytes');
    return toSafePositiveBytes(vramBigInt, 'availableBytes');
  }

  if (memoryType === 'unified') {
    // Metal 권장 상한 → wired limit → RAM 비율 순서다(명세 F3-1). Metal 값은 wired limit을 이미 반영한다.
    if (isPositiveSafeByteNumber(params.metalRecommendedBytes)) {
      return Math.min(params.metalRecommendedBytes, Number(ram));
    }
    if (
      params.useWiredLimit === true &&
      params.wiredLimitBytes !== null &&
      params.wiredLimitBytes !== undefined &&
      params.wiredLimitBytes !== 0
    ) {
      const wiredLimit = toSafePositiveBigInt(
        params.wiredLimitBytes,
        'wiredLimitBytes',
      );
      const bounded = wiredLimit < ram ? wiredLimit : ram;
      return toSafePositiveBytes(bounded, 'availableBytes');
    }

    return calculateRatioMemoryBytes(
      ram,
      ratios.unifiedNumerator,
      ratios.unifiedDenominator,
      'unifiedNumerator',
      'unifiedDenominator',
    );
  }

  return calculateRatioMemoryBytes(
    ram,
    ratios.cpuOnlyNumerator,
    ratios.cpuOnlyDenominator,
    'cpuOnlyNumerator',
    'cpuOnlyDenominator',
  );
}

function isBetterDedicatedGpu<TId extends string | number>(
  candidate: { validVramBytes: number; gpuInfo: GpuInfo<TId> },
  current: { validVramBytes: number; gpuInfo: GpuInfo<TId> },
): boolean {
  if (candidate.validVramBytes !== current.validVramBytes) {
    return candidate.validVramBytes > current.validVramBytes;
  }
  const candidateBandwidth = candidate.gpuInfo.bandwidthBytesPerSec;
  const currentBandwidth = current.gpuInfo.bandwidthBytesPerSec;
  if (candidateBandwidth === null) {
    return false;
  }
  if (currentBandwidth === null) {
    return true;
  }
  return candidateBandwidth > currentBandwidth;
}

// Windows systeminformation은 WMI VideoMemoryType이 2면 vramDynamic을 true로 주는데, 2는 Unknown이라
// 외장·내장 GPU 모두 2가 나온다. NVIDIA만 systeminformation의 nvidia-smi 병합이 false로 바꿔서 AMD·Intel 외장 GPU가 내장으로 빠진다.
// 이 세 제조사는 이름 규칙(isIntegratedGpu)과 기준 데이터로 내장을 가르므로 이 값을 버린다.
// 원격 디스플레이·가상 머신·서버 관리용·Adreno 같은 그 밖의 어댑터는 이름 규칙이 없어서,
// 이 값을 그대로 두어 지금처럼 외장 후보에서 빠지게 한다(작은 VRAM의 외장 GPU로 잡히지 않게).
// macOS(Intel Mac)는 systeminformation이 내장(Built-In) 여부로 채우고, Linux는 Raspberry Pi GPU 말고는 false라 손대지 않는다.
const WINDOWS_NAME_CLASSIFIED_VENDORS: ReadonlySet<string> = new Set([
  'nvidia',
  'amd',
  'intel',
]);

function dropWindowsUnknownVramDynamic(
  gpus: readonly SystemGpuInput[],
): SystemGpuInput[] {
  return gpus.map((gpu) =>
    WINDOWS_NAME_CLASSIFIED_VENDORS.has(gpu.vendor.trim().toLowerCase())
      ? { ...gpu, vramDynamic: false }
      : gpu,
  );
}

/** 시스템 조회 정보, 네이티브 보조 조회 결과, GPU 카탈로그를 종합해 하드웨어 프로필을 생성한다. */
export function buildHardwareProfile<
  TId extends string | number = string,
>(input: {
  system: SystemHardwareInput;
  nativeProbe: NativeProbeResult;
  catalog: readonly GpuCatalogEntry<TId>[];
  platform?: NodeJS.Platform;
  arch?: string;
  ratios?: MemoryAllocationRatios;
  useWiredLimit?: boolean;
}): NativeHardwareProfile<TId> {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const os = toHardwareOs(platform);
  const ramBytes = toSafePositiveBytes(
    toSafePositiveBigInt(input.system.ramBytes, 'ramBytes'),
    'ramBytes',
  );

  if (isAppleSilicon(platform, arch)) {
    const gpus: GpuInfo<TId>[] = input.system.gpus.map((gpu) => {
      const matched = matchGpuCatalogEntry(gpu.name, input.catalog);
      return {
        id: matched !== null ? matched.id : null,
        name: gpu.name,
        vendor: gpu.vendor,
        vramBytes: null,
        bandwidthBytesPerSec:
          matched !== null ? matched.bandwidthBytesPerSec : null,
        memoryType: 'unified',
      };
    });

    const primaryBandwidth =
      gpus.find((gpu) => gpu.bandwidthBytesPerSec !== null)
        ?.bandwidthBytesPerSec ?? null;

    const availableBytes = calculateAvailableMemoryBytes('unified', {
      ramBytes,
      metalRecommendedBytes: input.nativeProbe.metalRecommendedBytes,
      wiredLimitBytes: input.nativeProbe.wiredLimitBytes,
      useWiredLimit: input.useWiredLimit,
      ratios: input.ratios,
    });

    return {
      gpus,
      memoryType: 'unified',
      availableBytes,
      bandwidthBytesPerSec: primaryBandwidth,
      ramBytes,
      cpuCores: input.system.cpuCores,
      cpuModel: input.system.cpuModel,
      os,
      confidence: 'detected',
    };
  }

  const systemGpus =
    platform === 'win32'
      ? dropWindowsUnknownVramDynamic(input.system.gpus)
      : input.system.gpus;
  const mergedGpus = mergeGpuDetections(
    systemGpus,
    input.nativeProbe.nvidiaGpus,
    input.nativeProbe.linuxAmdGpus,
  );

  const classified = mergedGpus.map((gpu) => {
    const matched = matchGpuCatalogEntry(
      gpu.name,
      input.catalog,
      gpu.vramBytes,
    );
    // 내장 GPU·APU는 전용 VRAM이 없어 통합 메모리로 취급하고 외장 후보에서 뺀다.
    // 기준 데이터가 외장(dedicated)으로 확정한 GPU는 이름 규칙으로 뒤집지 않는다.
    const isUnified =
      gpu.vramDynamic === true ||
      matched?.memoryType === 'unified' ||
      (matched?.memoryType !== 'dedicated' && isIntegratedGpu(gpu));
    const validVramBytes = isUnified
      ? null
      : isPositiveSafeByteNumber(gpu.vramBytes)
        ? gpu.vramBytes
        : null;

    const gpuInfo: GpuInfo<TId> = {
      id: matched !== null ? matched.id : null,
      name: gpu.name,
      vendor: gpu.vendor,
      vramBytes: validVramBytes,
      bandwidthBytesPerSec:
        matched !== null ? matched.bandwidthBytesPerSec : null,
      memoryType: isUnified ? 'unified' : (matched?.memoryType ?? 'dedicated'),
    };

    return {
      isUnified,
      validVramBytes,
      gpuInfo,
    };
  });

  const gpus = classified.map((item) => item.gpuInfo);
  const discreteGpus = classified.filter((item) => !item.isUnified);
  const dedicatedWithVram = discreteGpus.filter(
    (
      item,
    ): item is {
      isUnified: boolean;
      validVramBytes: number;
      gpuInfo: GpuInfo<TId>;
    } => item.validVramBytes !== null,
  );

  if (dedicatedWithVram.length > 0) {
    let bestGpu = dedicatedWithVram[0];
    for (let idx = 1; idx < dedicatedWithVram.length; idx += 1) {
      if (isBetterDedicatedGpu(dedicatedWithVram[idx], bestGpu)) {
        bestGpu = dedicatedWithVram[idx];
      }
    }

    const availableBytes = calculateAvailableMemoryBytes('dedicated', {
      ramBytes,
      maxDedicatedVramBytes: bestGpu.validVramBytes,
      ratios: input.ratios,
    });

    return {
      gpus,
      memoryType: 'dedicated',
      availableBytes,
      bandwidthBytesPerSec: bestGpu.gpuInfo.bandwidthBytesPerSec,
      ramBytes,
      cpuCores: input.system.cpuCores,
      cpuModel: input.system.cpuModel,
      os,
      confidence: 'detected',
    };
  }

  // 외장 GPU가 있지만 VRAM을 알 수 없을 때만 partial로 내려 수동 보정을 유도한다.
  const confidence: 'detected' | 'partial' =
    discreteGpus.length > 0 ? 'partial' : 'detected';

  const availableBytes = calculateAvailableMemoryBytes('cpu_only', {
    ramBytes,
    ratios: input.ratios,
  });

  return {
    gpus,
    memoryType: 'cpu_only',
    availableBytes,
    bandwidthBytesPerSec: null,
    ramBytes,
    cpuCores: input.system.cpuCores,
    cpuModel: input.system.cpuModel,
    os,
    confidence,
  };
}
