import { useEffect, useState } from 'react';
import type {
  CompatibilityEstimate,
  ModelSettingsResponse,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 입력을 멈춘 뒤 이만큼 지나면 메모리 미리 보기를 다시 부른다(키 입력마다 부르지 않게)
const PREVIEW_DELAY_MS = 300;

export type MemoryPreview =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; estimate: CompatibilityEstimate; availableBytes: number }
  // 미리 볼 수 없는 모델이거나 판정에 실패했다. 저장은 막지 않는다(명세 F4-6 "메모리 미리 보기")
  | { state: 'unavailable'; reason: string };

// 모델 실행 설정(F4-6) 읽기·저장
export function useModelSettings(ollamaTag: string) {
  const [data, setData] = useState<ModelSettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await window.fitlm.modelSettings.get({ ollamaTag });
      if (!alive) return;
      if (res.ok) {
        setData(res.data);
        setLoadError(null);
      } else {
        setLoadError(errorMessage(res.code));
      }
    })();
    return () => {
      alive = false;
    };
  }, [ollamaTag]);

  // null이면 기본값으로 되돌린다. 성공하면 true
  async function save(numCtx: number | null): Promise<boolean> {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await window.fitlm.modelSettings.set({
        ollamaTag,
        settings: { numCtx },
      });
      if (res.ok) {
        setData(res.data);
        return true;
      }
      setSaveError(
        res.code === 'OLLAMA_UNAVAILABLE' || res.code === 'OLLAMA_TIMEOUT'
          ? '이 모델의 최대 문맥 길이를 확인하려면 Ollama가 켜져 있어야 해요.'
          : errorMessage(res.code),
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  return { data, loadError, saving, saveError, save };
}

// 고른 문맥 길이의 필요 메모리와 판정(F3-4). numCtx가 null이면 부르지 않는다.
// 결과는 요청 키와 함께 두고, 키가 지금 입력과 다르면 아직 계산 중으로 본다(effect 안에서 바로 상태를 바꾸지 않으려고)
export function useMemoryPreview(
  settings: ModelSettingsResponse | null,
  numCtx: number | null,
): MemoryPreview {
  const [result, setResult] = useState<{
    key: string;
    preview: MemoryPreview;
  } | null>(null);
  const modelId = settings?.modelId ?? null;
  const quantization = settings?.quantization ?? null;
  const key =
    modelId !== null && quantization !== null && numCtx !== null
      ? `${modelId}|${quantization}|${numCtx}`
      : null;

  useEffect(() => {
    if (key === null || modelId === null || quantization === null) return;
    if (numCtx === null) return;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        const res = await window.fitlm.compat.estimate({
          modelId,
          quantizations: [quantization],
          contextLengths: [numCtx],
        });
        if (!alive) return;
        const estimate = res.ok ? res.data.estimates[0] : undefined;
        if (res.ok && estimate) {
          setResult({
            key,
            preview: {
              state: 'ready',
              estimate,
              availableBytes: res.data.availableBytes,
            },
          });
          return;
        }
        // 저장된 PC 사양이 없을 때도 VALIDATION_ERROR가 온다(use-compat.ts와 같음)
        setResult({
          key,
          preview: {
            state: 'unavailable',
            reason:
              !res.ok && res.code === 'VALIDATION_ERROR'
                ? '필요 메모리를 계산하지 못했어요. 설정 > 내 PC에서 사양을 확인했는지 봐 주세요.'
                : `필요 메모리를 계산하지 못했어요. ${errorMessage(res.ok ? '' : res.code)}`,
          },
        });
      })();
    }, PREVIEW_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, modelId, quantization, numCtx]);

  if (!settings || numCtx === null) return { state: 'idle' };
  if (modelId === null || quantization === null) {
    return {
      state: 'unavailable',
      reason:
        '이 모델은 필요 메모리를 미리 볼 수 없어요. 범위 안에서 골라 주세요.',
    };
  }
  return result?.key === key ? result.preview : { state: 'loading' };
}
