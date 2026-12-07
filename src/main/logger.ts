import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

type Level = 'info' | 'warn' | 'error';

let logFile: string | null = null;
let echoToConsole = false;

// Electron 의존 없이 테스트할 수 있도록 로그 폴더는 main.ts에서 넘겨받는다.
export function initLogger(options: { dir: string; echo: boolean }) {
  logFile = path.join(options.dir, 'main.log');
  echoToConsole = options.echo;
}

function format(level: Level, message: string, error?: unknown) {
  const detail =
    error instanceof Error
      ? ` ${error.name}: ${error.message}`
      : error === undefined
        ? ''
        : ` ${String(error)}`;
  return `${new Date().toISOString()} [${level}] ${message}${detail}\n`;
}

async function write(level: Level, message: string, error?: unknown) {
  const line = format(level, message, error);
  if (echoToConsole) process.stderr.write(line);
  if (!logFile) return;
  try {
    await mkdir(path.dirname(logFile), { recursive: true });
    await appendFile(logFile, line, 'utf8');
  } catch {
    // 로그 기록 실패로 앱 동작을 막지 않는다.
  }
}

export const log = {
  info: (message: string) => void write('info', message),
  warn: (message: string, error?: unknown) =>
    void write('warn', message, error),
  error: (message: string, error?: unknown) =>
    void write('error', message, error),
};
