// F6-4 Ollama 서버 로그 읽기. 읽기만 하고 로그를 지우거나 고치지 않는다.
// macOS·Windows는 Ollama 앱이 남기는 server.log를, Linux는 systemd 저널을 읽는다.
import { execFile } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { OllamaLogs } from '../../shared/ipc';

/** 처음 열거나 처음부터 다시 읽을 때 돌려주는 줄 수(기능명세 F6-4) */
export const OLLAMA_LOG_TAIL_LINES = 500;

// 줄이 아주 길어도 한 번에 이 이상은 읽지 않는다. 2초마다 부르므로 화면이 버벅이지 않게 한다.
export const OLLAMA_LOG_MAX_READ_BYTES = 1024 * 1024;

const JOURNAL_TIMEOUT_MS = 5_000;
const JOURNAL_MAX_BUFFER = 8 * 1024 * 1024;
// --after-cursor로 이어 읽을 때도 한 번에 너무 많이 가져오지 않는다.
const JOURNAL_MAX_LINES = 2_000;
const JOURNAL_UNIT = 'ollama';

const SERVE_HINT =
  '터미널에서 `ollama serve`로 실행했다면 그 터미널에 로그가 나옵니다.';
const JOURNAL_PERMISSION_HINT =
  '시스템 로그를 읽을 권한이 없습니다. 터미널에서 `sudo usermod -aG systemd-journal $USER`를 실행하고 다시 로그인하면 볼 수 있습니다.';

export class OllamaLogUnavailableError extends Error {
  readonly code = 'LOG_UNAVAILABLE';

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OllamaLogUnavailableError';
  }
}

// ino는 Windows에서 64비트 파일 ID라 number로는 정밀도를 잃어 문자열로 둔다.
export type LogFileStat = { ino: string; size: number };

export type ExecResult = { stdout: string; stderr: string };

export type OllamaLogReaderDeps = {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  homedir: () => string;
  // 없거나 읽을 수 없으면 던진다.
  statFile: (filePath: string) => Promise<LogFileStat>;
  readRange: (filePath: string, start: number, end: number) => Promise<Buffer>;
  // 0이 아닌 종료 코드도 던지지 않고 결과를 돌려준다. 실행할 수 없으면(ENOENT 등) 던진다.
  execFile: (file: string, args: string[]) => Promise<ExecResult>;
};

// ---------------------------------------------------------------------------
// 위치
// ---------------------------------------------------------------------------

/** OS별 server.log 경로. Linux는 저널을 쓰므로 null */
export function ollamaLogFilePath(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string,
): string | null {
  if (platform === 'darwin') {
    return path.posix.join(home, '.ollama', 'logs', 'server.log');
  }
  if (platform === 'win32') {
    const localAppData =
      env.LOCALAPPDATA ?? path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(localAppData, 'Ollama', 'server.log');
  }
  return null;
}

// ---------------------------------------------------------------------------
// 이어 읽기 위치. 렌더러는 해석하지 않고 받은 그대로 돌려준다.
// 파일: f:{inode}:{바이트 위치}, 저널: j:{커서}
// ---------------------------------------------------------------------------

type FileOffset = { ino: string; position: number };

function encodeFileOffset(offset: FileOffset): string {
  return `f:${offset.ino}:${offset.position}`;
}

function decodeFileOffset(raw: string | undefined): FileOffset | null {
  const match =
    raw === undefined ? null : /^f:(\d{1,40}):(\d{1,16})$/.exec(raw);
  if (!match) return null;
  const position = Number(match[2]);
  return match[1] !== undefined && Number.isSafeInteger(position)
    ? { ino: match[1], position }
    : null;
}

function decodeJournalCursor(raw: string | undefined): string | null {
  if (raw === undefined || !raw.startsWith('j:')) return null;
  const cursor = raw.slice(2);
  // journald 커서는 `s=…;i=…;b=…` 형식의 출력 가능한 문자열이다.
  return /^[\x21-\x7e]+$/.test(cursor) ? cursor : null;
}

// ---------------------------------------------------------------------------
// 파일
// ---------------------------------------------------------------------------

const NEWLINE = 0x0a;

// 끝에서부터 거꾸로 읽어 마지막 lines줄이 시작하는 위치를 찾는다.
async function findTailStart(
  deps: OllamaLogReaderDeps,
  filePath: string,
  end: number,
  lines: number,
): Promise<number> {
  const floor = Math.max(0, end - OLLAMA_LOG_MAX_READ_BYTES);
  const chunk = await deps.readRange(filePath, floor, end);
  // 마지막 바이트가 줄바꿈이면 그 줄은 이미 끝난 줄이라 세지 않는다.
  let index = chunk.length - 1;
  if (chunk[index] === NEWLINE) index -= 1;
  let seen = 0;
  for (; index >= 0; index -= 1) {
    if (chunk[index] === NEWLINE) {
      seen += 1;
      if (seen === lines) return floor + index + 1;
    }
  }
  if (floor === 0) return 0;
  // 한도에 걸려 잘렸으면 첫 줄은 중간부터라 다음 줄부터 보여 준다.
  const firstNewline = chunk.indexOf(NEWLINE);
  return firstNewline === -1 ? end : floor + firstNewline + 1;
}

// 끝나지 않은 마지막 줄(쓰는 중)은 다음에 읽는다. UTF-8 글자가 둘로 나뉘지도 않는다.
function completeLines(buffer: Buffer): Buffer {
  const lastNewline = buffer.lastIndexOf(NEWLINE);
  return buffer.subarray(0, lastNewline + 1);
}

async function readLogFile(
  deps: OllamaLogReaderDeps,
  filePath: string,
  fromOffset: string | undefined,
): Promise<OllamaLogs> {
  let info: LogFileStat;
  try {
    info = await deps.statFile(filePath);
  } catch (e) {
    throw new OllamaLogUnavailableError(
      `Ollama 로그 파일을 찾지 못했습니다(${filePath}). Ollama 앱을 한 번 실행하면 생깁니다. ${SERVE_HINT}`,
      { cause: e },
    );
  }

  const previous = decodeFileOffset(fromOffset);
  // 같은 파일이 이어서 자랐을 때만 이어 읽는다. Ollama는 시작할 때 server.log를
  // server-1.log로 돌리므로 inode가 바뀌거나 크기가 줄면 처음부터 다시 보여 준다.
  const canContinue =
    previous !== null &&
    previous.ino === info.ino &&
    previous.position <= info.size &&
    info.size - previous.position <= OLLAMA_LOG_MAX_READ_BYTES;

  try {
    if (canContinue && previous) {
      const appended = completeLines(
        await deps.readRange(filePath, previous.position, info.size),
      );
      return {
        source: 'file',
        path: filePath,
        text: appended.toString('utf8'),
        nextOffset: encodeFileOffset({
          ino: info.ino,
          position: previous.position + appended.length,
        }),
        reset: false,
      };
    }

    const start = await findTailStart(
      deps,
      filePath,
      info.size,
      OLLAMA_LOG_TAIL_LINES,
    );
    const tail = completeLines(
      await deps.readRange(filePath, start, info.size),
    );
    return {
      source: 'file',
      path: filePath,
      text: tail.toString('utf8'),
      nextOffset: encodeFileOffset({
        ino: info.ino,
        position: start + tail.length,
      }),
      // 처음 여는 것은 비울 내용이 없으니 reset이 아니다.
      reset: fromOffset !== undefined,
    };
  } catch (e) {
    throw new OllamaLogUnavailableError(
      `Ollama 로그 파일을 읽지 못했습니다(${filePath}).`,
      { cause: e },
    );
  }
}

// ---------------------------------------------------------------------------
// Linux 저널
// ---------------------------------------------------------------------------

const CURSOR_LINE = /^-- cursor: (.+)$/;

// journalctl이 권한 때문에 시스템 저널을 못 열었을 때 stderr에 남기는 문구
const PERMISSION_PATTERNS = [
  /insufficient permissions/i,
  /not seeing messages from other users and the system/i,
  /permission denied/i,
];

function parseJournalOutput(stdout: string): {
  text: string;
  cursor: string | null;
} {
  const lines = stdout.split('\n');
  let cursor: string | null = null;
  const body: string[] = [];
  for (const line of lines) {
    const match = CURSOR_LINE.exec(line);
    if (match) {
      cursor = match[1]?.trim() ?? null;
    } else if (line !== '-- No entries --') {
      body.push(line);
    }
  }
  const text = body.join('\n').replace(/\n+$/, '');
  return { text: text.length > 0 ? `${text}\n` : '', cursor };
}

async function runJournal(
  deps: OllamaLogReaderDeps,
  cursor: string | null,
): Promise<ExecResult> {
  const args = [
    '-u',
    JOURNAL_UNIT,
    '--no-pager',
    '--show-cursor',
    '-o',
    'short-iso',
    '-n',
    String(cursor ? JOURNAL_MAX_LINES : OLLAMA_LOG_TAIL_LINES),
  ];
  // 커서는 인자 하나로 넘겨 셸을 거치지 않는다.
  if (cursor) args.push(`--after-cursor=${cursor}`);
  try {
    return await deps.execFile('journalctl', args);
  } catch (e) {
    throw new OllamaLogUnavailableError(
      `journalctl을 실행하지 못했습니다. ${SERVE_HINT}`,
      { cause: e },
    );
  }
}

async function readJournal(
  deps: OllamaLogReaderDeps,
  fromOffset: string | undefined,
): Promise<OllamaLogs> {
  const previous = decodeJournalCursor(fromOffset);
  let result = await runJournal(deps, previous);
  let reset = false;
  // 저널이 정리돼 커서가 사라졌으면 journalctl이 실패한다. 처음부터 다시 읽는다.
  if (previous && /cursor/i.test(result.stderr) && !result.stdout) {
    result = await runJournal(deps, null);
    reset = true;
  }
  const { text, cursor } = parseJournalOutput(result.stdout);
  const denied = PERMISSION_PATTERNS.some((p) => p.test(result.stderr));

  // 이어 읽기인데 새 줄이 없으면 정상이다. 처음 여는데 한 줄도 없으면 볼 수 있는 로그가 없는 것이다.
  if (!previous || reset) {
    if (cursor === null) {
      throw new OllamaLogUnavailableError(
        denied
          ? `${JOURNAL_PERMISSION_HINT} ${SERVE_HINT}`
          : `systemd의 ollama 서비스 로그를 찾지 못했습니다. ${SERVE_HINT}`,
      );
    }
  }

  return {
    source: 'journal',
    path: `journalctl -u ${JOURNAL_UNIT}`,
    text,
    nextOffset: `j:${cursor ?? previous ?? ''}`,
    reset,
  };
}

// ---------------------------------------------------------------------------
// 진입점
// ---------------------------------------------------------------------------

/**
 * fromOffset이 없으면 마지막 500줄을, 있으면 그 뒤에 추가된 줄만 돌려준다.
 * 위치를 이어 갈 수 없으면(로그 교체·형식 다름) 마지막 500줄을 `reset: true`로 돌려준다.
 * 로그를 볼 수 없으면 `OllamaLogUnavailableError`를 던진다.
 */
export async function readOllamaLogs(
  deps: OllamaLogReaderDeps,
  fromOffset?: string,
): Promise<OllamaLogs> {
  const filePath = ollamaLogFilePath(deps.platform, deps.env, deps.homedir());
  if (filePath !== null) return readLogFile(deps, filePath, fromOffset);
  if (deps.platform === 'linux') return readJournal(deps, fromOffset);
  throw new OllamaLogUnavailableError(
    `이 OS에서는 Ollama 로그 위치를 알 수 없습니다. ${SERVE_HINT}`,
  );
}

// ---------------------------------------------------------------------------
// 실제 구현
// ---------------------------------------------------------------------------

async function defaultReadRange(
  filePath: string,
  start: number,
  end: number,
): Promise<Buffer> {
  const length = Math.max(0, end - start);
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// execFile의 timeout은 SIGTERM 뒤 종료를 기다려 상한이 되지 못하므로 직접 끊는다(hardware-native와 같은 이유).
function defaultExecFile(file: string, args: string[]): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { maxBuffer: JOURNAL_MAX_BUFFER, encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => {
        clearTimeout(timer);
        // 실행 자체가 안 된 경우만 던진다. 종료 코드가 0이 아니면 stderr로 판단한다.
        if (error && typeof error.code === 'string') {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${file} 응답 없음`));
    }, JOURNAL_TIMEOUT_MS);
  });
}

// overrides는 테스트에서 OS·홈 폴더를 바꿔 실제 파일로 확인할 때 쓴다.
export function createOllamaLogReader(
  overrides: Partial<OllamaLogReaderDeps> = {},
): (fromOffset?: string) => Promise<OllamaLogs> {
  const deps: OllamaLogReaderDeps = {
    platform: process.platform,
    env: process.env,
    homedir,
    statFile: async (filePath) => {
      const info = await stat(filePath, { bigint: true });
      if (!info.isFile()) throw new Error('일반 파일이 아님');
      return { ino: info.ino.toString(), size: Number(info.size) };
    },
    readRange: defaultReadRange,
    execFile: defaultExecFile,
    ...overrides,
  };
  return (fromOffset) => readOllamaLogs(deps, fromOffset);
}
