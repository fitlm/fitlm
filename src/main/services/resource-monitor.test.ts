import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OllamaRunningModel } from '../adapters/ollama';
import type { SystemMetricsReader } from '../adapters/system-metrics';
import type { ResourceSample } from '../../shared/ipc';
import {
  BACKGROUND_INTERVAL_MS,
  BUFFER_MS,
  ResourceMonitor,
  toLoadedModel,
  type ResourceMonitorDeps,
} from './resource-monitor';

const START = new Date('2026-12-06T10:00:00.000Z');

const RUNNING: OllamaRunningModel = {
  name: 'qwen3:8b',
  sizeBytes: 6e9,
  sizeVramBytes: 4.5e9,
  expiresAt: '2026-12-06T10:05:00Z',
};

describe('toLoadedModel', () => {
  it('GPU 비율을 sizeVram ÷ size로 계산한다', () => {
    expect(toLoadedModel(RUNNING)).toEqual({
      ollamaTag: 'qwen3:8b',
      sizeBytes: 6e9,
      sizeVramBytes: 4.5e9,
      gpuPct: 75,
      expiresAt: '2026-12-06T10:05:00Z',
    });
    expect(toLoadedModel({ ...RUNNING, sizeVramBytes: 6e9 }).gpuPct).toBe(100);
    expect(toLoadedModel({ ...RUNNING, sizeBytes: 0 }).gpuPct).toBeNull();
    expect(
      toLoadedModel({ ...RUNNING, sizeVramBytes: null }).gpuPct,
    ).toBeNull();
  });
});

describe('ResourceMonitor', () => {
  let pushed: ResourceSample[];
  let calls: { process: number; disk: number; ps: number };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    pushed = [];
    calls = { process: 0, disk: 0, ps: 0 };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function monitor(overrides: Partial<ResourceMonitorDeps> = {}) {
    const reader: SystemMetricsReader = {
      cpuLoadPct: async () => 12.5,
      memory: async () => ({ usedBytes: 8e9, totalBytes: 16e9 }),
      gpus: async () => [
        {
          name: 'GPU',
          utilPct: 40,
          vramUsedBytes: 1e9,
          vramTotalBytes: 8e9,
          temperatureC: 55,
        },
      ],
      ollamaProcess: async () => {
        calls.process++;
        return { cpuPct: 3, memBytes: 2e9 };
      },
    };
    const m = new ResourceMonitor({
      reader,
      listRunning: async () => {
        calls.ps++;
        return [RUNNING];
      },
      diskFreeBytes: async () => {
        calls.disk++;
        return 100e9;
      },
      onSample: (s) => pushed.push(s),
      ...overrides,
    });
    return m;
  }

  it('켜지면 바로 하나 모으고 이후 5초마다 모으며, 대시보드 전에는 보내지 않는다', async () => {
    const m = monitor();
    m.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(m.bufferedSamples).toHaveLength(1);
    expect(m.bufferedSamples[0]).toEqual({
      at: START.toISOString(),
      cpuLoadPct: 12.5,
      ramUsedBytes: 8e9,
      ramTotalBytes: 16e9,
      gpus: [
        {
          name: 'GPU',
          utilPct: 40,
          vramUsedBytes: 1e9,
          vramTotalBytes: 8e9,
          temperatureC: 55,
        },
      ],
      ollama: { cpuPct: 3, memBytes: 2e9 },
      loadedModels: [toLoadedModel(RUNNING)],
      diskFreeBytes: 100e9,
    });

    await vi.advanceTimersByTimeAsync(BACKGROUND_INTERVAL_MS * 2);
    expect(m.bufferedSamples).toHaveLength(3);
    expect(pushed).toEqual([]);
    m.shutdown();
  });

  it('startPush는 버퍼를 돌려주고 그 간격으로 모아 보낸다. 다시 부르면 간격만 바꾼다', async () => {
    const m = monitor();
    m.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(m.startPush(2_000)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(pushed).toHaveLength(3);

    m.startPush(1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pushed).toHaveLength(6);
    m.shutdown();
  });

  it('stopPush나 창 최소화면 보내기를 멈추고 5초 수집으로 돌아간다', async () => {
    const m = monitor();
    m.start();
    await vi.advanceTimersByTimeAsync(0);
    m.startPush(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pushed).toHaveLength(1);

    m.setWindowVisible(false);
    await vi.advanceTimersByTimeAsync(BACKGROUND_INTERVAL_MS);
    expect(pushed).toHaveLength(1);
    const buffered = m.bufferedSamples.length;

    // 다시 보이면 stop 전이었으므로 이어서 보낸다
    m.setWindowVisible(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pushed).toHaveLength(2);

    m.stopPush();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(m.bufferedSamples.length).toBe(buffered + 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(m.bufferedSamples.length).toBe(buffered + 2);
    expect(pushed).toHaveLength(2);
    m.shutdown();
  });

  it('최근 30분만 남긴다', async () => {
    const m = monitor();
    m.start();
    await vi.advanceTimersByTimeAsync(BUFFER_MS + BACKGROUND_INTERVAL_MS * 3);

    const first = Date.parse(m.bufferedSamples[0]?.at ?? '');
    const last = Date.parse(m.bufferedSamples.at(-1)?.at ?? '');
    expect(last - first).toBeLessThanOrEqual(BUFFER_MS);
    expect(m.bufferedSamples.length).toBe(
      BUFFER_MS / BACKGROUND_INTERVAL_MS + 1,
    );
    m.shutdown();
  });

  it('프로세스는 10초, 디스크는 60초마다만 다시 읽는다', async () => {
    const m = monitor();
    m.start();
    m.startPush(1_000);
    await vi.advanceTimersByTimeAsync(60_000);

    // 0초, 1초, … 60초 = 61번 샘플
    expect(calls.ps).toBe(61);
    expect(calls.process).toBe(7);
    expect(calls.disk).toBe(2);
    m.shutdown();
  });

  it('Ollama가 꺼져 있으면 ollama는 null, 실행 중인 모델은 빈 배열', async () => {
    const m = monitor({
      listRunning: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    m.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(m.bufferedSamples[0]).toMatchObject({
      ollama: null,
      loadedModels: [],
    });
    m.shutdown();
  });

  it('하나를 못 읽어도 나머지는 남기고 그 칸만 null', async () => {
    const m = monitor({
      reader: {
        cpuLoadPct: async () => {
          throw new Error('x');
        },
        memory: async () => {
          throw new Error('x');
        },
        gpus: async () => {
          throw new Error('x');
        },
        ollamaProcess: async () => {
          throw new Error('x');
        },
      },
      diskFreeBytes: async () => {
        throw new Error('x');
      },
    });
    m.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(m.bufferedSamples[0]).toMatchObject({
      cpuLoadPct: null,
      ramUsedBytes: null,
      ramTotalBytes: null,
      gpus: [],
      ollama: { cpuPct: null, memBytes: null },
      diskFreeBytes: null,
    });
    m.shutdown();
  });

  it('shutdown 뒤에는 더 모으지 않는다', async () => {
    const m = monitor();
    m.start();
    await vi.advanceTimersByTimeAsync(0);
    m.shutdown();
    await vi.advanceTimersByTimeAsync(BACKGROUND_INTERVAL_MS * 3);

    expect(m.bufferedSamples).toHaveLength(1);
  });
});
