const GIB = 1024 ** 3;

// 용량은 GiB(1024³) 기준으로 보여 준다 (기능명세서 4장 F3-4 화면)
export function formatGiB(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

// 문맥 길이 32768 → 32K
export function formatContext(tokens: number): string {
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}K` : String(tokens);
}
