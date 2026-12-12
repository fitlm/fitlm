import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOllamaLogReader,
  OLLAMA_LOG_MAX_READ_BYTES,
  OllamaLogUnavailableError,
  ollamaLogFilePath,
  readOllamaLogs,
  type ExecResult,
  type OllamaLogReaderDeps,
} from './ollama-logs';

function lines(from: number, to: number): string {
  let text = '';
  for (let i = from; i <= to; i += 1) text += `line ${i}\n`;
  return text;
}

// 메모리 속 파일 하나. ino를 바꾸면 Ollama가 로그를 교체한 것과 같다.
function fileDeps(
  initial: string,
  overrides: Partial<OllamaLogReaderDeps> = {},
) {
  const file = { content: Buffer.from(initial, 'utf8'), ino: '7' };
  const deps: OllamaLogReaderDeps = {
    platform: 'darwin',
    env: {},
    homedir: () => '/Users/me',
    statFile: async () => ({ ino: file.ino, size: file.content.length }),
    readRange: async (_path, start, end) =>
      Buffer.from(file.content.subarray(start, end)),
    execFile: vi.fn(),
    ...overrides,
  };
  return { file, deps };
}

describe('ollamaLogFilePath', () => {
  it('OS별 server.log 위치, Linux는 null', () => {
    expect(ollamaLogFilePath('darwin', {}, '/Users/me')).toBe(
      '/Users/me/.ollama/logs/server.log',
    );
    expect(
      ollamaLogFilePath(
        'win32',
        { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
        'C:\\Users\\me',
      ),
    ).toBe('C:\\Users\\me\\AppData\\Local\\Ollama\\server.log');
    expect(ollamaLogFilePath('win32', {}, 'C:\\Users\\me')).toBe(
      'C:\\Users\\me\\AppData\\Local\\Ollama\\server.log',
    );
    expect(ollamaLogFilePath('linux', {}, '/home/me')).toBeNull();
  });
});

describe('readOllamaLogs (파일)', () => {
  it('처음엔 마지막 500줄을 돌려준다', async () => {
    const { deps } = fileDeps(lines(1, 600));

    const result = await readOllamaLogs(deps);

    expect(result.text).toBe(lines(101, 600));
    expect(result).toMatchObject({
      source: 'file',
      path: '/Users/me/.ollama/logs/server.log',
      reset: false,
    });
  });

  it('500줄보다 짧으면 전부, 비어 있으면 빈 문자열', async () => {
    expect((await readOllamaLogs(fileDeps(lines(1, 3)).deps)).text).toBe(
      lines(1, 3),
    );
    expect((await readOllamaLogs(fileDeps('').deps)).text).toBe('');
  });

  it('이어 읽으면 추가된 줄만 주고, 새 줄이 없으면 빈 문자열', async () => {
    const { file, deps } = fileDeps(lines(1, 3));
    const first = await readOllamaLogs(deps);

    const none = await readOllamaLogs(deps, first.nextOffset);
    expect(none).toMatchObject({ text: '', reset: false });

    file.content = Buffer.from(lines(1, 5), 'utf8');
    const more = await readOllamaLogs(deps, none.nextOffset);
    expect(more).toMatchObject({ text: lines(4, 5), reset: false });
  });

  it('쓰는 중인 마지막 줄과 나뉜 UTF-8 글자는 다음에 읽는다', async () => {
    const { file, deps } = fileDeps('첫 줄\n');
    const first = await readOllamaLogs(deps);

    const partial = Buffer.from('메모리 부족\n', 'utf8');
    // '모'의 중간 바이트에서 끊긴 상태
    file.content = Buffer.concat([file.content, partial.subarray(0, 5)]);
    const waiting = await readOllamaLogs(deps, first.nextOffset);
    expect(waiting.text).toBe('');
    expect(waiting.nextOffset).toBe(first.nextOffset);

    file.content = Buffer.concat([Buffer.from('첫 줄\n'), partial]);
    expect((await readOllamaLogs(deps, waiting.nextOffset)).text).toBe(
      '메모리 부족\n',
    );
  });

  it.each([
    ['파일이 교체됨(inode 다름)', (f: { ino: string }) => (f.ino = '8')],
    [
      '파일이 줄어듦',
      (f: { content: Buffer }) => (f.content = Buffer.from(lines(1, 1))),
    ],
  ])('%s이면 마지막 500줄을 reset으로 다시 준다', async (_name, change) => {
    const { file, deps } = fileDeps(lines(1, 3));
    const first = await readOllamaLogs(deps);

    change(file);
    const result = await readOllamaLogs(deps, first.nextOffset);

    expect(result.reset).toBe(true);
    expect(result.text).toBe(file.content.toString('utf8'));
  });

  it('형식이 다른 위치나 한도보다 많이 밀린 위치도 reset', async () => {
    const { file, deps } = fileDeps(lines(1, 3));
    expect((await readOllamaLogs(deps, 'j:abc')).reset).toBe(true);
    expect((await readOllamaLogs(deps, 'f:7:-1')).reset).toBe(true);

    const first = await readOllamaLogs(deps);
    file.content = Buffer.concat([
      file.content,
      Buffer.alloc(OLLAMA_LOG_MAX_READ_BYTES + 10, 'a'),
      Buffer.from('\nlast\n'),
    ]);
    const result = await readOllamaLogs(deps, first.nextOffset);
    expect(result.reset).toBe(true);
    // 한도 안의 끝부분만 읽고, 중간부터 시작한 첫 줄은 버린다.
    expect(result.text).toBe('last\n');
  });

  it('파일이 없거나 읽지 못하면 LOG_UNAVAILABLE', async () => {
    const missing = fileDeps('', {
      statFile: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    });
    await expect(readOllamaLogs(missing.deps)).rejects.toMatchObject({
      code: 'LOG_UNAVAILABLE',
    });

    const unreadable = fileDeps('x\n', {
      readRange: async () => {
        throw new Error('EACCES');
      },
    });
    await expect(readOllamaLogs(unreadable.deps)).rejects.toBeInstanceOf(
      OllamaLogUnavailableError,
    );
  });

  it('지원하지 않는 OS는 LOG_UNAVAILABLE', async () => {
    const { deps } = fileDeps('', { platform: 'freebsd' });
    await expect(readOllamaLogs(deps)).rejects.toMatchObject({
      code: 'LOG_UNAVAILABLE',
    });
  });
});

describe('readOllamaLogs (Linux 저널)', () => {
  const CURSOR = 's=abc;i=1f;b=def';

  function journalDeps(
    run: (args: string[]) => ExecResult | Promise<ExecResult>,
  ) {
    const calls: string[][] = [];
    const deps: OllamaLogReaderDeps = {
      platform: 'linux',
      env: {},
      homedir: () => '/home/me',
      statFile: vi.fn(),
      readRange: vi.fn(),
      execFile: async (file, args) => {
        expect(file).toBe('journalctl');
        calls.push(args);
        return run(args);
      },
    };
    return { deps, calls };
  }

  it('처음엔 마지막 500줄과 커서를 읽는다', async () => {
    const { deps, calls } = journalDeps(() => ({
      stdout: `a\nb\n-- cursor: ${CURSOR}\n`,
      stderr: '',
    }));

    await expect(readOllamaLogs(deps)).resolves.toEqual({
      source: 'journal',
      path: 'journalctl -u ollama',
      text: 'a\nb\n',
      nextOffset: `j:${CURSOR}`,
      reset: false,
    });
    expect(calls[0]).toEqual([
      '-u',
      'ollama',
      '--no-pager',
      '--show-cursor',
      '-o',
      'short-iso',
      '-n',
      '500',
    ]);
  });

  it('이어 읽을 때는 커서를 인자 하나로 넘기고, 새 줄이 없으면 같은 커서', async () => {
    const { deps, calls } = journalDeps(() => ({
      stdout: '-- No entries --\n',
      stderr: '',
    }));

    await expect(readOllamaLogs(deps, `j:${CURSOR}`)).resolves.toMatchObject({
      text: '',
      nextOffset: `j:${CURSOR}`,
      reset: false,
    });
    expect(calls[0]).toContain(`--after-cursor=${CURSOR}`);
  });

  it('커서가 사라졌으면 처음부터 다시 읽고 reset', async () => {
    const { deps, calls } = journalDeps((args) =>
      args.some((a) => a.startsWith('--after-cursor'))
        ? { stdout: '', stderr: 'Failed to seek to cursor: Invalid argument' }
        : { stdout: `new\n-- cursor: s=new\n`, stderr: '' },
    );

    await expect(readOllamaLogs(deps, 'j:s=old')).resolves.toMatchObject({
      text: 'new\n',
      nextOffset: 'j:s=new',
      reset: true,
    });
    expect(calls).toHaveLength(2);
  });

  it('권한이 없으면 그룹 추가 안내와 함께 LOG_UNAVAILABLE', async () => {
    const { deps } = journalDeps(() => ({
      stdout: '-- No entries --\n',
      stderr:
        'Hint: You are currently not seeing messages from other users and the system.\n',
    }));

    await expect(readOllamaLogs(deps)).rejects.toMatchObject({
      code: 'LOG_UNAVAILABLE',
      message: expect.stringContaining('systemd-journal'),
    });
  });

  it('서비스 로그가 없거나 journalctl이 없으면 ollama serve 안내', async () => {
    const empty = journalDeps(() => ({
      stdout: '-- No entries --\n',
      stderr: '',
    }));
    await expect(readOllamaLogs(empty.deps)).rejects.toThrow('ollama serve');

    const noBinary = journalDeps(() => {
      throw Object.assign(new Error('spawn journalctl ENOENT'), {
        code: 'ENOENT',
      });
    });
    await expect(readOllamaLogs(noBinary.deps)).rejects.toMatchObject({
      code: 'LOG_UNAVAILABLE',
    });
  });

  it('형식이 이상한 커서는 쓰지 않고 처음부터 읽는다', async () => {
    const { deps, calls } = journalDeps(() => ({
      stdout: `x\n-- cursor: ${CURSOR}\n`,
      stderr: '',
    }));

    await readOllamaLogs(deps, 'j:a b');

    expect(calls[0]?.some((a) => a.startsWith('--after-cursor'))).toBe(false);
  });
});

describe('createOllamaLogReader (실제 파일)', () => {
  let home: string | null = null;

  afterEach(async () => {
    if (home) await rm(home, { recursive: true, force: true });
    home = null;
  });

  it('server.log를 끝에서 읽고 이어서 추가분을 읽는다', async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'fitlm-logs-'));
    const dir = path.join(home, '.ollama', 'logs');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'server.log');
    await writeFile(file, lines(1, 510), 'utf8');
    const read = createOllamaLogReader({
      platform: 'darwin',
      homedir: () => home ?? '',
    });

    const first = await read();
    expect(first.text).toBe(lines(11, 510));

    await appendFile(file, 'level=ERROR msg="out of memory"\n', 'utf8');
    const next = await read(first.nextOffset);
    expect(next).toMatchObject({
      text: 'level=ERROR msg="out of memory"\n',
      reset: false,
    });
  });
});
