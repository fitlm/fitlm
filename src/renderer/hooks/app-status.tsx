import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { GeminiStatus, OllamaStatus } from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 헤더 상태 칩과 설정 화면이 같은 상태를 보도록 한 곳에 둔다 (F1-5 · F1-9)
type AppStatus = {
  gemini: GeminiStatus | null;
  ollama: OllamaStatus | null;
  // 상태 조회 자체가 실패했을 때의 문구
  geminiError: string | null;
  ollamaError: string | null;
  ollamaChecking: boolean;
  refreshGemini: () => Promise<void>;
  refreshOllama: () => Promise<void>;
  openOllamaDownload: () => Promise<void>;
};

const AppStatusContext = createContext<AppStatus | null>(null);

export function AppStatusProvider({ children }: { children: ReactNode }) {
  const [gemini, setGemini] = useState<GeminiStatus | null>(null);
  const [geminiError, setGeminiError] = useState<string | null>(null);
  const [ollama, setOllama] = useState<OllamaStatus | null>(null);
  const [ollamaError, setOllamaError] = useState<string | null>(null);
  const [ollamaChecking, setOllamaChecking] = useState(false);

  async function refreshGemini() {
    const res = await window.fitlm.gemini.status();
    if (res.ok) {
      setGemini(res.data);
      setGeminiError(null);
    } else {
      setGeminiError(errorMessage(res.code));
    }
  }

  async function loadOllama() {
    const res = await window.fitlm.ollama.status();
    if (res.ok) {
      setOllama(res.data);
      setOllamaError(null);
    } else {
      setOllamaError(errorMessage(res.code));
    }
  }

  // "다시 확인" 버튼용. 처음 불러올 때와 창 포커스 때는 버튼 상태를 바꾸지 않는다
  async function refreshOllama() {
    setOllamaChecking(true);
    try {
      await loadOllama();
    } finally {
      setOllamaChecking(false);
    }
  }

  // 다운로드 페이지 주소는 Main이 정한다. 렌더러는 URL을 넘기지 않는다 (F1-5)
  async function openOllamaDownload() {
    const res = await window.fitlm.ollama.openDownload();
    if (!res.ok) setOllamaError(errorMessage(res.code));
  }

  useEffect(() => {
    // 결과는 IPC 응답이 온 뒤에만 반영된다. effect 안에서 바로 상태를 바꾸지 않는다
    void (async () => {
      const [geminiRes, ollamaRes] = await Promise.all([
        window.fitlm.gemini.status(),
        window.fitlm.ollama.status(),
      ]);
      if (geminiRes.ok) setGemini(geminiRes.data);
      else setGeminiError(errorMessage(geminiRes.code));
      if (ollamaRes.ok) setOllama(ollamaRes.data);
      else setOllamaError(errorMessage(ollamaRes.code));
    })();
    // 사용자가 Ollama를 켜고 돌아왔을 때 바로 반영되도록 창 포커스마다 다시 확인한다
    const onFocus = () => void loadOllama();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  return (
    <AppStatusContext
      value={{
        gemini,
        ollama,
        geminiError,
        ollamaError,
        ollamaChecking,
        refreshGemini,
        refreshOllama,
        openOllamaDownload,
      }}
    >
      {children}
    </AppStatusContext>
  );
}

export function useAppStatus(): AppStatus {
  const value = useContext(AppStatusContext);
  if (!value) throw new Error('AppStatusProvider 안에서만 쓸 수 있습니다');
  return value;
}
