// hardware:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  HardwareDetectError,
  type HardwareDetector,
} from '../services/hardware-detect';
import type { HardwareProfile, IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export const HardwareDetectInputSchema = z
  .strictObject({ force: z.boolean().optional() })
  .optional()
  .transform((input) => input ?? {});

// user.db를 열지 못했으면 detector가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function createHardwareHandlers(detector: HardwareDetector | null) {
  async function runInBackground(): Promise<void> {
    if (detector === null) {
      return;
    }
    try {
      // 저장본이 있으면 그대로 두고, 첫 실행처럼 없을 때만 감지해 저장한다.
      await detector.detect({ force: false });
    } catch (e) {
      log.error('시작 때 사양 감지 실패', e);
    }
  }

  return {
    async detect(raw: unknown): Promise<IpcResult<HardwareProfile>> {
      const input = HardwareDetectInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (detector === null) {
        return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      }
      try {
        return ok(await detector.detect(input.data));
      } catch (e) {
        if (e instanceof HardwareDetectError) {
          log.error('사양 감지 실패', e);
          return fail('HARDWARE_DETECT_FAILED', e.message);
        }
        // 감지는 끝났는데 저장·읽기에서 난 오류 등
        log.error('사양 감지 결과를 처리하지 못했습니다', e);
        return fail('INTERNAL_ERROR', '사양 정보를 처리하지 못했습니다');
      }
    },

    /** 앱 시작 때 부른다. 기다리지 않고 시작하며 실패는 로그만 남긴다. */
    detectInBackground(): void {
      void runInBackground();
    },
  };
}
