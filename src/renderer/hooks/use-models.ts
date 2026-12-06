import { useEffect, useState } from 'react';
import type { ModelDetail, ModelSummary } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 모델 목록(F1-1)과 고른 모델의 상세(F1-2)
export function useModels() {
  const [items, setItems] = useState<ModelSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ModelDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    // shortcut: 목록을 한 번 받아 렌더러에서 거른다(정확히 일치, Main과 같은 규칙). 모델이 수천 개로 늘면 models:list에 필터를 넘긴다
    void (async () => {
      const res = await window.fitlm.models.list();
      if (res.ok) setItems(res.data.items);
      else setListError(errorMessage(res.code));
    })();
  }, []);

  async function select(modelId: string) {
    setSelectedId(modelId);
    setDetailError(null);
    const res = await window.fitlm.models.get({ modelId });
    if (res.ok) setDetail(res.data);
    else setDetailError(errorMessage(res.code));
  }

  // 빠르게 다른 모델을 누르면 늦게 온 이전 응답이 남을 수 있어 id가 맞을 때만 보여 준다
  const selected = detail?.id === selectedId ? detail : null;

  return { items, listError, selectedId, selected, detailError, select };
}
