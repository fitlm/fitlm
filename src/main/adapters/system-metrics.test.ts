import { describe, expect, it } from 'vitest';
import { toGpuSamples, toOllamaProcess } from './system-metrics';

const MIB = 1_048_576;

describe('toGpuSamples', () => {
  it('NVIDIA는 사용률·VRAM·온도를 바이트·소수 첫째 자리로 바꾼다', () => {
    expect(
      toGpuSamples([
        {
          model: 'GeForce RTX 4070',
          name: 'NVIDIA GeForce RTX 4070',
          memoryUsed: 2048,
          memoryTotal: 12282,
          utilizationGpu: 37.26,
          temperatureGpu: 61,
        },
      ]),
    ).toEqual([
      {
        name: 'NVIDIA GeForce RTX 4070',
        utilPct: 37.3,
        vramUsedBytes: 2048 * MIB,
        vramTotalBytes: 12282 * MIB,
        temperatureC: 61,
      },
    ]);
  });

  it('측정하지 못한 값은 0이 아니라 null (Apple Silicon 등)', () => {
    expect(toGpuSamples([{ model: 'Apple M3 Pro', vram: null }])).toEqual([
      {
        name: 'Apple M3 Pro',
        utilPct: null,
        vramUsedBytes: null,
        vramTotalBytes: null,
        temperatureC: null,
      },
    ]);
  });

  it('memoryTotal이 없으면 vram을 총량으로, 이름이 없으면 null', () => {
    expect(toGpuSamples([{ vram: 8192, utilizationGpu: -1 }])).toEqual([
      {
        name: null,
        utilPct: null,
        vramUsedBytes: null,
        vramTotalBytes: 8192 * MIB,
        temperatureC: null,
      },
    ]);
  });
});

describe('toOllamaProcess', () => {
  it('ollama 서버와 모델 실행 프로세스를 합친다', () => {
    expect(
      toOllamaProcess([
        { name: 'ollama', cpu: 1.2, memRss: 100_000 },
        { name: 'ollama', cpu: 85.45, memRss: 5_000_000 },
        { name: 'ollama.exe', cpu: null, memRss: null },
        { name: 'Ollama Helper', cpu: 50, memRss: 1 },
        { name: 'node', cpu: 3, memRss: 1 },
      ]),
    ).toEqual({ cpuPct: 86.7, memBytes: 5_100_000 * 1024 });
  });

  it('Ollama 프로세스가 없으면 null', () => {
    expect(toOllamaProcess([{ name: 'node', cpu: 1, memRss: 1 }])).toBeNull();
  });

  it('값을 하나도 못 읽었으면 그 칸은 null', () => {
    expect(toOllamaProcess([{ name: 'ollama' }])).toEqual({
      cpuPct: null,
      memBytes: null,
    });
  });
});
