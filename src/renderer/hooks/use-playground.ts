import { useEffect, useState } from 'react';
import type { CompareModelResult, CompareSendChunk } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

export type PlaygroundOutput = {
  text: string;
  // done 조각이 오면 채워진다. 없으면 생성 중이거나 아직 시작 전
  result: CompareModelResult | null;
};

export const PROMPT_MAX_LENGTH = 8000;

// 조각 하나를 compareId → 모델 태그별 답에 이어 붙인다. done 조각에만 result가 있다
export function applyChunk(
  prev: Record<string, Record<string, PlaygroundOutput>>,
  c: CompareSendChunk,
): Record<string, Record<string, PlaygroundOutput>> {
  const outputs = prev[c.compareId] ?? {};
  const before = outputs[c.ollamaTag] ?? { text: '', result: null };
  return {
    ...prev,
    [c.compareId]: {
      ...outputs,
      [c.ollamaTag]: {
        text: before.text + c.text,
        result: c.done ? (c.result ?? null) : before.result,
      },
    },
  };
}

// 고를 수 있는 모델은 Ollama 태그가 있는 설치 모델이다(compare:send 조건)
export function useInstalledTags() {
  const [tags, setTags] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const res = await window.fitlm.installed.list();
      if (res.ok) setTags(res.data.items.flatMap((m) => m.ollamaTag ?? []));
      else setError(errorMessage(res.code));
    })();
  }, []);
  return { tags, error };
}

// F1-10 비교 플레이그라운드. 같은 질문을 두 모델에 순서대로 보내고 조각을 모델별로 모은다.
// 조각은 compareId별로 모아 두고 지금 compareId 것만 보여 준다. send 응답보다 조각이 먼저 와도 잃지 않기 위해서다
export function usePlayground() {
  const [byCompare, setByCompare] = useState<
    Record<string, Record<string, PlaygroundOutput>>
  >({});
  const [run, setRun] = useState<{ compareId: string; tags: string[] } | null>(
    null,
  );
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      window.fitlm.compare.onSendChunk((c) =>
        setByCompare((prev) => applyChunk(prev, c)),
      ),
    [],
  );

  const outputs = run ? (byCompare[run.compareId] ?? {}) : {};
  const running = run !== null && run.tags.some((t) => !outputs[t]?.result);

  async function send(tags: [string, string], prompt: string, system: string) {
    setStarting(true);
    setError(null);
    // 지난 비교의 조각은 더 보여 주지 않으니 버린다
    setByCompare({});
    const res = await window.fitlm.compare.send({
      modelTags: tags,
      prompt: prompt.trim(),
      ...(system.trim() ? { system: system.trim() } : {}),
    });
    setStarting(false);
    if (!res.ok) {
      setRun(null);
      return setError(errorMessage(res.code));
    }
    setRun({ compareId: res.data.compareId, tags });
  }

  async function cancel() {
    if (!run) return;
    const res = await window.fitlm.compare.cancel({ compareId: run.compareId });
    if (!res.ok) setError(errorMessage(res.code));
  }

  return { run, outputs, running, starting, error, send, cancel };
}
