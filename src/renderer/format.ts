import type { InstalledPullProgress } from '../shared/ipc';

const GIB = 1024 ** 3;

// 용량은 GiB(1024³) 기준으로 보여 준다 (기능명세서 4장 F3-4 화면)
export function formatGiB(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

// 문맥 길이 32768 → 32K
export function formatContext(tokens: number): string {
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}K` : String(tokens);
}

// 받기 진행률(%). Ollama의 마지막 줄(success)에는 바이트가 없어, 끝났는데 0%로 보이지 않게 100으로 본다
export function pullPercent(p: InstalledPullProgress): number {
  if (p.status === 'success') return 100;
  return p.totalBytes && p.completedBytes !== undefined
    ? Math.round((p.completedBytes / p.totalBytes) * 100)
    : 0;
}
