import { useEffect, useState } from 'react';
import type {
  TestRunId,
  TestRunProgress,
  TestRunResult,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// F1-7 테스트 결과. 실행 중이면 진행 이벤트가 올 때마다 다시 읽는다
export function useTestRun(runId: TestRunId) {
  const [result, setResult] = useState<TestRunResult | null>(null);
  const [progress, setProgress] = useState<Record<string, TestRunProgress>>({});
  const [error, setError] = useState<string | null>(null);
  const running = result ? result.status === 'running' : error === null;

  useEffect(() => {
    let alive = true;
    async function load() {
      const res = await window.fitlm.test.getResult({ runId });
      if (!alive) return;
      if (res.ok) setResult(res.data);
      else setError(errorMessage(res.code));
    }
    void load();
    if (!running) return;
    const off = window.fitlm.test.onRunProgress((p) => {
      if (p.runId !== runId) return;
      setProgress((prev) => ({ ...prev, [p.ollamaTag]: p }));
      void load();
    });
    // 마지막 문항 뒤 status가 done으로 바뀌는 데는 이벤트가 없어 실행 중일 때만 2초마다 확인한다
    const timer = setInterval(() => void load(), 2000);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [runId, running]);

  return { result, progress, error };
}
