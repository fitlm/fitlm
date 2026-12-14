export type LogLevel = 'error' | 'warn' | 'info';

// Ollama 서버 로그(slog의 level=)는 그 값을 따르고, 레벨이 없는 llama.cpp·CUDA 출력은 낱말로 본다
export function logLevel(line: string): LogLevel {
  const slog = /\blevel=(\w+)/.exec(line)?.[1]?.toUpperCase();
  if (slog)
    return slog === 'ERROR' ? 'error' : slog === 'WARN' ? 'warn' : 'info';
  if (/\berror\b|\bfailed\b|\bpanic\b/i.test(line)) return 'error';
  if (/\bwarn(ing)?\b/i.test(line)) return 'warn';
  return 'info';
}

// 모델이 메모리 부족으로 뜨지 못했을 때 로그에 남는 문구(F6-4)
const OOM =
  /out of memory|cudaMalloc failed|failed to allocate|insufficient memory/i;

export function hasOutOfMemory(lines: string[]): boolean {
  return lines.some((l) => OOM.test(l));
}

export type LevelFilter = 'all' | 'warn' | 'error';

export function matchesFilter(
  line: string,
  filter: LevelFilter,
  query: string,
): boolean {
  const level = logLevel(line);
  if (filter === 'error' && level !== 'error') return false;
  if (filter === 'warn' && level === 'info') return false;
  return !query || line.toLowerCase().includes(query.toLowerCase());
}

// 받은 text(끝난 줄만, 끝에 줄바꿈)를 줄 배열로 나눈다. reset이면 앞 내용을 버린다
export function appendLogText(
  prev: string[],
  text: string,
  reset: boolean,
  maxLines: number,
): string[] {
  const added = text.split(/\r?\n/).filter((l) => l !== '');
  const next = reset ? added : [...prev, ...added];
  return next.length > maxLines ? next.slice(-maxLines) : next;
}
