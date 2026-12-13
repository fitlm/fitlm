import { useEffect, useState } from 'react';
import type { ModelCard, ModelId } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// F1-11 모델 카드. 네트워크가 필요해 상세(F1-2)와 따로, 카드 탭을 열 때 읽는다
export function useModelCard(modelId: ModelId) {
  const [card, setCard] = useState<ModelCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    void (async () => {
      const res = await window.fitlm.models.getCard({ modelId });
      // 다른 모델을 빠르게 고르면 늦게 온 이전 응답을 버린다
      if (stale) return;
      setCard(res.ok ? res.data : null);
      setError(res.ok ? null : errorMessage(res.code));
    })();
    return () => {
      stale = true;
    };
  }, [modelId, attempt]);

  return {
    card: card?.modelId === modelId ? card : null,
    error,
    retry: () => {
      setError(null);
      setAttempt((n) => n + 1);
    },
  };
}
