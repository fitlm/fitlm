// F6-1·F6-2 실시간 자원 모니터링. 앱이 켜져 있는 동안 샘플을 모아 최근 30분을 메모리에만 둔다.
// 대시보드가 열려 있으면(dashboard:start) 정한 간격으로 모으고 바로 보낸다.
import type { OllamaRunningModel } from '../adapters/ollama';
import type {
  OllamaProcessReading,
  SystemMetricsReader,
} from '../adapters/system-metrics';
import { log } from '../logger';
import type { LoadedModel, ResourceSample } from '../../shared/ipc';

export const BACKGROUND_INTERVAL_MS = 5_000;
export const DEFAULT_PUSH_INTERVAL_MS = 2_000;
export const MIN_PUSH_INTERVAL_MS = 1_000;
export const MAX_PUSH_INTERVAL_MS = 10_000;
export const BUFFER_MS = 30 * 60 * 1000;
// 프로세스 목록은 비용이 커서 10초, 디스크는 60초마다 갱신한다(명세 F6-1)
export const PROCESS_REFRESH_MS = 10_000;
export const DISK_REFRESH_MS = 60_000;

export type ResourceMonitorDeps = {
  reader: SystemMetricsReader;
  // Ollama /api/ps. 연결하지 못하면 던진다
  listRunning: () => Promise<OllamaRunningModel[]>;
  diskFreeBytes: () => Promise<number | null>;
  onSample: (sample: ResourceSample) => void;
  now?: () => Date;
};

// 비용이 큰 조회를 refreshMs 동안 다시 하지 않고 직전 값을 쓴다. 실패도 null로 그 동안 둔다.
class Periodic<T> {
  private last: { value: T | null; readAt: number } | null = null;

  constructor(
    private readonly label: string,
    private readonly refreshMs: number,
    private readonly read: () => Promise<T>,
  ) {}

  async get(nowMs: number): Promise<T | null> {
    if (this.last && nowMs - this.last.readAt < this.refreshMs) {
      return this.last.value;
    }
    const value = await orNull(this.label, this.read);
    this.last = { value, readAt: nowMs };
    return value;
  }
}

export function toLoadedModel(model: OllamaRunningModel): LoadedModel {
  const { sizeBytes, sizeVramBytes } = model;
  const gpuPct =
    sizeBytes !== null && sizeBytes > 0 && sizeVramBytes !== null
      ? Math.round(Math.min(sizeVramBytes / sizeBytes, 1) * 1000) / 10
      : null;
  return {
    ollamaTag: model.name,
    sizeBytes,
    sizeVramBytes,
    gpuPct,
    expiresAt: model.expiresAt,
  };
}

// 하나를 못 읽어도 나머지는 보여 준다. 실패는 null로 둔다.
async function orNull<T>(label: string, read: () => Promise<T>) {
  try {
    return await read();
  } catch (e) {
    log.warn(`자원 측정 실패: ${label}`, e);
    return null;
  }
}

export class ResourceMonitor {
  private samples: ResourceSample[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private pushIntervalMs: number | null = null;
  private windowVisible = true;
  private readonly process: Periodic<OllamaProcessReading | null>;
  private readonly disk: Periodic<number | null>;
  private readonly now: () => Date;

  constructor(private readonly deps: ResourceMonitorDeps) {
    this.now = deps.now ?? (() => new Date());
    this.process = new Periodic(
      'ollama process',
      PROCESS_REFRESH_MS,
      deps.reader.ollamaProcess,
    );
    this.disk = new Periodic('disk', DISK_REFRESH_MS, deps.diskFreeBytes);
  }

  private get pushing(): boolean {
    return this.pushIntervalMs !== null && this.windowVisible;
  }

  private get intervalMs(): number {
    return this.pushing && this.pushIntervalMs !== null
      ? this.pushIntervalMs
      : BACKGROUND_INTERVAL_MS;
  }

  // 앱이 켜질 때 부른다. 대시보드를 열기 전 상황도 볼 수 있게 미리 모은다.
  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  // 앱을 끌 때 부른다.
  shutdown(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // dashboard:start. 지금까지의 버퍼를 돌려주고 이후 intervalMs마다 보낸다. 이미 시작했으면 간격만 바꾼다.
  startPush(intervalMs: number = DEFAULT_PUSH_INTERVAL_MS): ResourceSample[] {
    this.pushIntervalMs = intervalMs;
    this.reschedule();
    return [...this.samples];
  }

  // dashboard:stop. 보내기를 멈추고 5초 수집으로 돌아간다.
  stopPush(): void {
    this.pushIntervalMs = null;
    this.reschedule();
  }

  // 창을 최소화하면 보내기를 멈추고, 다시 열면 dashboard:stop 전이었다면 이어서 보낸다.
  setWindowVisible(visible: boolean): void {
    if (this.windowVisible === visible) return;
    this.windowVisible = visible;
    this.reschedule();
  }

  get bufferedSamples(): readonly ResourceSample[] {
    return this.samples;
  }

  private reschedule() {
    if (!this.running || !this.timer) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), this.intervalMs);
  }

  private async tick() {
    this.timer = null;
    try {
      const sample = await this.sample();
      this.samples.push(sample);
      const cutoff = Date.parse(sample.at) - BUFFER_MS;
      this.samples = this.samples.filter((s) => Date.parse(s.at) >= cutoff);
      if (this.pushing) this.deps.onSample(sample);
    } catch (e) {
      log.error('자원 샘플 실패', e);
    }
    // 샘플이 간격보다 오래 걸려도 겹치지 않도록 끝난 뒤에 다음을 잡는다
    if (this.running) {
      this.timer = setTimeout(() => void this.tick(), this.intervalMs);
    }
  }

  private async sample(): Promise<ResourceSample> {
    const at = this.now();
    const nowMs = at.getTime();
    const { reader } = this.deps;
    const [cpuLoadPct, memory, gpus, running, process, diskFreeBytes] =
      await Promise.all([
        orNull('cpu', reader.cpuLoadPct),
        orNull('mem', reader.memory),
        orNull('gpu', reader.gpus),
        // Ollama가 꺼져 있으면 null → 화면은 "Ollama 꺼짐"(오류 아님, F6-2)
        this.deps.listRunning().catch(() => null),
        this.process.get(nowMs),
        this.disk.get(nowMs),
      ]);
    return {
      at: at.toISOString(),
      cpuLoadPct,
      ramUsedBytes: memory?.usedBytes ?? null,
      ramTotalBytes: memory?.totalBytes ?? null,
      gpus: gpus ?? [],
      ollama:
        running === null
          ? null
          : {
              cpuPct: process?.cpuPct ?? null,
              memBytes: process?.memBytes ?? null,
            },
      loadedModels: (running ?? []).map(toLoadedModel),
      diskFreeBytes,
    };
  }
}
