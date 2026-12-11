// hardware:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  HardwareConsentError,
  HardwareDetectError,
  HardwareOverrideError,
  type HardwareDetector,
} from '../services/hardware-detect';
import type { HardwareProfile, IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export const HardwareDetectInputSchema = z
  .strictObject({ force: z.boolean().optional() })
  .optional()
  .transform((input) => input ?? {});

// null은 "자동 감지로 되돌리기"다. gpuId·availableBytes 중 하나 이상은 필수다.
// 통합 메모리 GPU의 availableBytes 필수와 없는 gpuId는 기준 데이터가 필요해 서비스가 판정한다.
export const HardwareOverrideInputSchema = z
  .strictObject({
    gpuId: z.string().min(1).optional(),
    availableBytes: z.number().int().positive().optional(),
  })
  .refine(
    (input) => input.gpuId !== undefined || input.availableBytes !== undefined,
    { message: 'gpuId와 availableBytes 중 하나는 필요합니다' },
  )
  .nullable();

export const HardwareConsentInputSchema = z.strictObject({
  granted: z.boolean(),
});

const CONSENT_REQUIRED_MESSAGE = '하드웨어 정보 수집에 동의하지 않았습니다';

// user.db를 열지 못했으면 detector가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function createHardwareHandlers(detector: HardwareDetector | null) {
  // 저장본이 없으면 감지해 저장하고, 있으면 다시 감지해 두 번 같은 결과가 나올 때만 바꾼다(명세 F3-1).
  // 실패는 서비스가 로그로 남기고 던지지 않는다. 그래도 던지면 처리되지 않은 거부가 되지 않게 여기서 남긴다.
  async function runInBackground(): Promise<void> {
    if (detector === null) {
      return;
    }
    try {
      await detector.refreshInBackground();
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
        if (e instanceof HardwareConsentError) {
          return fail('HARDWARE_CONSENT_REQUIRED', CONSENT_REQUIRED_MESSAGE);
        }
        if (e instanceof HardwareDetectError) {
          log.error('사양 감지 실패', e);
          return fail('HARDWARE_DETECT_FAILED', e.message);
        }
        // 감지는 끝났는데 저장·읽기에서 난 오류 등
        log.error('사양 감지 결과를 처리하지 못했습니다', e);
        return fail('INTERNAL_ERROR', '사양 정보를 처리하지 못했습니다');
      }
    },

    async saveOverride(raw: unknown): Promise<IpcResult<HardwareProfile>> {
      const input = HardwareOverrideInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (detector === null) {
        return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      }
      try {
        return ok(await detector.saveOverride(input.data));
      } catch (e) {
        if (e instanceof HardwareOverrideError) {
          return fail(e.code, e.message);
        }
        if (e instanceof HardwareConsentError) {
          return fail('HARDWARE_CONSENT_REQUIRED', CONSENT_REQUIRED_MESSAGE);
        }
        if (e instanceof HardwareDetectError) {
          log.error('수동 보정에 필요한 사양 조회 실패', e);
          return fail('HARDWARE_DETECT_FAILED', e.message);
        }
        log.error('수동 보정을 저장하지 못했습니다', e);
        return fail('INTERNAL_ERROR', '수동 보정을 저장하지 못했습니다');
      }
    },

    async getConsent(): Promise<IpcResult<{ granted: boolean | null }>> {
      if (detector === null) {
        return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      }
      try {
        return ok({ granted: detector.getConsent() });
      } catch (e) {
        log.error('하드웨어 수집 동의를 읽지 못했습니다', e);
        return fail('INTERNAL_ERROR', '동의 여부를 불러오지 못했습니다');
      }
    },

    async setConsent(raw: unknown): Promise<IpcResult<null>> {
      const input = HardwareConsentInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (detector === null) {
        return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      }
      try {
        detector.setConsent(input.data.granted);
        return ok(null);
      } catch (e) {
        log.error('하드웨어 수집 동의를 저장하지 못했습니다', e);
        return fail('INTERNAL_ERROR', '동의 여부를 저장하지 못했습니다');
      }
    },

    /** 앱 시작 때 부른다. 기다리지 않고 시작하며 실패는 로그만 남긴다. */
    detectInBackground(): void {
      void runInBackground();
    },
  };
}
