import { useEffect, useState } from 'react';
import type {
  ResourceSample,
  UsageRange,
  UsageResponse,
} from '../../shared/ipc';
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

// 요약 카드 숫자. 화면을 열 때 한 번 읽는다. 못 읽은 값은 null(화면은 "–")
export function useDashboardCounts() {
  const [counts, setCounts] = useState<{
    installed: number | null;
    sessions: number | null;
    doneTests: number | null;
  }>({ installed: null, sessions: null, doneTests: null });

  useEffect(() => {
    void (async () => {
      const [installed, sessions, runs] = await Promise.all([
        window.fitlm.installed.list(),
        window.fitlm.chat.listSessions(),
        window.fitlm.test.listRuns(),
      ]);
      setCounts({
        installed: installed.ok ? installed.data.items.length : null,
        sessions: sessions.ok ? sessions.data.items.length : null,
        doneTests: runs.ok
          ? runs.data.items.filter((r) => r.status === 'done').length
          : null,
      });
    })();
  }, []);

  return counts;
}

// F6-3 추론 사용량. 기간을 바꿀 때마다 다시 읽는다
export function useUsage(range: UsageRange) {
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    void (async () => {
      const res = await window.fitlm.dashboard.usage({ range });
      // 기간을 빠르게 바꾸면 늦게 온 이전 응답을 버린다
      if (stale) return;
      setUsage(res.ok ? res.data : null);
      setError(res.ok ? null : errorMessage(res.code));
    })();
    return () => {
      stale = true;
    };
  }, [range]);

  return { usage: usage?.range === range ? usage : null, error };
}
