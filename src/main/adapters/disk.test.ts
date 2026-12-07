import { describe, expect, it, vi } from 'vitest';
import {
  checkDiskSpaceForPull,
  getAvailableDiskSpace,
  resolveOllamaModelsDir,
  type DiskAdapterDeps,
  type StatfsResult,
} from './disk';

type CodedError = Error & { code: string };
type StatfsFn = DiskAdapterDeps['statfs'];
type AccessFn = NonNullable<DiskAdapterDeps['access']>;

function createErrnoError(code: string, message: string): CodedError {
  return Object.assign(new Error(message), { code });
}

function createDeps(overrides: Partial<DiskAdapterDeps> = {}): DiskAdapterDeps {
  return {
    statfs: vi.fn<StatfsFn>(async () => ({
      bavail: 1_000_000n,
      bsize: 4096n,
    })),
    access: vi.fn<AccessFn>(async () => {}),
    env: {},
    platform: 'darwin',
    homedir: () => '/Users/tester',
    ...overrides,
  };
}

describe('disk 어댑터', () => {
  describe('resolveOllamaModelsDir', () => {
    it('OLLAMA_MODELS 환경변수가 설정되면 OS와 무관하게 최우선으로 반환한다', async () => {
      const access = vi.fn<AccessFn>(async () => {});
      const deps = createDeps({
        platform: 'linux',
        env: { OLLAMA_MODELS: '/mnt/fast-ssd/ollama-models' },
        access,
      });

      const resolved = await resolveOllamaModelsDir(deps);

      expect(resolved).toBe('/mnt/fast-ssd/ollama-models');
      expect(access).not.toHaveBeenCalled();
    });

    it('OLLAMA_MODELS가 공백만 있으면 무시하고 OS 기본 경로를 사용한다', async () => {
      const deps = createDeps({
        platform: 'darwin',
        env: { OLLAMA_MODELS: '   ' },
        homedir: () => '/Users/alice',
      });

      const resolved = await resolveOllamaModelsDir(deps);

      expect(resolved).toBe('/Users/alice/.ollama/models');
    });

    it('win32 환경에서는 Windows 경로 구분자로 홈 하위 .ollama/models를 반환한다', async () => {
      const deps = createDeps({
        platform: 'win32',
        homedir: () => 'C:\\Users\\alice',
      });

      const resolved = await resolveOllamaModelsDir(deps);

      expect(resolved).toBe('C:\\Users\\alice\\.ollama\\models');
    });

    it('darwin 환경에서는 POSIX 경로로 홈 하위 .ollama/models를 반환한다', async () => {
      const deps = createDeps({
        platform: 'darwin',
        homedir: () => '/Users/alice',
      });

      const resolved = await resolveOllamaModelsDir(deps);

      expect(resolved).toBe('/Users/alice/.ollama/models');
    });

    it('linux 환경에서 /usr/share/ollama/.ollama/models에 접근 가능하면 우선 반환한다', async () => {
      const access = vi.fn<AccessFn>(async () => {});
      const deps = createDeps({
        platform: 'linux',
        homedir: () => '/home/alice',
        access,
      });

      const resolved = await resolveOllamaModelsDir(deps);

      expect(resolved).toBe('/usr/share/ollama/.ollama/models');
      expect(access).toHaveBeenCalledWith('/usr/share/ollama');
    });

    it('linux에서 서비스 홈만 있고 사용자 모델 폴더가 없으면 시스템 경로를 반환한다', async () => {
      const access = vi.fn<AccessFn>(async (targetPath) => {
        if (targetPath === '/usr/share/ollama') return;
        throw createErrnoError('ENOENT', 'no such file or directory');
      });
      const deps = createDeps({
        platform: 'linux',
        homedir: () => '/home/alice',
        access,
      });

      expect(await resolveOllamaModelsDir(deps)).toBe(
        '/usr/share/ollama/.ollama/models',
      );
    });

    it('linux에서 모델 폴더 안쪽 권한이 없어도 서비스 홈이 보이면 시스템 경로를 고른다', async () => {
      // 모델 폴더는 EACCES여도 서비스 홈은 보인다. 예전에는 이때 사용자 홈으로 대체했다.
      const access = vi.fn<AccessFn>(async (targetPath) => {
        if (targetPath === '/usr/share/ollama') return;
        throw createErrnoError('EACCES', 'permission denied');
      });
      const deps = createDeps({
        platform: 'linux',
        homedir: () => '/home/alice',
        access,
      });

      expect(await resolveOllamaModelsDir(deps)).toBe(
        '/usr/share/ollama/.ollama/models',
      );
    });

    it('linux에서 두 경로가 모두 있으면 여유 공간이 적은 쪽을 고른다', async () => {
      const statfs = vi.fn<StatfsFn>(async (targetPath) =>
        targetPath === '/home/alice/.ollama/models'
          ? { bavail: 10n, bsize: 1024n }
          : { bavail: 1_000n, bsize: 1024n },
      );
      const deps = createDeps({
        platform: 'linux',
        homedir: () => '/home/alice',
        statfs,
      });

      expect(await resolveOllamaModelsDir(deps)).toBe(
        '/home/alice/.ollama/models',
      );
    });

    it('linux에서 시스템 경로의 여유 공간을 잴 수 없으면 사용자 경로를 반환한다', async () => {
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        if (targetPath.startsWith('/usr/share/')) {
          throw createErrnoError('EIO', 'io error');
        }
        return { bavail: 10n, bsize: 1024n };
      });
      const deps = createDeps({
        platform: 'linux',
        homedir: () => '/home/alice',
        statfs,
      });

      expect(await resolveOllamaModelsDir(deps)).toBe(
        '/home/alice/.ollama/models',
      );
    });

    it('win32에서도 모델 폴더만 쓰고 access를 부르지 않는다', async () => {
      const access = vi.fn<AccessFn>(async () => {});
      const deps = createDeps({
        platform: 'win32',
        homedir: () => 'C:\\Users\\alice',
        access,
      });

      await resolveOllamaModelsDir(deps);

      expect(access).not.toHaveBeenCalled();
    });

    it('linux 환경에서 시스템 경로에 접근할 수 없으면 홈 디렉터리 하위 경로로 폴백한다', async () => {
      const access = vi.fn<AccessFn>(async () => {
        throw createErrnoError('ENOENT', 'no such file or directory');
      });
      const deps = createDeps({
        platform: 'linux',
        homedir: () => '/home/alice',
        access,
      });

      const resolved = await resolveOllamaModelsDir(deps);

      expect(resolved).toBe('/home/alice/.ollama/models');
    });
  });

  describe('getAvailableDiskSpace', () => {
    it('targetPath가 비어 있거나 공백이면 RangeError를 던진다', async () => {
      const deps = createDeps();

      await expect(getAvailableDiskSpace('', deps)).rejects.toThrow(RangeError);
      await expect(getAvailableDiskSpace('   ', deps)).rejects.toThrow(
        RangeError,
      );
      expect(deps.statfs).not.toHaveBeenCalled();
    });

    it('bavail * bsize 기준으로 사용 가능 용량을 계산한다', async () => {
      const statsWithBfree: StatfsResult & { bfree: bigint } = {
        bavail: 100n,
        bfree: 999n,
        bsize: 4096n,
      };
      const statfs = vi.fn<StatfsFn>(async () => statsWithBfree);
      const deps = createDeps({ statfs });

      const info = await getAvailableDiskSpace('/Users/tester/.ollama', deps);

      expect(info).toEqual({
        checkedPath: '/Users/tester/.ollama',
        availableBigInt: 409_600n,
        availableBytes: 409_600,
        clampedToMaxSafeInteger: false,
      });
    });

    it('ENOENT 발생 시 존재하는 상위 디렉터리까지 순차 폴백한다', async () => {
      const queriedPaths: string[] = [];
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        queriedPaths.push(targetPath);
        if (targetPath === '/Users/alice') {
          return { bavail: 500n, bsize: 1024n };
        }
        throw createErrnoError('ENOENT', `missing: ${targetPath}`);
      });
      const deps = createDeps({ platform: 'darwin', statfs });

      const info = await getAvailableDiskSpace(
        '/Users/alice/.ollama/models',
        deps,
      );

      expect(queriedPaths).toEqual([
        '/Users/alice/.ollama/models',
        '/Users/alice/.ollama',
        '/Users/alice',
      ]);
      expect(info.checkedPath).toBe('/Users/alice');
      expect(info.availableBigInt).toBe(512_000n);
    });

    it('ENOTDIR 발생 시에도 상위 디렉터리까지 순차 폴백한다 (win32 경로 포함)', async () => {
      const queriedPaths: string[] = [];
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        queriedPaths.push(targetPath);
        if (targetPath === 'C:\\Users\\alice') {
          return { bavail: 200n, bsize: 4096n };
        }
        throw createErrnoError('ENOTDIR', `not a dir: ${targetPath}`);
      });
      const deps = createDeps({ platform: 'win32', statfs });

      const info = await getAvailableDiskSpace(
        'C:\\Users\\alice\\.ollama\\models',
        deps,
      );

      expect(queriedPaths).toEqual([
        'C:\\Users\\alice\\.ollama\\models',
        'C:\\Users\\alice\\.ollama',
        'C:\\Users\\alice',
      ]);
      expect(info.checkedPath).toBe('C:\\Users\\alice');
      expect(info.availableBytes).toBe(819_200);
    });

    it('루트(parent === current)까지 ENOENT가 지속되면 무한 루프 없이 원본 에러를 전파한다', async () => {
      const queriedPaths: string[] = [];
      const rootError = createErrnoError('ENOENT', 'root missing');
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        queriedPaths.push(targetPath);
        throw rootError;
      });
      const deps = createDeps({ platform: 'linux', statfs });

      await expect(getAvailableDiskSpace('/a/b', deps)).rejects.toBe(rootError);
      expect(queriedPaths).toEqual(['/a/b', '/a', '/']);
    });

    it('win32 루트 드라이브에서도 parent === current 도달 시 무한 루프 없이 에러를 전파한다', async () => {
      const queriedPaths: string[] = [];
      const driveError = createErrnoError('ENOENT', 'drive missing');
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        queriedPaths.push(targetPath);
        throw driveError;
      });
      const deps = createDeps({ platform: 'win32', statfs });

      const check = getAvailableDiskSpace('Z:\\models\\q4', deps);
      await expect(check).rejects.toBe(driveError);
      expect(queriedPaths).toEqual(['Z:\\models\\q4', 'Z:\\models', 'Z:\\']);
    });

    it('Windows UNC 경로가 존재하지 않을 때 \\\\server\\share\\에서 무한 루프 없이 정상 종료한다', async () => {
      const queriedPaths: string[] = [];
      const uncError = createErrnoError('ENOENT', 'unc path missing');
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        queriedPaths.push(targetPath);
        throw uncError;
      });
      const deps = createDeps({ platform: 'win32', statfs });

      const check = getAvailableDiskSpace('\\\\server\\share\\dir\\sub', deps);
      await expect(check).rejects.toBe(uncError);
      expect(queriedPaths).toEqual([
        '\\\\server\\share\\dir\\sub',
        '\\\\server\\share\\dir',
        '\\\\server\\share\\',
      ]);
    });

    it('음수 bavail, 음수×음수 부호 반전, bsize=0n, 초대형 음수 bavail에 대해 RangeError를 던진다', async () => {
      const invalidStatsList: StatfsResult[] = [
        { bavail: -1n, bsize: 4096n },
        { bavail: -10n, bsize: -4096n },
        { bavail: 1000n, bsize: 0n },
        {
          bavail: -(BigInt(Number.MAX_SAFE_INTEGER) + 1024n),
          bsize: 4096n,
        },
      ];

      for (const stats of invalidStatsList) {
        const statfs = vi.fn<StatfsFn>(async () => stats);
        const deps = createDeps({ statfs });
        await expect(
          getAvailableDiskSpace('/Users/tester/.ollama', deps),
        ).rejects.toThrow(RangeError);
      }
    });

    it('EACCES는 접근할 수 있는 상위 디렉터리까지 폴백해 같은 파티션을 잰다', async () => {
      const queriedPaths: string[] = [];
      const statfs = vi.fn<StatfsFn>(async (targetPath) => {
        queriedPaths.push(targetPath);
        if (targetPath === '/usr/share/ollama/.ollama') {
          return { bavail: 100n, bsize: 1024n };
        }
        throw createErrnoError('EACCES', 'permission denied');
      });
      const deps = createDeps({ platform: 'linux', statfs });

      const info = await getAvailableDiskSpace(
        '/usr/share/ollama/.ollama/models',
        deps,
      );

      expect(queriedPaths).toEqual([
        '/usr/share/ollama/.ollama/models',
        '/usr/share/ollama/.ollama',
      ]);
      expect(info.checkedPath).toBe('/usr/share/ollama/.ollama');
    });

    it('ENOENT·ENOTDIR·EACCES 밖의 오류는 상위 디렉터리로 폴백하지 않고 즉시 전파한다', async () => {
      const ioError = createErrnoError('EIO', 'input/output error');
      const statfs = vi.fn<StatfsFn>(async () => {
        throw ioError;
      });
      const deps = createDeps({ statfs });

      await expect(
        getAvailableDiskSpace('/private/protected/models', deps),
      ).rejects.toBe(ioError);
      expect(statfs).toHaveBeenCalledTimes(1);
    });

    it('8PB(Number.MAX_SAFE_INTEGER)를 초과하는 BigInt 용량은 availableBytes를 클램프하고 정확한 BigInt를 보존한다', async () => {
      const hugeBigInt = BigInt(Number.MAX_SAFE_INTEGER) + 1024n;
      const statfs = vi.fn<StatfsFn>(async () => ({
        bavail: hugeBigInt,
        bsize: 1n,
      }));
      const deps = createDeps({ statfs });

      const info = await getAvailableDiskSpace('/mnt/huge-array', deps);

      expect(info.availableBigInt).toBe(hugeBigInt);
      expect(info.availableBytes).toBe(Number.MAX_SAFE_INTEGER);
      expect(info.clampedToMaxSafeInteger).toBe(true);
    });

    it('정확히 Number.MAX_SAFE_INTEGER일 때는 클램프 플래그를 false로 유지한다', async () => {
      const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
      const statfs = vi.fn<StatfsFn>(async () => ({
        bavail: maxSafe,
        bsize: 1n,
      }));
      const deps = createDeps({ statfs });

      const info = await getAvailableDiskSpace('/mnt/exact-max', deps);

      expect(info.availableBigInt).toBe(maxSafe);
      expect(info.availableBytes).toBe(Number.MAX_SAFE_INTEGER);
      expect(info.clampedToMaxSafeInteger).toBe(false);
    });
  });

  describe('checkDiskSpaceForPull', () => {
    it('잘못된 requiredBytes 값에 대해 RangeError를 던진다', async () => {
      const deps = createDeps();
      const invalidValues = [
        0,
        -1,
        -1024,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        Number.MAX_SAFE_INTEGER + 1,
      ];

      for (const value of invalidValues) {
        await expect(
          checkDiskSpaceForPull(value, { targetPath: '/tmp', deps }),
        ).rejects.toThrow(RangeError);
      }
      expect(deps.statfs).not.toHaveBeenCalled();
    });

    it('여유 공간이 필요 용량과 정확히 같으면 sufficient=true와 errorCode=null을 반환한다', async () => {
      const statfs = vi.fn<StatfsFn>(async () => ({
        bavail: 1000n,
        bsize: 4096n,
      }));
      const deps = createDeps({ statfs });

      const result = await checkDiskSpaceForPull(4_096_000, {
        targetPath: '/Users/tester/.ollama/models',
        deps,
      });

      expect(result).toEqual({
        sufficient: true,
        requiredBytes: 4_096_000,
        checkedPath: '/Users/tester/.ollama/models',
        availableBigInt: 4_096_000n,
        availableBytes: 4_096_000,
        errorCode: null,
      });
    });

    it('여유 공간이 필요 용량보다 1바이트 부족하면 DISK_SPACE_INSUFFICIENT를 반환한다', async () => {
      const statfs = vi.fn<StatfsFn>(async () => ({
        bavail: 1000n,
        bsize: 4096n,
      }));
      const deps = createDeps({ statfs });

      const result = await checkDiskSpaceForPull(4_096_001, {
        targetPath: '/Users/tester/.ollama/models',
        deps,
      });

      expect(result).toEqual({
        sufficient: false,
        requiredBytes: 4_096_001,
        checkedPath: '/Users/tester/.ollama/models',
        availableBigInt: 4_096_000n,
        availableBytes: 4_096_000,
        errorCode: 'DISK_SPACE_INSUFFICIENT',
      });
    });

    it('targetPath를 생략하면 resolveOllamaModelsDir로 해석한 경로를 검사한다', async () => {
      const statfs = vi.fn<StatfsFn>(async () => ({
        bavail: 10n,
        bsize: 1024n,
      }));
      const deps = createDeps({
        platform: 'darwin',
        env: { OLLAMA_MODELS: '/Volumes/External/ollama' },
        statfs,
      });

      const result = await checkDiskSpaceForPull(4096, { deps });

      expect(statfs).toHaveBeenCalledWith('/Volumes/External/ollama');
      expect(result.sufficient).toBe(true);
      expect(result.checkedPath).toBe('/Volumes/External/ollama');
    });

    it('8PB+ 클램프된 디스크에서도 BigInt 비교로 충분 판정을 수행한다', async () => {
      const hugeBigInt = BigInt(Number.MAX_SAFE_INTEGER) + 5000n;
      const statfs = vi.fn<StatfsFn>(async () => ({
        bavail: hugeBigInt,
        bsize: 1n,
      }));
      const deps = createDeps({ statfs });

      const result = await checkDiskSpaceForPull(Number.MAX_SAFE_INTEGER, {
        targetPath: '/mnt/huge',
        deps,
      });

      expect(result.sufficient).toBe(true);
      expect(result.availableBigInt).toBe(hugeBigInt);
      expect(result.availableBytes).toBe(Number.MAX_SAFE_INTEGER);
      expect(result.errorCode).toBeNull();
    });
  });
});
