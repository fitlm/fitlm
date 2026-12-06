// gpus:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
// 기준 데이터만 읽으므로 user.db를 열지 못해도 동작한다.
import { z } from 'zod';
import { log } from '../logger';
import type { SeedGpu } from '../seed/gpus';
import { listGpus } from '../services/gpu-catalog';
import type { GpuInfo, IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

// 이름 검색어로는 충분히 길다. 렌더러가 터무니없이 긴 문자열을 보내도 검색을 돌리지 않는다.
export const GPU_QUERY_MAX_LENGTH = 100;

export const GpuListInputSchema = z
  .strictObject({
    q: z.string().trim().max(GPU_QUERY_MAX_LENGTH).optional(),
  })
  .optional()
  .transform((input) => input ?? {});

export function createGpusHandlers(loadGpus: () => SeedGpu[]) {
  return {
    async list(raw: unknown): Promise<IpcResult<{ items: GpuInfo[] }>> {
      const input = GpuListInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      try {
        return ok(listGpus(loadGpus(), input.data));
      } catch (e) {
        // 기준 데이터 검증 실패. 빌드에 포함된 JSON이 잘못된 경우라 시드 테스트로 막아야 한다.
        log.error('GPU 목록 조회 실패', e);
        return fail('INTERNAL_ERROR', 'GPU 목록을 불러오지 못했습니다');
      }
    },
  };
}
