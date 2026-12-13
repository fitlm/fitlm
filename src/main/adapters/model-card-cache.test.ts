import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createModelCardCache,
  type ModelCardCacheEntry,
} from './model-card-cache';

const ENTRY: ModelCardCacheEntry = {
  version: 1,
  hfRepoId: 'owner/model',
  architecture: 'LlamaForCausalLM',
  readme: '# 카드',
  fetchedAt: '2026-12-01T00:00:00.000Z',
};

describe('createModelCardCache', () => {
  let root: string;
  let dir: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'fitlm-card-'));
    // 아직 없는 폴더에도 써야 한다.
    dir = path.join(root, 'cache', 'model-cards');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('쓴 항목을 그대로 읽고 임시 파일을 남기지 않는다', async () => {
    const cache = createModelCardCache(dir);

    await cache.write('qwen3-8b', ENTRY);

    await expect(cache.read('qwen3-8b')).resolves.toEqual(ENTRY);
    await expect(readdir(dir)).resolves.toEqual(['qwen3-8b.json']);
  });

  it('없는 파일·깨진 JSON·형식이 다른 파일은 null', async () => {
    const cache = createModelCardCache(dir);
    await expect(cache.read('none')).resolves.toBeNull();

    await cache.write('broken', ENTRY);
    await writeFile(path.join(dir, 'broken.json'), '{not json', 'utf8');
    await expect(cache.read('broken')).resolves.toBeNull();

    await writeFile(
      path.join(dir, 'old.json'),
      JSON.stringify({ ...ENTRY, version: 0 }),
      'utf8',
    );
    await expect(cache.read('old')).resolves.toBeNull();
  });

  it('후보 넓히기 hf: id는 해시 파일 이름으로 쓰고 읽는다', async () => {
    const cache = createModelCardCache(dir);

    await cache.write('hf:bartowski/M-GGUF', ENTRY);

    await expect(cache.read('hf:bartowski/M-GGUF')).resolves.toEqual(ENTRY);
    await expect(cache.read('hf:bartowski/Other-GGUF')).resolves.toBeNull();
    expect(await readdir(dir)).toEqual([
      expect.stringMatching(/^hf-[0-9a-f]{32}\.json$/),
    ]);
  });

  it('slug가 아닌 modelId로는 쓰지 않는다', async () => {
    const cache = createModelCardCache(dir);

    await expect(cache.write('../escape', ENTRY)).rejects.toThrow();
    await expect(cache.read('../escape')).resolves.toBeNull();
  });
});
