// F3-2 GPU 직접 선택. 기준 데이터(src/main/seed/gpus.json)를 메모리에서 검색한다.
import type { SeedGpu } from '../seed/gpus';
import type { GpuInfo, GpuListInput } from '../../shared/ipc';

// aliases는 매칭·검색용이라 렌더러에 보내지 않는다.
export function toGpuInfo(gpu: SeedGpu): GpuInfo {
  return {
    id: gpu.id,
    name: gpu.name,
    vendor: gpu.vendor,
    vramBytes: gpu.vramBytes,
    bandwidthBytesPerSec: gpu.bandwidthBytesPerSec,
    memoryType: gpu.memoryType,
  };
}

// 대표 이름뿐 아니라 별칭으로도 찾아야 드라이버가 알려 주는 이름("Intel(R) Arc(TM) …")을 그대로 입력해도 나온다.
// 결과 순서는 기준 데이터 순서를 그대로 둔다.
export function listGpus(
  gpus: readonly SeedGpu[],
  input: GpuListInput = {},
): { items: GpuInfo[] } {
  const query = input.q?.trim().toLowerCase() ?? '';
  const items = gpus
    .filter(
      (gpu) =>
        query === '' ||
        gpu.name.toLowerCase().includes(query) ||
        gpu.aliases.some((alias) => alias.toLowerCase().includes(query)),
    )
    .map(toGpuInfo);
  return { items };
}
