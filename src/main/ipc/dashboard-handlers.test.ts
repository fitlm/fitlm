import { describe, expect, it } from 'vitest';
import type { ResourceSample } from '../../shared/ipc';
import {
  createDashboardHandlers,
  type DashboardHandlerMonitor,
} from './dashboard-handlers';

const SAMPLE: ResourceSample = {
  at: '2026-12-06T10:00:00.000Z',
  cpuLoadPct: 10,
  ramUsedBytes: 1,
  ramTotalBytes: 2,
  gpus: [],
  ollama: null,
  loadedModels: [],
  diskFreeBytes: null,
};

function fakeMonitor(overrides: Partial<DashboardHandlerMonitor> = {}) {
  const calls: unknown[] = [];
  const monitor: DashboardHandlerMonitor = {
    startPush: (intervalMs) => {
      calls.push(['start', intervalMs]);
      return [SAMPLE];
    },
    stopPush: () => {
      calls.push(['stop']);
    },
    ...overrides,
  };
  return { monitor, calls };
}

describe('dashboard 핸들러', () => {
  it('start는 버퍼를 돌려주고 간격을 넘긴다. 입력이 없으면 기본 간격', async () => {
    const { monitor, calls } = fakeMonitor();
    const handlers = createDashboardHandlers(monitor);

    await expect(handlers.start({ intervalMs: 1_000 })).resolves.toEqual({
      ok: true,
      data: { samples: [SAMPLE] },
    });
    await handlers.start(undefined);
    expect(calls).toEqual([
      ['start', 1_000],
      ['start', undefined],
    ]);
  });

  it.each([
    [{ intervalMs: 999 }],
    [{ intervalMs: 10_001 }],
    [{ intervalMs: 1_500.5 }],
    [{ intervalMs: '2000' }],
    [{ x: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    const { monitor } = fakeMonitor();

    await expect(
      createDashboardHandlers(monitor).start(raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('stop은 보내기를 멈춘다', async () => {
    const { monitor, calls } = fakeMonitor();

    await expect(createDashboardHandlers(monitor).stop()).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(calls).toEqual([['stop']]);
  });

  it('예상 못 한 예외는 INTERNAL_ERROR', async () => {
    const { monitor } = fakeMonitor({
      startPush: () => {
        throw new Error('버그');
      },
      stopPush: () => {
        throw new Error('버그');
      },
    });
    const handlers = createDashboardHandlers(monitor);

    await expect(handlers.start({})).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
    await expect(handlers.stop()).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('dashboard:usage', () => {
  const RESPONSE = {
    range: '1h' as const,
    buckets: [],
    totals: {
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      avgTokensPerSec: null,
      avgTtftMs: null,
      truncated: 0,
    },
    byModel: [],
  };

  it('range를 넘겨 집계 결과를 돌려준다', async () => {
    const ranges: string[] = [];
    const handlers = createDashboardHandlers(fakeMonitor().monitor, (range) => {
      ranges.push(range);
      return { ...RESPONSE, range };
    });

    await expect(handlers.usage({ range: '7d' })).resolves.toEqual({
      ok: true,
      data: { ...RESPONSE, range: '7d' },
    });
    expect(ranges).toEqual(['7d']);
  });

  it.each([[undefined], [{}], [{ range: '30m' }], [{ range: '1h', x: 1 }]])(
    '잘못된 입력 %j는 VALIDATION_ERROR',
    async (raw) => {
      const handlers = createDashboardHandlers(
        fakeMonitor().monitor,
        () => RESPONSE,
      );
      await expect(handlers.usage(raw)).resolves.toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
      });
    },
  );

  it('DB가 없거나 집계가 실패하면 INTERNAL_ERROR', async () => {
    const noDb = createDashboardHandlers(fakeMonitor().monitor, null);
    await expect(noDb.usage({ range: '1h' })).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });

    const broken = createDashboardHandlers(fakeMonitor().monitor, () => {
      throw new Error('boom');
    });
    await expect(broken.usage({ range: '1h' })).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});
