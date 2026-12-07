import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { statRegularFile } from './local-file';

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
