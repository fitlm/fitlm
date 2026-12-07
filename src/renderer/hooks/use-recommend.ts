import { useState } from 'react';
import type { RecommendationResponse } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 상담 없이 용도·언어만으로 바로 추천받는다(F1-3). 키가 없으면 Main이 규칙으로 추천한다
export function useRecommend() {
  const [result, setResult] = useState<RecommendationResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(purpose: string, language?: string) {
    setBusy(true);
    setError(null);
    const res = await window.fitlm.recommend.create({ purpose, language });
    setBusy(false);
    if (res.ok) return setResult(res.data);
    setError(
      // 저장된 PC 사양이 없을 때도 VALIDATION_ERROR가 온다(chat.recommend와 같다)
      res.code === 'VALIDATION_ERROR'
        ? 'PC 사양을 아직 확인하지 못했어요. 설정 > 내 PC에서 "다시 감지"를 눌러 주세요.'
        : errorMessage(res.code),
    );
  }

  return { result, busy, error, create };
}
