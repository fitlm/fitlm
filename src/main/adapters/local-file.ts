import { createHash } from 'node:crypto';
import { createReadStream, realpath as realpathJsCallback } from 'node:fs';
import { realpath as realpathNative, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';

/**
 * 일반 파일이면 바이트 크기를, 없거나 읽을 수 없거나 일반 파일이 아니면 null을 돌려준다.
 * 확인이 멈춰도 null이다(`createFileAccessGuard`).
 */
export async function statRegularFile(
  filePath: string,
): Promise<{ sizeBytes: number } | null> {
  const info = await defaultFileAccess.stat(filePath);
  return info?.isFile === true ? { sizeBytes: info.sizeBytes } : null;
}

/**
 * 해시 캐시(F4-3)의 유효 판정에 쓰는 파일 상태. 일반 파일이면 크기와 수정 시각(mtimeMs, 소수부 포함)을,
 * 없거나 읽을 수 없거나 일반 파일이 아니거나 확인이 멈추면 null을 돌려주고 던지지 않는다.
 */
export async function statFileForHash(
  filePath: string,
): Promise<{ sizeBytes: number; mtimeMs: number } | null> {
  const info = await defaultFileAccess.stat(filePath);
  return info?.isFile === true
    ? { sizeBytes: info.sizeBytes, mtimeMs: info.mtimeMs }
    : null;
}

/**
 * 파일 전체의 sha256(소문자 hex). GGUF는 수십 GB라 통째로 읽지 않고 덩어리로 흘려 해시한다.
 * 읽기는 비동기 스트림이라 덩어리 사이에 Main 프로세스가 다른 일을 한다.
 * 읽기 오류, 중단(signal), 읽기 멈춤(`FileReadStalledError`)은 reject한다. 앞서 멈춘 경로는
 * 열지 않고 바로 `FileReadStalledError`다(`createFileAccessGuard`).
 */
export function sha256File(
  filePath: string,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  return defaultFileAccess.sha256(filePath, options);
}

// 해시 한 번에 읽는 덩어리. 기본값(64KiB)은 수십 GB 파일에서 이벤트 루프 왕복이 너무 잦다.
const HASH_CHUNK_BYTES = 1024 * 1024;

/**
 * stat이나 해시 읽기가 이 시간 동안 나아가지 않으면 멈춘 것으로 본다(명세 F4-3).
 * 해시는 전체 시간이 아니라 덩어리 사이의 시간이라 큰 파일도 읽는 동안은 끝나지 않는다.
 */
export const FILE_STALL_TIMEOUT_MS = 30_000;

/** 파일 작업이 정한 시간 동안 나아가지 않았거나, 앞서 멈춘 작업이 아직 돌아오지 않았다. */
export class FileReadStalledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileReadStalledError';
  }
}

export type HashOptions = {
  signal?: AbortSignal;
  /** 덩어리 사이에 기다리는 최대 시간. 기본값은 `FILE_STALL_TIMEOUT_MS` */
  stallTimeoutMs?: number;
};

/**
 * 스트림 전체의 sha256(소문자 hex). 읽기 오류와 중단(signal)은 reject하고, 덩어리가
 * `stallTimeoutMs` 동안 오지 않으면 `FileReadStalledError`로 reject한다.
 *
 * 멈춘 파일 읽기는 스트림을 닫아도 운영체제 읽기가 돌아올 때까지 오류가 오지 않는다.
 * 그래서 반복이 끝나기를 기다리지 않고 직접 경주시켜 바로 끝낸다. 어느 쪽이든 스트림은
 * 닫고, 파일 핸들은 걸려 있던 읽기가 돌아오면 닫힌다.
 */
export async function sha256Stream(
  stream: Readable,
  options: HashOptions = {},
): Promise<string> {
  const { signal } = options;
  const stallTimeoutMs = options.stallTimeoutMs ?? FILE_STALL_TIMEOUT_MS;

  let halt: (reason: unknown) => void = () => {};
  const halted = new Promise<never>((_resolve, reject) => {
    halt = (reason) => {
      reject(reason);
      stream.destroy();
    };
  });
  // 경주가 끝난 뒤에 나는 거부가 처리되지 않은 거부로 남지 않게 한다.
  halted.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const armStallTimer = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      halt(
        new FileReadStalledError(
          `파일 읽기가 ${stallTimeoutMs}ms 동안 나아가지 않았습니다`,
        ),
      );
    }, stallTimeoutMs);
  };
  const onAbort = (): void => {
    halt(signal?.reason);
  };

  const consume = async (): Promise<string> => {
    const hash = createHash('sha256');
    // for await는 오류나 destroy로 반복이 끝나면 스트림을 닫는다.
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
      armStallTimer();
    }
    return hash.digest('hex');
  };

  // 파일 열기도 멈출 수 있어 첫 덩어리 전부터 잰다.
  armStallTimer();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  try {
    const consuming = consume();
    consuming.catch(() => undefined);
    return await Promise.race([consuming, halted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export type FileStatInfo = {
  isFile: boolean;
  sizeBytes: number;
  mtimeMs: number;
};

export type FileAccessDeps = {
  // 없거나 읽을 수 없으면 null
  statRaw: (filePath: string) => Promise<FileStatInfo | null>;
  openReadStream: (filePath: string) => Readable;
  stallTimeoutMs: number;
};

const DEFAULT_FILE_ACCESS_DEPS: FileAccessDeps = {
  statRaw: async (filePath) => {
    try {
      const info = await stat(filePath);
      return {
        isFile: info.isFile(),
        sizeBytes: info.size,
        mtimeMs: info.mtimeMs,
      };
    } catch {
      return null;
    }
  },
  openReadStream: (filePath) =>
    createReadStream(filePath, { highWaterMark: HASH_CHUNK_BYTES }),
  stallTimeoutMs: FILE_STALL_TIMEOUT_MS,
};

/**
 * 멈춘 파일 작업이 Node 스레드 풀을 다 묶지 않게 경로마다 막는다(명세 F4-3).
 *
 * stat과 파일 읽기는 libuv 스레드 풀(기본 4개)에서 돈다. 끊긴 네트워크 드라이브처럼 운영체제
 * 호출이 돌아오지 않으면 제한 시간에 호출자를 먼저 끝내도 그 스레드는 계속 묶여 있다. 같은
 * 경로를 다시 물을 때마다 스레드가 하나씩 더 묶이고, 다 묶이면 Main의 파일 I/O와 DNS
 * 조회(localhost 포함)가 모두 멈춘다. 그래서
 * - 같은 경로의 stat은 진행 중인 것을 같이 쓰고, `stallTimeoutMs`가 지나면 null로 끝낸다.
 * - 호출자에게는 끝났지만 운영체제 호출이 돌아오지 않은 경로(stat이 멈췄거나, 해시 스트림이
 *   아직 닫히지 않음)는 돌아올 때까지 기억하고, 그동안 그 경로의 stat은 null, 해시는
 *   `FileReadStalledError`로 바로 끝낸다. 새 스레드를 쓰지 않는다.
 * 경로마다 세므로 같은 드라이브의 서로 다른 파일은 각각 스레드를 하나씩 묶을 수 있다.
 */
export function createFileAccessGuard(deps: Partial<FileAccessDeps> = {}) {
  const { statRaw, openReadStream, stallTimeoutMs } = {
    ...DEFAULT_FILE_ACCESS_DEPS,
    ...deps,
  };
  // 경로 → 운영체제 호출이 아직 돌아오지 않은 작업 수
  const unreturned = new Map<string, number>();
  const statting = new Map<string, Promise<FileStatInfo | null>>();

  function holdUntil(filePath: string, returned: Promise<unknown>): void {
    unreturned.set(filePath, (unreturned.get(filePath) ?? 0) + 1);
    const release = (): void => {
      const left = (unreturned.get(filePath) ?? 1) - 1;
      if (left > 0) unreturned.set(filePath, left);
      else unreturned.delete(filePath);
    };
    returned.then(release, release);
  }

  return {
    stat(filePath: string): Promise<FileStatInfo | null> {
      if (unreturned.has(filePath)) return Promise.resolve(null);
      const running = statting.get(filePath);
      if (running !== undefined) return running;

      const call = statRaw(filePath).catch(() => null);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          holdUntil(filePath, call);
          resolve(null);
        }, stallTimeoutMs);
      });
      const current = Promise.race([call, stalled]).finally(() => {
        clearTimeout(timer);
        statting.delete(filePath);
      });
      statting.set(filePath, current);
      return current;
    },

    async sha256(
      filePath: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<string> {
      if (unreturned.has(filePath)) {
        throw new FileReadStalledError(
          '이 경로의 앞선 파일 작업이 아직 돌아오지 않았습니다',
        );
      }
      const stream = openReadStream(filePath);
      const closed = new Promise<void>((resolve) => {
        stream.once('close', () => resolve());
      });
      try {
        return await sha256Stream(stream, {
          signal: options.signal,
          stallTimeoutMs,
        });
      } catch (error: unknown) {
        // 멈춤·중단으로 먼저 끝냈으면 걸려 있던 읽기가 돌아와 스트림이 닫힐 때까지 막는다.
        if (!stream.closed) holdUntil(filePath, closed);
        throw error;
      }
    },
  };
}

// 스레드 풀은 프로세스에 하나라 막는 표시도 프로세스에 하나를 둔다.
const defaultFileAccess = createFileAccessGuard();

export type RealFilePathDeps = {
  // fs.promises.realpath(fs.realpath.native와 같음). OS 함수를 써서, macOS에서는 대소문자와
  // NFD 입력도 디스크 표기로 맞춘다.
  realpathNative: (filePath: string) => Promise<string>;
  // 콜백 fs.realpath(JS 구현). 링크와 ..만 풀고 대소문자는 입력 그대로다.
  realpathJs: (filePath: string) => Promise<string>;
  platform: NodeJS.Platform;
};

const DEFAULT_REAL_FILE_PATH_DEPS: RealFilePathDeps = {
  realpathNative: (filePath) => realpathNative(filePath),
  realpathJs: promisify(realpathJsCallback),
  platform: process.platform,
};

/**
 * 수동 등록(F4-2)에서 같은 파일을 한 행으로 묶는 키. 심볼릭 링크와 ..을 풀어 실제 경로로 바꾼다.
 * native → JS → path.resolve 순으로 물러나고 던지지 않는다. 파일이 있는지는 stat이 정한다.
 * 네트워크 드라이브 등에서 realpath만 실패해도 등록은 되어야 하기 때문이다.
 * 대소문자를 접지 않는다. 대소문자를 구분하는 볼륨에서 다른 두 파일이 한 행으로 합쳐지면
 * 두 번째 등록이 첫 기록을 말없이 덮는다. 같은 파일이 두 행이 되는 쪽은 보이고 등록 해제로 지울 수 있다.
 */
export async function resolveRealFilePath(
  filePath: string,
  deps: Partial<RealFilePathDeps> = {},
): Promise<string> {
  const { realpathNative, realpathJs, platform } = {
    ...DEFAULT_REAL_FILE_PATH_DEPS,
    ...deps,
  };
  let resolved: string;
  try {
    resolved = await realpathNative(filePath);
  } catch {
    try {
      resolved = await realpathJs(filePath);
    } catch {
      resolved = (platform === 'win32' ? path.win32 : path.posix).resolve(
        filePath,
      );
    }
  }
  return platform === 'win32' ? upperDriveLetter(resolved) : resolved;
}

// 같은 드라이브가 c:와 C:로 두 키가 되지 않게 한다. 나머지 대소문자는 OS가 준 그대로 둔다.
function upperDriveLetter(windowsPath: string): string {
  return /^[a-z]:/.test(windowsPath)
    ? windowsPath[0].toUpperCase() + windowsPath.slice(1)
    : windowsPath;
}
