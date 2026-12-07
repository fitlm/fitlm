import { useEffect, useState } from 'react';
import type { TestRunId, TestRunResult } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 챗봇 밖에서 설치 모델을 바로 테스트하고(F1-6), 지난 테스트 기록을 본다(F1-7)
export function useTests() {
  const [runs, setRuns] = useState<TestRunResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  async function load() {
    const res = await window.fitlm.test.listRuns();
    if (res.ok) setRuns(res.data.items);
    else setError(errorMessage(res.code));
  }

  useEffect(() => {
    void (async () => await load())();
  }, []);

  // 시작되면 runId. 진행은 비교 카드(useTestRun)가 따로 읽는다
  async function run(
    modelTags: string[],
    purpose: string,
  ): Promise<TestRunId | null> {
    setError(null);
    setStarting(true);
    const res = await window.fitlm.test.run({ modelTags, purpose });
    setStarting(false);
    if (!res.ok) {
      setError(errorMessage(res.code));
      return null;
    }
    await load();
    return res.data.runId;
  }

  async function cancel(runId: TestRunId) {
    const res = await window.fitlm.test.cancel({ runId });
    if (!res.ok) setError(errorMessage(res.code));
    await load();
  }

  return { runs, error, starting, run, cancel, reload: load };
}
