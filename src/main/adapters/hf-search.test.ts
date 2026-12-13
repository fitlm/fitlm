import { describe, expect, it } from 'vitest';
import {
  buildSearchUrl,
  createHfSearchClient,
  HfSearchError,
  type HfSearchFetch,
} from './hf-search';

function client(respond: (url: string) => Response, seen: string[] = []) {
  const fetch: HfSearchFetch = async (url) => {
    seen.push(url);
    return respond(url);
  };
  return createHfSearchClient({ baseUrl: 'https://hf.test', fetch });
}

describe('buildSearchUrl', () => {
  it('배포자·GGUF·텍스트 생성·다운로드 순과 필요한 필드만 요청한다', () => {
    const url = new URL(
      buildSearchUrl('https://hf.test', {
        author: 'bartowski',
        search: 'coder',
        limit: 10,
      }),
    );

    expect(url.pathname).toBe('/api/models');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      author: 'bartowski',
      filter: 'gguf',
      pipeline_tag: 'text-generation',
      sort: 'downloads',
      direction: '-1',
      limit: '10',
      search: 'coder',
    });
    expect(url.searchParams.getAll('expand[]')).toEqual([
      'gguf',
      'cardData',
      'gated',
      'private',
      'downloads',
      'tags',
    ]);
  });

  it('검색어가 없으면 search를 넣지 않는다', () => {
    const url = new URL(
      buildSearchUrl('https://hf.test', {
        author: 'Qwen',
        search: null,
        limit: 5,
      }),
    );
    expect(url.searchParams.has('search')).toBe(false);
  });
});

describe('createHfSearchClient', () => {
  it('검색 결과 배열을 그대로 돌려준다', async () => {
    const c = client(() => Response.json([{ id: 'a/b' }]));

    await expect(
      c.searchModels({ author: 'a', search: null, limit: 1 }),
    ).resolves.toEqual([{ id: 'a/b' }]);
  });

  it('파일 목록에서 형식이 맞는 항목만 남긴다', async () => {
    const seen: string[] = [];
    const c = client(
      () =>
        Response.json([
          { type: 'file', path: 'm-Q4_K_M.gguf', size: 10 },
          { type: 'file', path: 'no-size.gguf' },
          'x',
        ]),
      seen,
    );

    await expect(c.listFiles('owner/Repo.v1-GGUF')).resolves.toEqual([
      { type: 'file', path: 'm-Q4_K_M.gguf', size: 10 },
    ]);
    expect(seen[0]).toBe(
      'https://hf.test/api/models/owner/Repo.v1-GGUF/tree/main?recursive=true',
    );
  });

  it.each([401, 403, 404])('config.json이 %i이면 null', async (status) => {
    const c = client(() => new Response('', { status }));
    await expect(c.getConfig('meta/llama')).resolves.toBeNull();
  });

  it('config.json을 원본 저장소에서 읽는다', async () => {
    const seen: string[] = [];
    const c = client(() => Response.json({ num_hidden_layers: 2 }), seen);

    await expect(c.getConfig('Qwen/Qwen3-8B')).resolves.toEqual({
      num_hidden_layers: 2,
    });
    expect(seen[0]).toBe(
      'https://hf.test/Qwen/Qwen3-8B/resolve/main/config.json',
    );
  });

  it.each([
    ['요청 한도', () => new Response('', { status: 429 })],
    ['JSON 아님', () => new Response('<html>')],
    ['배열 아님', () => Response.json({ error: 'x' })],
  ])('%s면 HfSearchError', async (_label, respond) => {
    const c = client(respond);
    await expect(
      c.searchModels({ author: 'a', search: null, limit: 1 }),
    ).rejects.toBeInstanceOf(HfSearchError);
  });

  it('네트워크 실패도 HfSearchError', async () => {
    const c = createHfSearchClient({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(c.listFiles('a/b')).rejects.toBeInstanceOf(HfSearchError);
  });

  it.each(['../etc', 'a/b/c', 'a', 'a/..', '/a/b'])(
    '저장소 id %s는 요청하지 않는다',
    async (repoId) => {
      const seen: string[] = [];
      const c = client(() => Response.json([]), seen);

      await expect(c.listFiles(repoId)).rejects.toBeInstanceOf(HfSearchError);
      await expect(c.getConfig(repoId)).rejects.toBeInstanceOf(HfSearchError);
      expect(seen).toEqual([]);
    },
  );

  it('호출자가 멈추면 요청을 중단한다', async () => {
    const controller = new AbortController();
    const c = createHfSearchClient({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    });

    const pending = c.listFiles('a/b', controller.signal);
    controller.abort();

    await expect(pending).rejects.toBeInstanceOf(HfSearchError);
  });
});

describe('createHfSearchClient.getModelInfo (F1-3 후속)', () => {
  it('저장소 하나를 검색과 같은 필드로 읽는다', async () => {
    const seen: string[] = [];
    const c = client(() => Response.json({ id: 'a/b-GGUF' }), seen);

    await expect(c.getModelInfo('a/b-GGUF')).resolves.toEqual({
      id: 'a/b-GGUF',
    });
    const url = new URL(seen[0]!);
    expect(url.pathname).toBe('/api/models/a/b-GGUF');
    expect(url.searchParams.getAll('expand[]')).toContain('gguf');
  });

  it.each([401, 403, 404])('%i이면 null', async (status) => {
    const c = client(() => new Response('', { status }));
    await expect(c.getModelInfo('a/b')).resolves.toBeNull();
  });

  it('실패하면 상태 코드를 함께 던진다(연결 실패는 null)', async () => {
    await expect(
      client(() => new Response('', { status: 429 })).getModelInfo('a/b'),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      createHfSearchClient({
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      }).getModelInfo('a/b'),
    ).rejects.toMatchObject({ status: null });
  });
});
