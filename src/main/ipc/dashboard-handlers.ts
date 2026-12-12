// dashboard:* 핸들러 본문(F6-1·F6-2). electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  MAX_PUSH_INTERVAL_MS,
  MIN_PUSH_INTERVAL_MS,
  type ResourceMonitor,
} from '../services/resource-monitor';
import type {
  IpcResult,
  ResourceSample,
  UsageRange,
  UsageResponse,
} from '../../shared/ipc';
import { fail, ok } from './result';

const StartInputSchema = z.strictObject({
  intervalMs: z
    .number()
    .int()
    .min(MIN_PUSH_INTERVAL_MS)
    .max(MAX_PUSH_INTERVAL_MS)
    .optional(),
});

const UsageInputSchema = z.strictObject({
  range: z.enum(['15m', '1h', '24h', '7d']),
});

// user.db를 열지 못했으면 null이다. 이때 usage는 INTERNAL_ERROR를 돌려준다.
export type UsageQuery = (range: UsageRange) => UsageResponse;

export type DashboardHandlerMonitor = Pick<
  ResourceMonitor,
  'startPush' | 'stopPush'
>;

export function createDashboardHandlers(
  monitor: DashboardHandlerMonitor,
  usage: UsageQuery | null = null,
) {
  return {
    async usage(raw: unknown): Promise<IpcResult<UsageResponse>> {
      const input = UsageInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!usage) {
        return fail('INTERNAL_ERROR', '사용 기록을 열 수 없습니다');
      }
      try {
        return ok(usage(input.data.range));
      } catch (e) {
        log.error('사용량 통계 조회 실패', e);
        return fail('INTERNAL_ERROR', '사용량 통계를 불러오지 못했습니다');
      }
    },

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
