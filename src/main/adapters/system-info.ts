// systeminformation 조회를 hardware-native의 입력(SystemHardwareInput)으로 바꾸는 어댑터 (기능명세 F3-1).
// GPU 분류·VRAM 병합·availableBytes 계산은 hardware-native가 하고, 여기서는 값의 단위와 모양만 맞춘다.
import { cpus, totalmem } from 'node:os';
import { cpu, graphics, mem } from 'systeminformation';
import type { SeedGpu } from '../seed/gpus';
import {
  BYTES_PER_MIB,
  normalizePciBusId,
  type SystemGpuInput,
  type SystemHardwareInput,
} from './hardware-native';

/** 이름을 알 수 없는 GPU에 붙이는 표시용 이름. */
export const UNKNOWN_GPU_NAME = 'Unknown GPU';

/** CPU 모델명을 알 수 없을 때 쓰는 표시용 이름. `hardware_profile.cpu_model`이 NOT NULL이라 빈 값 대신 둔다. */
export const UNKNOWN_CPU_MODEL = 'Unknown CPU';

/** `graphics()` 컨트롤러 중 이 어댑터가 읽는 필드. `vram`은 MiB 단위다. */
export interface SystemInfoGraphicsController {
  vendor?: string | null;
  model?: string | null;
  // nvidia-smi 병합이 성공했을 때만 채워지는 제품 공식 이름.
  name?: string | null;
  vram?: number | null;
  vramDynamic?: boolean | null;
  busAddress?: string | null;
}

/** `cpu()` 결과 중 이 어댑터가 읽는 필드. */
export interface SystemInfoCpu {
  manufacturer?: string | null;
  brand?: string | null;
  cores?: number | null;
  physicalCores?: number | null;
}

/** systeminformation 조회 함수 포트. 테스트에서 가짜로 바꿔 끼운다. */
export interface SystemInfoDeps {
  // BSD·SunOS에서는 systeminformation이 null을 돌려준다.
  graphics: () => Promise<{
    controllers?: readonly SystemInfoGraphicsController[] | null;
  } | null>;
  mem: () => Promise<{ total?: number | null }>;
  cpu: () => Promise<SystemInfoCpu>;
}

/** 필수 값(RAM·CPU 코어 수)을 얻지 못했을 때 던진다. F3-1b가 `HARDWARE_DETECT_FAILED`로 바꾼다. */
export class SystemInfoError extends Error {
  readonly source: 'mem' | 'cpu';

  constructor(source: 'mem' | 'cpu', message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SystemInfoError';
    this.source = source;
  }
}

// 기본 구현은 래퍼 함수로 감싸 systeminformation의 콜백 인자가 새어 들어가지 않게 한다.
const defaultDeps: SystemInfoDeps = {
  graphics: () => graphics(),
  mem: () => mem(),
  cpu: () => cpu(),
};

type GpuVendor = SeedGpu['vendor'];

// 앞에서부터 먼저 맞는 규칙을 쓴다.
// 단어 경계(\b)를 써서 "Nationwide"의 "ati"나 "Intelligent"의 "intel" 같은 부분 일치를 막는다.
const VENDOR_RULES: readonly {
  vendor: GpuVendor;
  // 제조사 필드(예: "NVIDIA Corporation", "Advanced Micro Devices, Inc. [AMD/ATI]", "ATI Technologies Inc.")
  fromVendor: RegExp;
  // 제조사 필드로 못 정했을 때만 GPU 이름에서 찾는 보조 규칙. GeForce·Radeon·Arc 같은 제품군 이름은 제조사가 하나로 정해진다.
  fromModel: RegExp;
}[] = [
  {
    vendor: 'nvidia',
    fromVendor: /\bnvidia\b/i,
    fromModel: /\b(?:nvidia|geforce|quadro|rtx|gtx)\b/i,
  },
  {
    vendor: 'amd',
    fromVendor: /\b(?:amd|ati|advanced micro devices)\b/i,
    fromModel: /\b(?:amd|radeon|firepro|instinct)\b/i,
  },
  {
    vendor: 'intel',
    fromVendor: /\bintel\b/i,
    fromModel: /\b(?:intel|arc|iris|uhd graphics|hd graphics)\b/i,
  },
  {
    vendor: 'apple',
    fromVendor: /\bapple\b/i,
    fromModel: /\bapple\b/i,
  },
];

/**
 * systeminformation의 제조사 문자열을 gpus.json의 vendor enum(`nvidia`·`amd`·`intel`·`apple`)으로 바꾼다.
 * 제조사 필드가 비었거나 넷 중 어디에도 안 맞으면 GPU 이름으로 한 번 더 찾는다.
 * 그래도 모르면(ASPEED, VMware, Microsoft Basic Display, Qualcomm 등) GPU를 버리지 않도록 원문을 trim해서 돌려준다.
 */
export function normalizeGpuVendor(
  vendor: string | null | undefined,
  model?: string | null,
): string {
  const rawVendor = (vendor ?? '').trim();
  for (const rule of VENDOR_RULES) {
    if (rule.fromVendor.test(rawVendor)) {
      return rule.vendor;
    }
  }

  const rawModel = (model ?? '').trim();
  for (const rule of VENDOR_RULES) {
    if (rule.fromModel.test(rawModel)) {
      return rule.vendor;
    }
  }

  return rawVendor;
}

/**
 * systeminformation의 MiB 단위 VRAM을 정수 바이트로 바꾼다. 없거나 0 이하이거나 NaN이면 null.
 * Windows는 `AdapterRAM / 1024 / 1024`로 계산해 소수가 나올 수 있어 반올림한다.
 */
export function vramMibToBytes(
  vramMib: number | null | undefined,
): number | null {
  if (
    typeof vramMib !== 'number' ||
    !Number.isFinite(vramMib) ||
    vramMib <= 0
  ) {
    return null;
  }
  const bytes = Math.round(vramMib * BYTES_PER_MIB);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

function cleanText(value: string | null | undefined): string {
  return (value ?? '').replaceAll(/\s+/g, ' ').trim();
}

// systeminformation은 값을 못 찾으면 'unknown' 문자열을 기본값으로 둔다.
function cleanCpuText(value: string | null | undefined): string {
  const text = cleanText(value);
  return text.toLowerCase() === 'unknown' ? '' : text;
}

/**
 * `manufacturer`와 `brand`를 CPU 모델명 하나로 합친다.
 * systeminformation은 brand 맨 앞 단어(제조사)를 떼어 manufacturer로 옮기므로 보통은 "Intel" + "Core™ i7-12700K"로 온다.
 * brand에 제조사명이 이미 들어 있으면 중복해서 붙이지 않는다.
 */
export function formatCpuModel(
  manufacturer: string | null | undefined,
  brand: string | null | undefined,
): string {
  const maker = cleanCpuText(manufacturer);
  const model = cleanCpuText(brand);
  if (model.length === 0) {
    return maker.length > 0 ? maker : UNKNOWN_CPU_MODEL;
  }
  if (maker.length === 0 || model.toLowerCase().includes(maker.toLowerCase())) {
    return model;
  }
  return `${maker} ${model}`;
}

// 코어 수는 양의 정수여야 한다. 소수(Linux 폴백 계산)는 내림한다.
function toCoreCount(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  const count = Math.floor(value);
  return count >= 1 ? count : null;
}

function toGpuInput(controller: SystemInfoGraphicsController): SystemGpuInput {
  const model = cleanText(controller.model);
  // nvidia-smi 병합이 성공하면 name이 제품 공식 이름이다. Linux lspci의 model은 "GA102 [GeForce RTX 3090]"처럼
  // 코드명이 섞여 있어 카탈로그 매칭에 불리하므로 name을 먼저 쓴다.
  const name =
    cleanText(controller.name) ||
    model ||
    cleanText(controller.vendor) ||
    UNKNOWN_GPU_NAME;

  return {
    name,
    vendor: normalizeGpuVendor(controller.vendor, name),
    vramBytes: vramMibToBytes(controller.vram),
    // 내장·외장 분류는 hardware-native가 하므로 받은 값을 바꾸지 않고 넘긴다.
    vramDynamic: controller.vramDynamic === true,
    // hardware-native 병합이 같은 함수로 다시 정규화하지만, 여기서도 맞춰 두면 출력이 항상 같은 형식이다.
    pciBusId: normalizePciBusId(controller.busAddress),
  };
}

// graphics()는 내부 오류를 삼키고 빈 결과를 돌려주는 편이라 reject는 예외 상황이다.
// GPU를 못 읽어도 RAM·CPU는 유효하고, 이어지는 nvidia-smi·sysfs 보조 조회가 GPU를 채울 수 있어 빈 배열로 계속한다.
async function readGpus(deps: SystemInfoDeps): Promise<SystemGpuInput[]> {
  try {
    const result = await deps.graphics();
    return (result?.controllers ?? []).map(toGpuInput);
  } catch {
    return [];
  }
}

async function readRamBytes(deps: SystemInfoDeps): Promise<number> {
  let total: number | null | undefined;
  try {
    total = (await deps.mem()).total;
  } catch (error: unknown) {
    throw new SystemInfoError('mem', 'RAM 용량을 조회하지 못했습니다.', {
      cause: error,
    });
  }
  const ramBytes =
    typeof total === 'number' && Number.isFinite(total) ? Math.round(total) : 0;
  if (!Number.isSafeInteger(ramBytes) || ramBytes <= 0) {
    throw new SystemInfoError('mem', 'RAM 용량 값이 올바르지 않습니다.');
  }
  return ramBytes;
}

async function readCpu(
  deps: SystemInfoDeps,
): Promise<{ cpuCores: number; cpuModel: string }> {
  let info: SystemInfoCpu;
  try {
    info = await deps.cpu();
  } catch (error: unknown) {
    throw new SystemInfoError('cpu', 'CPU 정보를 조회하지 못했습니다.', {
      cause: error,
    });
  }
  // 물리 코어를 우선하고, 못 읽으면 논리 코어 수라도 쓴다.
  const cpuCores = toCoreCount(info.physicalCores) ?? toCoreCount(info.cores);
  if (cpuCores === null) {
    throw new SystemInfoError('cpu', 'CPU 코어 수를 확인하지 못했습니다.');
  }
  return {
    cpuCores,
    cpuModel: formatCpuModel(info.manufacturer, info.brand),
  };
}

/**
 * systeminformation으로 GPU·RAM·CPU를 읽어 `buildHardwareProfile`의 입력으로 돌려준다.
 * RAM 또는 CPU 코어 수를 얻지 못하면 `SystemInfoError`를 던지고, GPU 조회 실패는 빈 목록으로 대신한다.
 */
export async function readSystemHardware(
  deps?: Partial<SystemInfoDeps>,
): Promise<SystemHardwareInput> {
  const resolved: SystemInfoDeps = {
    graphics: deps?.graphics ?? defaultDeps.graphics,
    mem: deps?.mem ?? defaultDeps.mem,
    cpu: deps?.cpu ?? defaultDeps.cpu,
  };

  const [gpus, ramBytes, cpuInfo] = await Promise.all([
    readGpus(resolved),
    readRamBytes(resolved),
    readCpu(resolved),
  ]);

  return {
    gpus,
    ramBytes,
    cpuCores: cpuInfo.cpuCores,
    cpuModel: cpuInfo.cpuModel,
  };
}

/** `readBasicSystemHardware`가 쓰는 node:os 일부. 테스트에서 가짜로 바꿔 끼운다. */
export interface BasicOsPort {
  totalmem: () => number;
  cpus: () => readonly { model: string }[];
}

/**
 * systeminformation 조회가 실패했을 때 쓰는 대체 조회(F3-3). node:os만 쓰므로 외부 명령이 없고 GPU는 비운다.
 * 코어 수는 논리 코어 기준이라 정확하지 않지만 보정 행을 만들 기본값으로는 충분하다.
 * 값을 얻지 못하면 `SystemInfoError`를 던진다.
 */
export function readBasicSystemHardware(
  osPort: BasicOsPort = { totalmem, cpus },
): SystemHardwareInput {
  const ramBytes = Math.round(osPort.totalmem());
  if (!Number.isSafeInteger(ramBytes) || ramBytes <= 0) {
    throw new SystemInfoError('mem', 'RAM 용량 값이 올바르지 않습니다.');
  }
  const cpuList = osPort.cpus();
  if (cpuList.length === 0) {
    throw new SystemInfoError('cpu', 'CPU 코어 수를 확인하지 못했습니다.');
  }
  return {
    gpus: [],
    ramBytes,
    cpuCores: cpuList.length,
    cpuModel: cpuList[0].model.trim() || UNKNOWN_CPU_MODEL,
  };
}
