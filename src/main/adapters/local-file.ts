import { createHash } from 'node:crypto';
import { createReadStream, realpath as realpathJsCallback } from 'node:fs';
import { realpath as realpathNative, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';

/** 일반 파일이면 바이트 크기를, 없거나 읽을 수 없거나 일반 파일이 아니면 null을 돌려준다. */
export async function statRegularFile(
  filePath: string,
): Promise<{ sizeBytes: number } | null> {
  try {
    const info = await stat(filePath);
    return info.isFile() ? { sizeBytes: info.size } : null;
  } catch {
    return null;
  }
}

/**
 * 해시 캐시(F4-3)의 유효 판정에 쓰는 파일 상태. 일반 파일이면 크기와 수정 시각(mtimeMs, 소수부 포함)을,
 * 없거나 읽을 수 없거나 일반 파일이 아니면 null을 돌려주고 던지지 않는다.
 */
export async function statFileForHash(
  filePath: string,
): Promise<{ sizeBytes: number; mtimeMs: number } | null> {
  try {
    const info = await stat(filePath);
    return info.isFile()
      ? { sizeBytes: info.size, mtimeMs: info.mtimeMs }
      : null;
  } catch {
    return null;
  }
}

// 해시 한 번에 읽는 덩어리. 기본값(64KiB)은 수십 GB 파일에서 이벤트 루프 왕복이 너무 잦다.
const HASH_CHUNK_BYTES = 1024 * 1024;

/**
 * 해시 읽기가 이 시간 동안 한 덩어리도 나아가지 않으면 멈춘 것으로 본다(명세 F4-3).
 * 전체 시간이 아니라 덩어리 사이의 시간이라 큰 파일도 읽는 동안은 끝나지 않는다.
 */
export const HASH_STALL_TIMEOUT_MS = 30_000;

/** 파일 읽기가 정한 시간 동안 나아가지 않았다(끊긴 네트워크 드라이브, 멈춘 장치 등). */
export class FileReadStalledError extends Error {
  constructor(stallTimeoutMs: number) {
    super(`파일 읽기가 ${stallTimeoutMs}ms 동안 나아가지 않았습니다`);
    this.name = 'FileReadStalledError';
  }
}

export type HashOptions = {
  signal?: AbortSignal;
  /** 덩어리 사이에 기다리는 최대 시간. 기본값은 `HASH_STALL_TIMEOUT_MS` */
  stallTimeoutMs?: number;
};

/**
 * 파일 전체의 sha256(소문자 hex). GGUF는 수십 GB라 통째로 읽지 않고 덩어리로 흘려 해시한다.
 * 읽기는 비동기 스트림이라 덩어리 사이에 Main 프로세스가 다른 일을 한다.
 * 읽기 오류, 중단(signal), 읽기 멈춤(`FileReadStalledError`)은 reject한다(`sha256Stream`).
 */
export async function sha256File(
  filePath: string,
  options: HashOptions = {},
): Promise<string> {
  return sha256Stream(
    createReadStream(filePath, { highWaterMark: HASH_CHUNK_BYTES }),
    options,
  );
}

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
  const stallTimeoutMs = options.stallTimeoutMs ?? HASH_STALL_TIMEOUT_MS;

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
      halt(new FileReadStalledError(stallTimeoutMs));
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
