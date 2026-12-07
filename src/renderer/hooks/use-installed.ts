import { useEffect, useState } from 'react';
import type {
  InstalledCreateRequest,
  InstalledModel,
  InstalledPullProgress,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

const PULL_ENDED = new Set(['success', 'cancelled', 'failed']);

// 설치 모델 목록(F4-1)과 받는 중인 모델(F4-4)
export function useInstalled() {
  const [items, setItems] = useState<InstalledModel[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 받기 진행률. 끝난 받기는 목록에서 뺀다
  const [pulls, setPulls] = useState<Record<string, InstalledPullProgress>>({});

  // 상태는 IPC 응답이 온 뒤에만 바꾼다. effect에서 바로 불러도 된다
  async function load() {
    const res = await window.fitlm.installed.scan();
    if (res.ok) {
      setItems(res.data.items);
      setError(null);
      return;
    }
    setError(errorMessage(res.code));
    // Ollama가 꺼져 있어도 지난번에 저장한 목록은 보여 준다
    const saved = await window.fitlm.installed.list();
    if (saved.ok) setItems(saved.data.items);
  }

  // "다시 확인" 버튼
  async function scan() {
    setScanning(true);
    try {
      await load();
    } finally {
      setScanning(false);
    }
  }

  useEffect(() => {
    void (async () => await load())();
    return window.fitlm.installed.onPullProgress((p) => {
      setPulls((prev) => {
        const next = { ...prev, [p.jobId]: p };
        if (PULL_ENDED.has(p.status)) delete next[p.jobId];
        return next;
      });
      if (p.status === 'failed') setError(errorMessage(p.code ?? ''));
      if (p.status === 'success') void load();
    });
  }, []);

  async function cancel(jobId: string) {
    const res = await window.fitlm.installed.cancel({ jobId });
    if (!res.ok) setError(errorMessage(res.code));
  }

  // 직접 받은 GGUF 등록(F4-2). 취소하면 null
  async function selectFile(): Promise<string | null> {
    const res = await window.fitlm.installed.selectFile();
    if (!res.ok) {
      setError(errorMessage(res.code));
      return null;
    }
    return res.data?.filePath ?? null;
  }

  // 등록되면 true. 목록에 바로 넣는다
  async function register(input: InstalledCreateRequest): Promise<boolean> {
    const res = await window.fitlm.installed.create(input);
    if (!res.ok) {
      setError(errorMessage(res.code));
      return false;
    }
    setError(null);
    setItems((prev) => [...(prev ?? []), res.data]);
    return true;
  }

  return {
    items,
    scanning,
    error,
    pulls: Object.values(pulls),
    scan,
    cancel,
    selectFile,
    register,
  };
}
