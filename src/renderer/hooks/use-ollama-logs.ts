import { useEffect, useState } from 'react';
import type { OllamaLogSource } from '../../shared/ipc';
import { appendLogText } from '../components/dashboard/logs';
import { errorMessage } from '../error-messages';

const POLL_MS = 2000;
// shortcut: 화면에는 최근 5,000줄만 둔다. 오래 켜 둔 탭이 메모리를 계속 먹지 않게. 더 필요하면 가상 스크롤로 바꾼다
const MAX_LINES = 5000;

// F6-4 Ollama 로그 꼬리 보기. 이 훅을 쓰는 탭이 열려 있는 동안만 2초마다 읽는다
export function useOllamaLogs() {
  const [lines, setLines] = useState<string[]>([]);
  const [where, setWhere] = useState<{
    source: OllamaLogSource;
    path: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 화면은 해석하지 않고 받은 nextOffset을 그대로 다음 요청에 넘긴다
    let fromOffset: string | undefined;

    async function poll() {
      const res = await window.fitlm.ollama.logs(
        fromOffset === undefined ? undefined : { fromOffset },
      );
      if (stopped) return;
      if (res.ok) {
        const { text, reset, nextOffset, source, path } = res.data;
        fromOffset = nextOffset;
        setLines((prev) => appendLogText(prev, text, reset, MAX_LINES));
        setWhere({ source, path });
        setError(null);
      } else {
        // LOG_UNAVAILABLE 메시지에는 OS별 안내(리눅스 그룹 추가 등)가 들어 있어 그대로 보여 준다
        setError(
          res.code === 'LOG_UNAVAILABLE' ? res.message : errorMessage(res.code),
        );
      }
      // 앞 요청이 끝난 뒤에 다음 요청을 잡아 겹치지 않게 한다
      timer = setTimeout(() => void poll(), POLL_MS);
    }

    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  return { lines, where, error };
}
