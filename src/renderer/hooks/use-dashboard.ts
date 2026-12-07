import { useEffect, useState } from 'react';
import type { ResourceSample } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// Main이 들고 있는 버퍼와 같은 길이(최근 30분)만 화면에 남긴다
const WINDOW_MS = 30 * 60 * 1000;

// F6-1 자원 사용률. 화면에 있는 동안만 2초마다 받고, 떠나면 Main을 5초 수집으로 돌려 놓는다
export function useDashboard() {
  const [samples, setSamples] = useState<ResourceSample[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unloading, setUnloading] = useState<string | null>(null);
  const [unloadError, setUnloadError] = useState<string | null>(null);

  useEffect(() => {
    const off = window.fitlm.dashboard.onMetrics((sample) => {
      const since = Date.parse(sample.at) - WINDOW_MS;
      setSamples((prev) => [
        ...prev.filter((s) => Date.parse(s.at) >= since),
        sample,
      ]);
    });
    void (async () => {
      const res = await window.fitlm.dashboard.start();
      if (res.ok) setSamples(res.data.samples);
      else setError(errorMessage(res.code));
    })();
    return () => {
      off();
      void window.fitlm.dashboard.stop();
    };
  }, []);

  // 메모리에서 내리기(F6-2). 목록은 다음 측정(2초 안)에 맞춰진다
  async function unload(ollamaTag: string) {
    setUnloading(ollamaTag);
    const res = await window.fitlm.ollama.unload({ ollamaTag });
    setUnloadError(res.ok ? null : errorMessage(res.code));
    setUnloading(null);
  }

  return {
    samples,
    latest: samples.at(-1) ?? null,
    error,
    unloading,
    unloadError,
    unload,
  };
}
