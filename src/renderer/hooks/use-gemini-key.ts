import { useState } from 'react';
import { errorMessage } from '../error-messages';
import { useAppStatus } from './app-status';

export const API_KEY_MAX_LENGTH = 512;

// Gemini 키 저장·삭제 (F1-9). 키 원문은 Main으로 넘기기만 하고 렌더러 상태에 남기지 않는다
export function useGeminiKey() {
  const { refreshGemini } = useAppStatus();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(apiKey: string): Promise<boolean> {
    const key = apiKey.trim();
    if (!key || key.length > API_KEY_MAX_LENGTH) {
      setError(errorMessage('VALIDATION_ERROR'));
      return false;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await window.fitlm.gemini.setKey({ apiKey: key });
      if (!res.ok) {
        setError(errorMessage(res.code));
        return false;
      }
      await refreshGemini();
      return true;
    } finally {
      setSaving(false);
    }
  }

  async function clear() {
    setError(null);
    const res = await window.fitlm.gemini.clearKey();
    if (!res.ok) {
      setError(errorMessage(res.code));
      return;
    }
    await refreshGemini();
  }

  return { saving, error, save, clear };
}
