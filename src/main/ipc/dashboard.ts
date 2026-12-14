import type { DatabaseSync } from 'node:sqlite';
import { BrowserWindow, ipcMain } from 'electron';
import {
  getAvailableDiskSpace,
  resolveOllamaModelsDir,
} from '../adapters/disk';
import { createOllamaClient } from '../adapters/ollama';
import { createSystemMetricsReader } from '../adapters/system-metrics';
import { createUsageRepository } from '../db/usage-repository';
import { ResourceMonitor } from '../services/resource-monitor';
import { summarizeUsage, usageBucketStarts } from '../services/usage-stats';
import { IPC, type ResourceSample } from '../../shared/ipc';
import { createDashboardHandlers } from './dashboard-handlers';

function broadcastSample(sample: ResourceSample) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.dashboard.metrics, sample);
    }
  }
}

// 모니터는 앱이 켜져 있는 동안 계속 모은다. main이 창 최소화·앱 종료를 알려 준다.
// user.db를 열지 못했으면 db가 null이다. 자원 모니터링은 그대로 동작하고 사용량 통계만 실패한다.
export function registerDashboardIpc(db: DatabaseSync | null): ResourceMonitor {
  // /api/ps는 샘플마다 부르므로 꺼져 있을 때 오래 기다리지 않는다
  const ollama = createOllamaClient({ timeoutMs: 1_500 });
  const monitor = new ResourceMonitor({
    reader: createSystemMetricsReader(),
    listRunning: ollama.listRunning,
    diskFreeBytes: async () =>
      (await getAvailableDiskSpace(await resolveOllamaModelsDir()))
        .availableBytes,
    onSample: broadcastSample,
  });
  const usageRepo = db ? createUsageRepository(db) : null;
  const handlers = createDashboardHandlers(
    monitor,
    usageRepo
      ? (range) => {
          const now = new Date();
          const since = usageBucketStarts(range, now)[0] ?? now;
          return summarizeUsage(
            usageRepo.listSince(since.toISOString()),
            range,
            now,
          );
        }
      : null,
  );

  ipcMain.handle(IPC.dashboard.start, (_event, raw: unknown) =>
    handlers.start(raw),
  );
  ipcMain.handle(IPC.dashboard.stop, () => handlers.stop());
  ipcMain.handle(IPC.dashboard.usage, (_event, raw: unknown) =>
    handlers.usage(raw),
  );
  monitor.start();
  return monitor;
}
