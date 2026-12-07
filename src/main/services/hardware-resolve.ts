// F3-3 수동 보정 반영. 저장된 프로필(감지값 + 보정 컬럼)을 "실제로 쓸 값"으로 푸는 곳은 이 파일 하나다.
// `hardware:detect` 응답과 추천·판정이 읽는 HardwareInput이 같은 함수를 거쳐야 한쪽만 보정이 반영되는 일이 없다.
import type { GpuCatalogEntry } from '../adapters/hardware-native';
import type { StoredHardwareProfile } from '../db/hardware-profile-repository';
import type {
  HardwareConfidence,
  HardwareInput,
  HardwareMemoryType,
  HardwareProfile,
} from '../../shared/ipc';

/** 보정 GPU를 찾는 기준 데이터. 번들 데이터라 읽을 때마다 부르는 비용이 작다. */
export type LoadGpuCatalog = () => readonly GpuCatalogEntry<string>[];

type EffectiveMemory = {
  availableBytes: number;
  bandwidthBytesPerSec: number | null;
  memoryType: HardwareMemoryType;
  confidence: HardwareConfidence;
};

// 우선순위: 직접 입력한 availableBytes > 보정 GPU의 vramBytes > 감지값.
// 대역폭·memoryType은 보정 GPU가 있으면 그 GPU 값을 쓴다(availableBytes를 직접 입력해도 같다).
// 카탈로그에서 GPU가 사라졌다면(기준 데이터 갱신) GPU 값은 건너뛰고 감지값을 쓴다. 보정 자체는 남아 있으니 manual이다.
function resolveEffectiveMemory(
  stored: StoredHardwareProfile,
  catalog: readonly GpuCatalogEntry<string>[],
): EffectiveMemory {
  const override = stored.override;
  if (override === null) {
    return {
      availableBytes: stored.availableBytes,
      bandwidthBytesPerSec: stored.bandwidthBytesPerSec,
      memoryType: stored.memoryType,
      confidence: stored.confidence,
    };
  }

  const gpu =
    override.gpuId === null
      ? undefined
      : catalog.find((entry) => entry.id === override.gpuId);
  return {
    availableBytes:
      override.availableBytes ?? gpu?.vramBytes ?? stored.availableBytes,
    bandwidthBytesPerSec: gpu
      ? gpu.bandwidthBytesPerSec
      : stored.bandwidthBytesPerSec,
    memoryType: gpu?.memoryType ?? stored.memoryType,
    confidence: 'manual',
  };
}

/** `hardware:detect`·`hardware:saveOverride` 응답. */
export function toHardwareProfile(
  stored: StoredHardwareProfile,
  catalog: readonly GpuCatalogEntry<string>[],
): HardwareProfile {
  return {
    gpus: stored.gpus,
    ramBytes: stored.ramBytes,
    cpuCores: stored.cpuCores,
    cpuModel: stored.cpuModel,
    os: stored.os,
    ...resolveEffectiveMemory(stored, catalog),
  };
}

/** 추천·채팅·판정이 쓰는 요약. toHardwareProfile과 같은 보정 규칙을 쓴다. */
export function toHardwareInput(
  stored: StoredHardwareProfile,
  catalog: readonly GpuCatalogEntry<string>[],
): HardwareInput {
  const effective = resolveEffectiveMemory(stored, catalog);
  return {
    availableBytes: effective.availableBytes,
    bandwidthBytesPerSec: effective.bandwidthBytesPerSec,
    memoryType: effective.memoryType,
    ramBytes: stored.ramBytes,
    os: stored.os,
    gpus: stored.gpus.map((gpu) => ({ name: gpu.name })),
  };
}

/** 저장된 프로필을 보정까지 반영해 읽는 함수. 저장된 프로필이 없으면 null이다. */
export function createStoredHardwareReader(deps: {
  getStored: () => StoredHardwareProfile | null;
  loadCatalog: LoadGpuCatalog;
}): () => HardwareInput | null {
  return () => {
    const stored = deps.getStored();
    return stored === null ? null : toHardwareInput(stored, deps.loadCatalog());
  };
}
