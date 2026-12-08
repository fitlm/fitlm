import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRealFilePath, statRegularFile } from './local-file';

describe('statRegularFile', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'fitlm-file-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('일반 파일은 바이트 크기를 돌려준다', async () => {
    const file = path.join(dir, 'a.gguf');
    await writeFile(file, 'hello');

    expect(await statRegularFile(file)).toEqual({ sizeBytes: 5 });
  });

  it('없는 파일은 null이다', async () => {
    expect(await statRegularFile(path.join(dir, 'none.gguf'))).toBeNull();
  });

  it('디렉터리는 null이다', async () => {
    expect(await statRegularFile(dir)).toBeNull();
  });
});

describe('resolveRealFilePath', () => {
  let dir: string;
  beforeEach(async () => {
    // macOS 임시 폴더는 링크(/var → /private/var)라 비교 기준도 실제 경로로 잡는다
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fitlm-real-')));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const failing = async (): Promise<string> => {
    throw new Error('EIO');
  };

  it('심볼릭 링크와 ..을 풀어 실제 파일 경로를 돌려준다', async () => {
    const file = path.join(dir, 'a.gguf');
    await writeFile(file, 'x');
    await mkdir(path.join(dir, 'sub'));
    const link = path.join(dir, 'link.gguf');
    await symlink(file, link);

    expect(await resolveRealFilePath(link)).toBe(file);
    expect(
      await resolveRealFilePath(path.join(dir, 'sub', '..', 'a.gguf')),
    ).toBe(file);
  });

  it('native가 실패하면 JS realpath로 물러난다', async () => {
    const realpathJs = vi.fn(async () => '/models/real.gguf');

    const result = await resolveRealFilePath('/models/link.gguf', {
      realpathNative: failing,
      realpathJs,
      platform: 'linux',
    });

    expect(result).toBe('/models/real.gguf');
    expect(realpathJs).toHaveBeenCalledWith('/models/link.gguf');
  });

  it('둘 다 실패해도 던지지 않고 path.resolve 결과를 돌려준다', async () => {
    const result = await resolveRealFilePath('/models/sub/../a.gguf', {
      realpathNative: failing,
      realpathJs: failing,
      platform: 'linux',
    });

    expect(result).toBe('/models/a.gguf');
  });

  it('Windows는 드라이브 문자만 대문자로 맞추고 나머지 대소문자는 그대로 둔다', async () => {
    const fromNative = await resolveRealFilePath('c:\\Models\\A.gguf', {
      realpathNative: async () => 'c:\\Models\\A.gguf',
      platform: 'win32',
    });
    const fromResolve = await resolveRealFilePath('d:\\Models\\x\\..\\B.gguf', {
      realpathNative: failing,
      realpathJs: failing,
      platform: 'win32',
    });

    expect(fromNative).toBe('C:\\Models\\A.gguf');
    expect(fromResolve).toBe('D:\\Models\\B.gguf');
  });

  it('Windows UNC 경로는 바꾸지 않는다', async () => {
    const unc = '\\\\server\\share\\a.gguf';

    expect(
      await resolveRealFilePath(unc, {
        realpathNative: async (p) => p,
        platform: 'win32',
      }),
    ).toBe(unc);
  });

  it('Windows가 아니면 드라이브 문자처럼 보여도 바꾸지 않는다', async () => {
    expect(
      await resolveRealFilePath('/models/c:a.gguf', {
        realpathNative: async () => 'c:/models/a.gguf',
        platform: 'darwin',
      }),
    ).toBe('c:/models/a.gguf');
  });
});
