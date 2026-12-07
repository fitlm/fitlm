import { useEffect, useState } from 'react';
import type {
  ChatCompareStep,
  ChatSessionId,
  InstalledPullProgress,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

export type CompareJob = {
  jobId: string;
  sessionId: ChatSessionId;
  tags: string[];
  // 첫 단계 이벤트가 오기 전이면 null
  step: ChatCompareStep | null;
};

const END_NOTICE: Partial<Record<ChatCompareStep, string>> = {
  failed:
    '비교를 끝내지 못했어요. Ollama가 켜져 있는지 확인하고 다시 시도해 주세요.',
  cancelled: '비교를 멈췄어요. 이미 받은 모델은 남아 있어요.',
};

// F5-3 비교(받기 → 테스트) 진행. 카드가 생기거나 끝나면 onChanged로 세션을 다시 읽게 한다
export function useCompare(onChanged: (sessionId: ChatSessionId) => void) {
  const [job, setJob] = useState<CompareJob | null>(null);
  const [pulls, setPulls] = useState<Record<string, InstalledPullProgress>>({});
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const offCompare = window.fitlm.chat.onCompareProgress((p) => {
      const ended =
        p.step === 'done' || p.step === 'failed' || p.step === 'cancelled';
      setJob((j) =>
        j?.jobId !== p.jobId ? j : ended ? null : { ...j, step: p.step },
      );
      if (ended) setNotice(END_NOTICE[p.step] ?? null);
      // test 단계부터 비교 카드가 대화에 들어온다
      if (p.step !== 'pull') onChanged(p.sessionId);
    });
    const offPull = window.fitlm.installed.onPullProgress((p) =>
      setPulls((prev) => ({ ...prev, [p.ollamaTag]: p })),
    );
    return () => {
      offCompare();
      offPull();
    };
  }, [onChanged]);

  async function start(sessionId: ChatSessionId, tags: string[]) {
    setNotice(null);
    const res = await window.fitlm.chat.startCompare({
      sessionId,
      ollamaTags: tags,
    });
    if (!res.ok) return setNotice(errorMessage(res.code));
    setJob({ jobId: res.data.jobId, sessionId, tags, step: null });
  }

  async function cancel() {
    if (!job) return;
    const res = await window.fitlm.chat.cancelCompare({ jobId: job.jobId });
    if (!res.ok) setNotice(errorMessage(res.code));
  }

  return { job, pulls, notice, start, cancel };
}
