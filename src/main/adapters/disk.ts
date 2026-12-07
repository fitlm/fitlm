import { access, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Linux systemd 서비스가 쓰는 `ollama` 사용자의 홈. 서비스 설치 여부를 이 경로로 판단한다. */
const LINUX_SYSTEM_OLLAMA_HOME_DIR = '/usr/share/ollama';

/** Linux 환경에서 시스템 전역 Ollama 모델이 저장되는 기본 경로 */
const LINUX_SYSTEM_OLLAMA_MODELS_DIR = '/usr/share/ollama/.ollama/models';

const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/** `statfs` 호출로 반환되는 파일시스템 블록 용량 정보 */
export interface StatfsResult {
  bavail: bigint;
  bsize: bigint;
}

/** 디스크 어댑터가 사용하는 OS·파일시스템 의존성 포트 */
export interface DiskAdapterDeps {
  statfs: (targetPath: string) => Promise<StatfsResult>;
  access?: (targetPath: string) => Promise<void>;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homedir: () => string;
}

/** 특정 경로에서 조회한 디스크 여유 공간 정보 */
export interface DiskSpaceInfo {
  checkedPath: string;
  availableBigInt: bigint;
  availableBytes: number;
  clampedToMaxSafeInteger: boolean;
}

/** 모델 설치(`ollama pull`) 전 디스크 공간 충분 여부 판정 결과 */
export interface DiskPullCheckResult {
  sufficient: boolean;
  requiredBytes: number;
  checkedPath: string;
  availableBigInt: bigint;
  availableBytes: number;
  errorCode: 'DISK_SPACE_INSUFFICIENT' | null;
}

/** `checkDiskSpaceForPull` 호출 옵션 */
export interface DiskPullCheckOptions {
  targetPath?: string;
  deps?: Partial<DiskAdapterDeps>;
}

interface ResolvedDiskAdapterDeps {
  statfs: (targetPath: string) => Promise<StatfsResult>;
  access: (targetPath: string) => Promise<void>;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homedir: () => string;
}

async function defaultStatfs(targetPath: string): Promise<StatfsResult> {
  return await statfs(targetPath, { bigint: true });
}

async function defaultAccess(targetPath: string): Promise<void> {
  await access(targetPath);
}

function resolveDeps(deps?: Partial<DiskAdapterDeps>): ResolvedDiskAdapterDeps {
  return {
    statfs: deps?.statfs ?? defaultStatfs,
    access: deps?.access ?? defaultAccess,
    env: deps?.env ?? process.env,
    platform: deps?.platform ?? process.platform,
    homedir: deps?.homedir ?? homedir,
  };
}

function getPathApi(platform: NodeJS.Platform): typeof path.posix {
  // 테스트 실행 OS와 무관하게 대상 OS 규칙으로 경로를 계산하기 위해 플랫폼별 path API를 선택한다.
  return platform === 'win32' ? path.win32 : path.posix;
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string') {
      return code;
    }
  }
  return undefined;
}

async function pathExists(
  access: (targetPath: string) => Promise<void>,
  targetPath: string,
): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function availableOrNull(
  targetPath: string,
  deps: Partial<DiskAdapterDeps>,
): Promise<bigint | null> {
  try {
    return (await getAvailableDiskSpace(targetPath, deps)).availableBigInt;
  } catch {
    return null;
  }
}

/**
 * OS 환경변수와 플랫폼별 기본 규칙에 따라 Ollama 모델 저장 디렉터리를 결정합니다.
 *
 * 앱은 systemd 서비스의 `OLLAMA_MODELS` 설정을 볼 수 없으므로, Linux에서는 서비스 홈
 * (`/usr/share/ollama`)과 사용자 홈 중 실제로 있는 쪽을 쓴다. 둘 다 있으면 어느 쪽을
 * 쓰는지 알 수 없어 여유 공간이 적은 쪽을 돌려준다(부족 판정이 느슨해지지 않게).
 */
export async function resolveOllamaModelsDir(
  deps?: Partial<DiskAdapterDeps>,
): Promise<string> {
  const resolved = resolveDeps(deps);
  const envModelsDir = resolved.env.OLLAMA_MODELS;
  if (typeof envModelsDir === 'string') {
    const trimmed = envModelsDir.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  const pathApi = getPathApi(resolved.platform);
  const userModelsDir = pathApi.join(resolved.homedir(), '.ollama', 'models');

  if (resolved.platform !== 'linux') {
    // win32·darwin은 사용자 홈 하나뿐이다(환경변수는 위에서 처리했다).
    return userModelsDir;
  }

  // 모델 폴더 자체가 아니라 서비스 홈의 존재만 본다. 모델 폴더가 ollama 사용자 전용(0700)이어도
  // 서비스 홈은 보이므로, 권한 때문에 엉뚱한 홈 파티션으로 대체되지 않는다.
  if (!(await pathExists(resolved.access, LINUX_SYSTEM_OLLAMA_HOME_DIR))) {
    return userModelsDir;
  }
  if (!(await pathExists(resolved.access, userModelsDir))) {
    return LINUX_SYSTEM_OLLAMA_MODELS_DIR;
  }

  const [systemAvailable, userAvailable] = await Promise.all([
    availableOrNull(LINUX_SYSTEM_OLLAMA_MODELS_DIR, deps ?? {}),
    availableOrNull(userModelsDir, deps ?? {}),
  ]);
  if (systemAvailable === null) {
    return userModelsDir;
  }
  if (userAvailable === null || systemAvailable <= userAvailable) {
    return LINUX_SYSTEM_OLLAMA_MODELS_DIR;
  }
  return userModelsDir;
}

/**
 * 대상 경로의 사용 가능한 디스크 여유 공간을 조회합니다.
 * 경로가 아직 생성되지 않아 `ENOENT`/`ENOTDIR`이 발생하면 존재하는 상위 디렉터리까지 거슬러 올라가 조회합니다.
 * `EACCES`도 같게 다룬다. `statfs`는 대상 폴더의 읽기 권한이 아니라 경로의 탐색 권한만 요구하므로,
 * ollama 사용자 전용 폴더는 접근할 수 있는 가장 가까운 상위 폴더(같은 파티션)로 잰다.
 */
export async function getAvailableDiskSpace(
  targetPath: string,
  deps?: Partial<DiskAdapterDeps>,
): Promise<DiskSpaceInfo> {
  if (targetPath.trim().length === 0) {
    throw new RangeError('확인할 대상 경로(targetPath)가 비어 있습니다.');
  }

  const resolved = resolveDeps(deps);
  const pathApi = getPathApi(resolved.platform);
  let currentPath = targetPath;

  while (true) {
    try {
      const stats = await resolved.statfs(currentPath);
      if (stats.bavail < 0n || stats.bsize <= 0n) {
        // 음수 블록 수나 0 이하 블록 크기로 인한 부호 반전 및 용량 오판을 방지한다.
        throw new RangeError(
          '파일시스템 블록 용량 정보(bavail/bsize)가 유효하지 않습니다.',
        );
      }
      // 비권한 사용자가 실제로 사용할 수 있는 공간만 반영하기 위해 bfree 대신 bavail을 사용한다.
      const availableBigInt = stats.bavail * stats.bsize;
      const clampedToMaxSafeInteger = availableBigInt > MAX_SAFE_INTEGER_BIGINT;
      const availableBytes = clampedToMaxSafeInteger
        ? Number.MAX_SAFE_INTEGER
        : Number(availableBigInt);

      return {
        checkedPath: currentPath,
        availableBigInt,
        availableBytes,
        clampedToMaxSafeInteger,
      };
    } catch (error: unknown) {
      const code = getErrnoCode(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EACCES') {
        throw error;
      }

      const parentPath = pathApi.dirname(currentPath);
      if (parentPath === currentPath) {
        throw error;
      }
      currentPath = parentPath;
    }
  }
}

/**
 * 모델 다운로드(`ollama pull`)에 필요한 바이트 수와 디스크 여유 공간을 비교해 설치 가능 여부를 판정합니다.
 */
export async function checkDiskSpaceForPull(
  requiredBytes: number,
  options?: DiskPullCheckOptions,
): Promise<DiskPullCheckResult> {
  if (!Number.isSafeInteger(requiredBytes) || requiredBytes <= 0) {
    throw new RangeError(
      '필요 용량(requiredBytes)은 0보다 큰 안전 정수여야 합니다.',
    );
  }

  const targetPath =
    options?.targetPath !== undefined
      ? options.targetPath
      : await resolveOllamaModelsDir(options?.deps);
  const spaceInfo = await getAvailableDiskSpace(targetPath, options?.deps);
  const sufficient = spaceInfo.availableBigInt >= BigInt(requiredBytes);

  return {
    sufficient,
    requiredBytes,
    checkedPath: spaceInfo.checkedPath,
    availableBigInt: spaceInfo.availableBigInt,
    availableBytes: spaceInfo.availableBytes,
    errorCode: sufficient ? null : 'DISK_SPACE_INSUFFICIENT',
  };
}
