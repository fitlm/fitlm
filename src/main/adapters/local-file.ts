import { realpath as realpathJsCallback } from 'node:fs';
import { realpath as realpathNative, stat } from 'node:fs/promises';
import path from 'node:path';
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
