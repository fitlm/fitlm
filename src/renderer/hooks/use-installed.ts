import { useEffect, useState } from 'react';
import type {
  InstalledCreateRequest,
  InstalledModel,
  InstalledPullProgress,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';
import { formatGiB } from '../format';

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

  // 모델 삭제(F4-5). 설치 모델 탭에서 직접 지우므로 sessionId는 보내지 않는다.
  // 성공하면 화면에 띄울 안내 문구를, 실패하면 null을 돌려준다
  async function remove(ollamaTag: string): Promise<string | null> {
    const res = await window.fitlm.installed.remove({ ollamaTag });
    if (!res.ok) {
      setError(errorMessage(res.code));
      // Main이 설치 기록도 정리했으므로 목록을 맞춘다
      if (res.code === 'INSTALLED_NOT_FOUND') await load();
      return null;
    }
    setError(null);
    setItems((prev) => prev?.filter((m) => m.ollamaTag !== ollamaTag) ?? null);
    return removedNotice(res.data.ollamaTag, res.data.freedBytes);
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
    remove,
  };
}

// freedBytes가 0이면 같은 파일을 쓰는 다른 이름이 남아 디스크는 그대로다(shared/ipc.ts)
export function removedNotice(ollamaTag: string, freedBytes: number): string {
  return freedBytes > 0
    ? `${ollamaTag}을(를) 지웠어요. ${formatGiB(freedBytes)}를 비웠어요.`
    : `${ollamaTag}을(를) 지웠어요. 같은 파일을 쓰는 다른 모델이 있어 디스크 공간은 그대로예요.`;
}
