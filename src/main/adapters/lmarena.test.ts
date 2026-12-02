import { describe, expect, it } from 'vitest';
import { createLmArenaSource, LMARENA_SOURCE_ID } from './lmarena';
import { UpstreamError } from './upstream-error';

function row(model_name: string, license: string | null, rating: number) {
  return {
    row: {
      model_name,
      organization: 'org',
      license,
      rating,
      category: 'overall',
    },
  };
}

function page(rows: unknown[], total: number, status = 200) {
  return new Response(JSON.stringify({ rows, num_rows_total: total }), {
    status,
  });
}

describe('createLmArenaSource', () => {
  it('overall 카테고리를 페이지 단위로 모두 받고 독점 모델은 뺀다', async () => {
    const urls: URL[] = [];
    const first = [
      row('Gemma 3 12B IT', 'Gemma', 1334.4),
      row('Gemini 4 Argon', 'Proprietary', 1527.6),
      ...Array.from({ length: 98 }, (_, i) => row(`m${i}`, 'MIT', 1000 + i)),
    ];
    const second = [
      row(' Qwen3.5-27B ', 'Apache 2.0', 1409),
      row('Secret', 'proprietary', 1400),
      row('Unknown license', null, 1300),
    ];
    const source = createLmArenaSource({
      fetch: async (url) => {
        const parsed = new URL(url);
        urls.push(parsed);
        return parsed.searchParams.get('offset') === '0'
          ? page(first, 103)
          : page(second, 103);
      },
    });

    const entries = await source.fetchEntries();

    expect(source.id).toBe(LMARENA_SOURCE_ID);
    expect(entries).toHaveLength(100);
    expect(entries[0]).toEqual({
      model: 'Gemma 3 12B IT',
      hfRepoId: null,
      score: 1334.4,
    });
    expect(entries.at(-1)).toEqual({
      model: 'Qwen3.5-27B',
      hfRepoId: null,
      score: 1409,
    });
    expect(entries.some((e) => /Gemini|Secret|Unknown/.test(e.model))).toBe(
      false,
    );
    expect(urls.map((u) => u.searchParams.get('offset'))).toEqual(['0', '100']);
    expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({
      dataset: 'lmarena-ai/leaderboard-dataset',
      config: 'text',
      split: 'latest',
      where: `"category" = 'overall'`,
      length: '100',
    });
  });

  it('빈 페이지가 오면 멈춘다', async () => {
    let calls = 0;
    const source = createLmArenaSource({
      fetch: async () => {
        calls += 1;
        return page([], 500);
      },
    });

    await expect(source.fetchEntries()).resolves.toEqual([]);
    expect(calls).toBe(1);
  });

  it.each([
    [429, 'UPSTREAM_RATE_LIMITED'],
    [500, 'NETWORK_UNAVAILABLE'],
    [404, 'NETWORK_UNAVAILABLE'],
  ])('HTTP %i이면 %s', async (status, code) => {
    const source = createLmArenaSource({
      fetch: async () => page([], 0, status),
    });

    const error = await source.fetchEntries().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ code });
  });

  it('연결 실패·타임아웃이면 NETWORK_UNAVAILABLE', async () => {
    const refused = createLmArenaSource({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const slow = createLmArenaSource({
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    for (const source of [refused, slow]) {
      await expect(source.fetchEntries()).rejects.toMatchObject({
        code: 'NETWORK_UNAVAILABLE',
      });
    }
  });

  it('형식이 바뀌면 일부만 저장하지 않도록 전체를 실패시킨다', async () => {
    const source = createLmArenaSource({
      fetch: async () =>
        page([row('ok', 'MIT', 1), { row: { name: 'changed' } }], 2),
    });

    const error = await source.fetchEntries().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UpstreamError);
  });

  it('호출한 쪽이 취소하면 취소 사유를 그대로 던진다', async () => {
    const controller = new AbortController();
    const source = createLmArenaSource({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    const pending = source.fetchEntries(controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
