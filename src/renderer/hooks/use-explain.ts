import { useEffect, useState } from 'react';
import type { ExplanationResponse, RecommendationId } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// F1-4 추천 이유. 생성 중 토큰은 text에 쌓이고, 끝나면 응답의 전체 설명으로 바꾼다
export function useExplain(recommendationId: RecommendationId) {
  const [text, setText] = useState('');
  const [source, setSource] = useState<ExplanationResponse['source'] | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      window.fitlm.recommend.onExplainChunk((chunk) => {
        if (chunk.recommendationId === recommendationId)
          setText((t) => t + chunk.text);
      }),
    [recommendationId],
  );

  async function explain() {
    setText('');
    setSource(null);
    setError(null);
    setLoading(true);
    const res = await window.fitlm.recommend.explain({ recommendationId });
    // template이면 스트리밍으로 받은 글 대신 응답의 설명을 보여 준다(shared/ipc.ts)
    if (res.ok) {
      setText(res.data.explanation);
      setSource(res.data.source);
    } else setError(errorMessage(res.code));
    setLoading(false);
  }

  async function cancel() {
    await window.fitlm.recommend.cancelExplain({ recommendationId });
  }

  return { text, source, loading, error, explain, cancel };
}
