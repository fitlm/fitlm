import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, openSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileReadStalledError,
  HASH_STALL_TIMEOUT_MS,
  resolveRealFilePath,
  sha256File,
  sha256Stream,
  statFileForHash,
  statRegularFile,
} from './local-file';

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

describe('statFileForHash', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'fitlm-stat-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('일반 파일은 크기와 소수부가 있는 수정 시각을 돌려준다', async () => {
    const file = path.join(dir, 'a.gguf');
    await writeFile(file, 'hello');
    await utimes(file, 1_764_720_000, 1_764_720_000.123);

    const result = await statFileForHash(file);

    expect(result).toEqual({
      sizeBytes: 5,
      // 파일 시스템마다 소수부 정밀도가 달라 stat이 읽은 값과 비교한다
      mtimeMs: (await stat(file)).mtimeMs,
    });
    expect(Math.round(result?.mtimeMs ?? 0)).toBe(1_764_720_000_123);
  });

  it('내용이 바뀌거나 수정 시각이 달라지면 돌려주는 값이 달라진다', async () => {
    const file = path.join(dir, 'a.gguf');
    await writeFile(file, 'hello');
    await utimes(file, 1_764_720_000, 1_764_720_000);
    const before = await statFileForHash(file);

    await utimes(file, 1_764_720_000, 1_764_720_100);
    const touched = await statFileForHash(file);
    await writeFile(file, 'hello world');
    const rewritten = await statFileForHash(file);

    expect(touched?.sizeBytes).toBe(before?.sizeBytes);
    expect(touched?.mtimeMs).not.toBe(before?.mtimeMs);
    expect(rewritten?.sizeBytes).toBe(11);
  });

  it('없는 파일은 던지지 않고 null이다', async () => {
    expect(await statFileForHash(path.join(dir, 'none.gguf'))).toBeNull();
  });

  it('디렉터리는 null이다', async () => {
    expect(await statFileForHash(dir)).toBeNull();
  });
});

describe('sha256File', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'fitlm-hash-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('빈 파일의 해시를 돌려준다', async () => {
    const file = path.join(dir, 'empty.gguf');
    await writeFile(file, '');

    expect(await sha256File(file)).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('작은 텍스트 파일의 해시를 소문자 hex로 돌려준다', async () => {
    const file = path.join(dir, 'hello.gguf');
    await writeFile(file, 'hello');

    expect(await sha256File(file)).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
  });

  it('1MiB를 넘어 덩어리 여러 개에 걸친 파일도 전체 바이트의 해시와 같다', async () => {
    // 덩어리 경계에 걸리도록 1MiB의 배수가 아닌 크기, 반복 패턴이 겹치지 않게 251(소수)로 채운다
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 4_321);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    const file = path.join(dir, 'big.gguf');
    await writeFile(file, bytes);

    expect(await sha256File(file)).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
  });

  it('없는 파일과 디렉터리는 reject한다', async () => {
    await expect(sha256File(path.join(dir, 'none.gguf'))).rejects.toThrow();
    await expect(sha256File(dir)).rejects.toThrow();
  });

  it('이미 중단된 signal이면 reject한다', async () => {
    const file = path.join(dir, 'a.gguf');
    await writeFile(file, 'hello');

    await expect(
      sha256File(file, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('읽는 도중 중단하면 reject한다', async () => {
    const file = path.join(dir, 'big.gguf');
    await writeFile(file, Buffer.alloc(8 * 1024 * 1024, 7));
    const controller = new AbortController();

    const result = sha256File(file, { signal: controller.signal });
    controller.abort();

    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  });

  // 열기에서 멈추는 실제 경우(쓰는 쪽이 없는 FIFO). 스트림을 닫아도 열기가 돌아오지 않으므로
  // 경주로 끝내야 한다. Windows에는 mkfifo가 없다.
  it.skipIf(process.platform === 'win32')(
    '파일 열기가 멈추면 기다리지 않고 FileReadStalledError로 끝낸다',
    async () => {
      const fifo = path.join(dir, 'stalled.gguf');
      execFileSync('mkfifo', [fifo]);

      try {
        await expect(
          sha256File(fifo, { stallTimeoutMs: 50 }),
        ).rejects.toBeInstanceOf(FileReadStalledError);
      } finally {
        // 걸려 있는 열기를 풀어 스레드 풀을 돌려준다. 읽는 쪽이 없으면 기다리지 않고 실패한다.
        try {
          closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
        } catch {
          // 이미 풀렸다
        }
      }
    },
  );
});

describe('sha256Stream', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('덩어리가 제한 시간 안에 계속 오면 전체 시간이 길어도 끝까지 해시한다', async () => {
    vi.useFakeTimers();
    const stream = new PassThrough();
    const result = sha256Stream(stream, { stallTimeoutMs: 1_000 });

    stream.write('hel');
    await vi.advanceTimersByTimeAsync(900);
    stream.write('lo');
    await vi.advanceTimersByTimeAsync(900);
    stream.end();

    expect(await result).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
  });

  it.each([
    ['첫 덩어리가 오지 않으면', []],
    ['덩어리가 오다가 멈추면', ['hel']],
  ])(
    '%s 제한 시간에 FileReadStalledError로 끝내고 스트림을 닫는다',
    async (_label, chunks) => {
      vi.useFakeTimers();
      const stream = new PassThrough();
      const result = sha256Stream(stream, { stallTimeoutMs: 1_000 });
      const settled = vi.fn();
      result.then(settled, settled);

      for (const chunk of chunks) stream.write(chunk);
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(result).rejects.toBeInstanceOf(FileReadStalledError);
      expect(stream.destroyed).toBe(true);
    },
  );

  it('기본 제한 시간은 HASH_STALL_TIMEOUT_MS다', async () => {
    vi.useFakeTimers();
    const stream = new PassThrough();
    const result = sha256Stream(stream);
    result.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(HASH_STALL_TIMEOUT_MS);

    await expect(result).rejects.toBeInstanceOf(FileReadStalledError);
  });

  it('멈춘 읽기도 signal을 중단하면 바로 끝내고 스트림을 닫는다', async () => {
    const stream = new PassThrough();
    const controller = new AbortController();
    const result = sha256Stream(stream, { signal: controller.signal });

    controller.abort();

    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(stream.destroyed).toBe(true);
  });

  it('읽기 오류는 그대로 reject한다', async () => {
    const stream = new PassThrough();
    const result = sha256Stream(stream);

    stream.destroy(new Error('EIO'));

    await expect(result).rejects.toThrow('EIO');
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
