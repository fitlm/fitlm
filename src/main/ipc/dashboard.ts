import { BrowserWindow, ipcMain } from 'electron';
import {
  getAvailableDiskSpace,
  resolveOllamaModelsDir,
} from '../adapters/disk';
import { createOllamaClient } from '../adapters/ollama';
import { createSystemMetricsReader } from '../adapters/system-metrics';
import { ResourceMonitor } from '../services/resource-monitor';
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
export function registerDashboardIpc(): ResourceMonitor {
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
  const handlers = createDashboardHandlers(monitor);

  ipcMain.handle(IPC.dashboard.start, (_event, raw: unknown) =>
    handlers.start(raw),
  );
  ipcMain.handle(IPC.dashboard.stop, () => handlers.stop());
  monitor.start();
  return monitor;
}
