import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createHfCandidateCache,
  type HfRepoCacheEntry,
  type HfSearchCacheEntry,
} from './hf-candidate-cache';

const SEARCH: HfSearchCacheEntry = {
  version: 1,
  fetchedAt: '2026-12-12T00:00:00.000Z',
  repos: [
    {
      repoId: 'bartowski/M-GGUF',
      downloads: 10,
      baseModel: 'org/M',
      license: 'mit',
      languages: null,
      paramCount: 1_000_000_000,
      contextLength: 32768,
      rejected: null,
    },
  ],
};

const REPO: HfRepoCacheEntry = {
  version: 2,
  fetchedAt: '2026-12-12T00:00:00.000Z',
  spec: null,
  reason: '없음: config.json',
};

describe('createHfCandidateCache', () => {
  let root: string;
  let dir: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'fitlm-hf-'));
    dir = path.join(root, 'cache', 'hf-candidates');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('없는 폴더에도 쓰고 다시 읽는다(슬래시가 든 키도 파일 하나로)', async () => {
    const cache = createHfCandidateCache(dir);

    await cache.writeSearch('bartowski|coder|10', SEARCH);
    await cache.writeRepo('bartowski/M-GGUF', REPO);

    await expect(cache.readSearch('bartowski|coder|10')).resolves.toEqual(
      SEARCH,
    );
    await expect(cache.readRepo('bartowski/M-GGUF')).resolves.toEqual(REPO);
    const files = await readdir(dir);
    expect(files).toHaveLength(2);
    expect(
      files.every((f) => /^(search|repo)-[0-9a-f]{32}\.json$/.test(f)),
    ).toBe(true);
  });

  it('없거나 깨졌거나 형식이 다른 파일은 null', async () => {
    const cache = createHfCandidateCache(dir);
    await expect(cache.readRepo('a/b')).resolves.toBeNull();

    await cache.writeRepo('a/b', REPO);
    const [file] = await readdir(dir);
    await writeFile(path.join(dir, file!), '{not json');
    await expect(cache.readRepo('a/b')).resolves.toBeNull();

    await writeFile(
      path.join(dir, file!),
      JSON.stringify({ ...REPO, version: 1 }),
    );
    await expect(cache.readRepo('a/b')).resolves.toBeNull();
  });
});
