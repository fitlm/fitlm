import { useEffect, useState } from 'react';
import type {
  CompatibilityResponse,
  InstalledPullProgress,
  ModelDetail,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 판정 표에 보여 줄 문맥 길이. 모델 최대치를 넘는 값은 뺀다
const CONTEXTS = [4096, 8192, 32768, 131072];

export function contextsFor(maxContext: number): number[] {
  const fit = CONTEXTS.filter((c) => c <= maxContext);
  return fit.length > 0 ? fit : [maxContext];
}

// 양자화×문맥 길이 실행 가능 판정 (F3-4)
export function useCompat(model: ModelDetail) {
  const [data, setData] = useState<CompatibilityResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await window.fitlm.compat.estimate({
        modelId: model.id,
        quantizations: model.variants.map((v) => v.quantization),
        contextLengths: contextsFor(model.maxContext),
      });
      if (!alive) return;
      if (res.ok) {
        setData(res.data);
        setError(null);
      } else {
        setData(null);
        // 저장된 PC 사양이 없을 때도 VALIDATION_ERROR가 온다(shared/ipc.ts compat.estimate)
        setError(
          res.code === 'VALIDATION_ERROR'
            ? '판정하려면 설정 > 내 PC에서 사양을 먼저 확인해 주세요.'
            : errorMessage(res.code),
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [model]);

  return { data, error };
}

// 모델 받기 (F4-4). 챗봇 비교 등 다른 곳에서 시작한 받기도 태그별로 진행률을 보여 준다
export function useInstall() {
  const [progress, setProgress] = useState<
    Record<string, InstalledPullProgress>
  >({});
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      window.fitlm.installed.onPullProgress((p) =>
        setProgress((prev) => ({ ...prev, [p.ollamaTag]: p })),
      ),
    [],
  );

  async function pull(ollamaTag: string) {
    setError(null);
    const res = await window.fitlm.installed.pull({ ollamaTag });
    if (!res.ok) setError(errorMessage(res.code));
  }

  async function cancel(jobId: string) {
    const res = await window.fitlm.installed.cancel({ jobId });
    if (!res.ok) setError(errorMessage(res.code));
  }

  return { progress, error, pull, cancel };
}
