// 후보 넓히기(F1-3) 모델을 Hugging Face에서 찾다 실패했을 때의 IPC 오류.
// electron을 import하지 않아 핸들러 테스트에서 쓸 수 있다.
import { HfSearchError } from '../adapters/hf-search';
import type { IpcResult } from '../../shared/ipc';
import { fail } from './result';

// HfSearchError가 아니면 null(호출한 쪽이 처리한다)
export function hfFailure(e: unknown): IpcResult<never> | null {
  if (!(e instanceof HfSearchError)) return null;
  return e.status === 429
    ? fail(
        'UPSTREAM_RATE_LIMITED',
        'Hugging Face 요청이 많아 잠시 후 다시 시도해 주세요',
      )
    : fail('NETWORK_UNAVAILABLE', 'Hugging Face에 연결하지 못했습니다');
}
