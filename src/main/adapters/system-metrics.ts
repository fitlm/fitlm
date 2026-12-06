// F6-1 실시간 자원 모니터링용 systeminformation 조회. 값의 단위와 모양만 맞추고 못 읽으면 null로 둔다.
// 하드웨어 감지(F3-1, system-info.ts)와 달리 반복해서 부르는 가벼운 조회만 둔다.
import { currentLoad, graphics, mem, processes } from 'systeminformation';
import type { GpuSample } from '../../shared/ipc';
import { BYTES_PER_MIB } from './hardware-native';

const BYTES_PER_KIB = 1024;

export type MemoryReading = {
  usedBytes: number | null;
  totalBytes: number | null;
};

export type OllamaProcessReading = {
  cpuPct: number | null;
  memBytes: number | null;
};

// systeminformation 결과 중 읽는 필드만. 테스트에서 가짜로 넣는다.
export type GraphicsControllerReading = {
  model?: string | null;
  name?: string | null;
  vram?: number | null;
  memoryUsed?: number | null;
  memoryTotal?: number | null;
  utilizationGpu?: number | null;
  temperatureGpu?: number | null;
};

export type ProcessReading = {
  name?: string | null;
  cpu?: number | null;
  // KiB
  memRss?: number | null;
};

export type SystemMetricsReader = {
  cpuLoadPct: () => Promise<number | null>;
  memory: () => Promise<MemoryReading>;
  gpus: () => Promise<GpuSample[]>;
  // Ollama 프로세스가 없으면 null
  ollamaProcess: () => Promise<OllamaProcessReading | null>;
};

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonNegativeOrNull(value: number | null | undefined): number | null {
  const n = finiteOrNull(value);
  return n !== null && n >= 0 ? n : null;
}

function mibToBytes(value: number | null | undefined): number | null {
  const mib = nonNegativeOrNull(value);
  return mib === null ? null : Math.round(mib * BYTES_PER_MIB);
}

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

// NVIDIA는 nvidia-smi로 사용률·VRAM·온도를 모두 채운다. 그 밖의 GPU는 없는 값을 null로 둔다.
// Apple Silicon은 사용률·온도를 관리자 권한 없이 읽을 수 없어 null이다(명세 F6-1).
export function toGpuSamples(
  controllers: readonly GraphicsControllerReading[],
): GpuSample[] {
  return controllers.map((c) => {
    const name = (c.name ?? c.model ?? '').trim();
    const utilPct = nonNegativeOrNull(c.utilizationGpu);
    return {
      name: name || null,
      utilPct: utilPct === null ? null : roundTo1(utilPct),
      vramUsedBytes: mibToBytes(c.memoryUsed),
      vramTotalBytes: mibToBytes(c.memoryTotal ?? c.vram),
      temperatureC: finiteOrNull(c.temperatureGpu),
    };
  });
}

// "ollama serve"와 모델을 돌리는 "ollama runner"가 같은 실행 파일이라 이름이 ollama인 프로세스를 모두 합친다.
const OLLAMA_PROCESS = /^ollama(\.exe)?$/i;

export function toOllamaProcess(
  list: readonly ProcessReading[],
): OllamaProcessReading | null {
  const matched = list.filter((p) =>
    OLLAMA_PROCESS.test((p.name ?? '').trim()),
  );
  if (matched.length === 0) return null;
  const sum = (values: (number | null)[]) =>
    values.every((v) => v === null)
      ? null
      : values.reduce<number>((total, v) => total + (v ?? 0), 0);
  const cpuPct = sum(matched.map((p) => nonNegativeOrNull(p.cpu)));
  const memKib = sum(matched.map((p) => nonNegativeOrNull(p.memRss)));
  return {
    cpuPct: cpuPct === null ? null : roundTo1(cpuPct),
    memBytes: memKib === null ? null : Math.round(memKib * BYTES_PER_KIB),
  };
}

export function createSystemMetricsReader(): SystemMetricsReader {
  return {
    async cpuLoadPct() {
      const load = nonNegativeOrNull((await currentLoad()).currentLoad);
      return load === null ? null : roundTo1(load);
    },

    // used는 캐시를 포함해 실제보다 커 보이므로 active(앱이 실제로 쓰는 양)를 쓴다
    async memory() {
      const m = await mem();
      return {
        usedBytes: nonNegativeOrNull(m.active),
        totalBytes: nonNegativeOrNull(m.total),
      };
    },

    async gpus() {
      // BSD·SunOS에서는 null을 돌려준다
      const data: { controllers?: GraphicsControllerReading[] } | null =
        await graphics();
      return toGpuSamples(data?.controllers ?? []);
    },

    async ollamaProcess() {
      return toOllamaProcess((await processes()).list);
    },
  };
}
