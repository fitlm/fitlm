// dashboard:* 핸들러 본문(F6-1·F6-2). electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  MAX_PUSH_INTERVAL_MS,
  MIN_PUSH_INTERVAL_MS,
  type ResourceMonitor,
} from '../services/resource-monitor';
import type { IpcResult, ResourceSample } from '../../shared/ipc';
import { fail, ok } from './result';

const StartInputSchema = z.strictObject({
  intervalMs: z
    .number()
    .int()
    .min(MIN_PUSH_INTERVAL_MS)
    .max(MAX_PUSH_INTERVAL_MS)
    .optional(),
});

export type DashboardHandlerMonitor = Pick<
  ResourceMonitor,
  'startPush' | 'stopPush'
>;

export function createDashboardHandlers(monitor: DashboardHandlerMonitor) {
  return {
    async start(
      raw: unknown,
    ): Promise<IpcResult<{ samples: ResourceSample[] }>> {
      const input = StartInputSchema.safeParse(raw ?? {});
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      try {
        return ok({ samples: monitor.startPush(input.data.intervalMs) });
      } catch (e) {
        log.error('대시보드 시작 실패', e);
        return fail('INTERNAL_ERROR', '대시보드를 시작하지 못했습니다');
      }
    },

    async stop(): Promise<IpcResult<null>> {
      try {
        monitor.stopPush();
        return ok(null);
      } catch (e) {
        log.error('대시보드 중지 실패', e);
        return fail('INTERNAL_ERROR', '대시보드를 멈추지 못했습니다');
      }
    },
  };
}
