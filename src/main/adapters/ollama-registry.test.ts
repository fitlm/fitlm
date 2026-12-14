import { describe, expect, it } from 'vitest';
import {
  createOllamaRegistryClient,
  normalizeOllamaDigest,
  OllamaRegistryError,
  parseOllamaRegistryRef,
  type OllamaRegistryRef,
} from './ollama-registry';

const BASE = 'https://registry.test';
const REF: OllamaRegistryRef = {
  namespace: 'library',
  model: 'qwen3',
  tag: '0.6b',
};
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);
const LIST_TYPE = 'application/vnd.ollama.manifest.list.v2+json';
const MANIFEST_TYPE = 'application/vnd.docker.distribution.manifest.v2+json';
// 레지스트리 manifest에는 만든 사람의 경로가 from으로 들어 있다. 결과·오류에 나오면 안 된다.
const MAKER_PATH = '/home/maker/blobs/model.gguf';

const MANIFEST_BODY = {
  schemaVersion: 2,
  mediaType: MANIFEST_TYPE,
  config: { mediaType: 'application/vnd.docker.container.image.v1+json' },
  layers: [
    {
      mediaType: 'application/vnd.ollama.image.model',
      digest: `sha256:${DIGEST_A}`,
      size: 522_640_096,
      from: MAKER_PATH,
    },
    {
      mediaType: 'application/vnd.ollama.image.template',
      digest: `sha256:${DIGEST_B}`,
      size: 1723,
    },
  ],
};

const LIST_BODY = {
  schemaVersion: 2,
  mediaType: LIST_TYPE,
  manifests: [
    {
      mediaType: MANIFEST_TYPE,
      digest: `sha256:${DIGEST_B}`,
      runner: 'llamacpp',
      format: 'gguf',
    },
    {
      mediaType: MANIFEST_TYPE,
      digest: `sha256:${DIGEST_C.toUpperCase()}`,
      runner: 'mlx',
      format: 'safetensors',
    },
  ],
};

type Call = { url: string; init?: RequestInit };

function clientReturning(make: () => Response, calls: Call[] = []) {
  return createOllamaRegistryClient({
    baseUrl: BASE,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return make();
    },
  });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function expectRegistryError(promise: Promise<unknown>, code: string) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(OllamaRegistryError);
  expect(error).toMatchObject({ code });
  return error as OllamaRegistryError;
}

describe('parseOllamaRegistryRef', () => {
  it('이름공간과 태그를 생략하면 library와 latest다', () => {
    expect(parseOllamaRegistryRef('qwen3:0.6b')).toEqual(REF);
    expect(parseOllamaRegistryRef('qwen3')).toEqual({
      namespace: 'library',
      model: 'qwen3',
      tag: 'latest',
    });
  });

  it('이름공간이 있는 이름과 공개 레지스트리 호스트가 붙은 이름을 읽는다', () => {
    expect(parseOllamaRegistryRef('huihui_ai/qwen3-abliterated:0.6b')).toEqual({
      namespace: 'huihui_ai',
      model: 'qwen3-abliterated',
      tag: '0.6b',
    });
    expect(
      parseOllamaRegistryRef('Registry.Ollama.AI/library/qwen3:0.6b'),
    ).toEqual(REF);
  });

  it('대소문자는 원문 그대로 두고 앞뒤 공백만 뗀다', () => {
    expect(parseOllamaRegistryRef(' Qwen3:8B-Q4_K_M ')).toEqual({
      namespace: 'library',
      model: 'Qwen3',
      tag: '8B-Q4_K_M',
    });
  });

  it('다른 호스트(hf.co, 포트가 붙은 개인 레지스트리)와 형식이 틀린 이름은 null이다', () => {
    for (const name of [
      'hf.co/unsloth/Qwen3-1.7B-GGUF:Q4_K_M',
      'example.com:5000/team/model:v1',
      'example.com:5000/team/model',
      'a/b/c/d:tag',
      'qwen3:',
      '',
      '/qwen3:1b',
      'qwen 3:1b',
      `qwen3@sha256:${DIGEST_A}`,
      'qwen3:../x',
    ]) {
      expect(parseOllamaRegistryRef(name), name).toBeNull();
    }
  });
});

describe('normalizeOllamaDigest', () => {
  it('sha256 접두어와 대문자를 정리한다', () => {
    expect(normalizeOllamaDigest(DIGEST_A)).toBe(DIGEST_A);
    expect(normalizeOllamaDigest(`sha256:${DIGEST_A.toUpperCase()}`)).toBe(
      DIGEST_A,
    );
    expect(normalizeOllamaDigest(`sha256-${DIGEST_A}`)).toBe(DIGEST_A);
  });

  it('64자 16진수가 아니면 null이다', () => {
    for (const value of [
      null,
      undefined,
      1,
      '',
      'abc',
      `${DIGEST_A}0`,
      'g'.repeat(64),
    ]) {
      expect(normalizeOllamaDigest(value)).toBeNull();
    }
  });
});

describe('createOllamaRegistryClient.headDigest', () => {
  it('Accept·User-Agent를 정하지 않은 HEAD로 태그 digest를 읽는다', async () => {
    const calls: Call[] = [];
    const client = clientReturning(
      () =>
        new Response(null, {
          status: 200,
          headers: { 'Ollama-Content-Digest': DIGEST_A },
        }),
      calls,
    );

    expect(await client.headDigest(REF)).toBe(DIGEST_A);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/v2/library/qwen3/manifests/0.6b`);
    expect(calls[0]?.init?.method).toBe('HEAD');
    // 기본 Accept(*/*)면 list 태그도 llamacpp 자식 digest를 준다. ollama/ User-Agent는 GET을 401로 만든다
    expect(calls[0]?.init?.headers).toBeUndefined();
  });

  it('태그가 없거나 접근할 수 없으면(401·403·404) null이다', async () => {
    for (const status of [401, 403, 404]) {
      const client = clientReturning(
        () => new Response('404 page not found', { status }),
      );
      expect(await client.headDigest(REF), String(status)).toBeNull();
    }
  });

  it('429는 UPSTREAM_RATE_LIMITED, 그 밖의 HTTP 오류는 NETWORK_UNAVAILABLE이다', async () => {
    await expectRegistryError(
      clientReturning(() => new Response(null, { status: 429 })).headDigest(
        REF,
      ),
      'UPSTREAM_RATE_LIMITED',
    );
    for (const status of [400, 500, 502, 503]) {
      const error = await expectRegistryError(
        clientReturning(() => new Response(null, { status })).headDigest(REF),
        'NETWORK_UNAVAILABLE',
      );
      expect(error.statusCode).toBe(status);
    }
  });

  it('digest 헤더가 없거나 형식이 다르면 NETWORK_UNAVAILABLE이다', async () => {
    const cases: Record<string, string>[] = [
      {},
      { 'ollama-content-digest': 'abc' },
    ];
    for (const headers of cases) {
      await expectRegistryError(
        clientReturning(
          () => new Response(null, { status: 200, headers }),
        ).headDigest(REF),
        'NETWORK_UNAVAILABLE',
      );
    }
  });

  it('연결 실패는 NETWORK_UNAVAILABLE이다', async () => {
    const client = createOllamaRegistryClient({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });

    await expectRegistryError(client.headDigest(REF), 'NETWORK_UNAVAILABLE');
  });

  it('신호를 무시하고 멈춘 요청도 제한 시간에 NETWORK_UNAVAILABLE로 끝낸다', async () => {
    const client = createOllamaRegistryClient({
      timeoutMs: 10,
      fetch: () => new Promise<Response>(() => {}),
    });

    const error = await expectRegistryError(
      client.headDigest(REF),
      'NETWORK_UNAVAILABLE',
    );
    expect(error.message).toContain('응답하지 않습니다');
  });

  it('기본 주소는 registry.ollama.ai다', async () => {
    const calls: Call[] = [];
    const client = createOllamaRegistryClient({
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(null, { status: 404 });
      },
    });

    await client.headDigest(REF);
    expect(calls[0]?.url).toBe(
      'https://registry.ollama.ai/v2/library/qwen3/manifests/0.6b',
    );
  });
});

describe('createOllamaRegistryClient.getManifestOrList', () => {
  it('list Accept로 GET하고 list 태그는 자식 digest를 돌려준다', async () => {
    const calls: Call[] = [];
    const client = clientReturning(() => json(LIST_BODY), calls);

    expect(await client.getManifestOrList(REF)).toEqual({
      kind: 'list',
      childDigests: [DIGEST_B, DIGEST_C],
    });
    expect(calls[0]?.init?.method).toBe('GET');
    const accept = new Headers(calls[0]?.init?.headers).get('accept');
    expect(accept).toContain(LIST_TYPE);
    expect(accept).toContain(MANIFEST_TYPE);
  });

  it('일반 태그는 레이어만 읽고 from(만든 사람의 경로)은 버린다', async () => {
    const client = clientReturning(() => json(MANIFEST_BODY));

    const result = await client.getManifestOrList(REF);

    expect(result).toEqual({
      kind: 'manifest',
      layers: [
        {
          mediaType: 'application/vnd.ollama.image.model',
          digest: DIGEST_A,
          sizeBytes: 522_640_096,
        },
        {
          mediaType: 'application/vnd.ollama.image.template',
          digest: DIGEST_B,
          sizeBytes: 1723,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(MAKER_PATH);
  });

  it('없는 태그는 null이다', async () => {
    const client = clientReturning(() =>
      json({ errors: [{ code: 'MANIFEST_UNKNOWN' }] }, 404),
    );

    expect(await client.getManifestOrList(REF)).toBeNull();
  });

  it('형식이 다른 본문은 NETWORK_UNAVAILABLE이고 오류에 본문을 싣지 않는다', async () => {
    const layer = MANIFEST_BODY.layers[0];
    for (const body of [
      null,
      { ...MANIFEST_BODY, layers: undefined },
      { ...MANIFEST_BODY, layers: [{ ...layer, size: -1 }] },
      { ...MANIFEST_BODY, layers: [{ ...layer, size: 1.5 }] },
      { ...MANIFEST_BODY, layers: [{ ...layer, digest: 'sha256:abc' }] },
      { ...MANIFEST_BODY, layers: [{ ...layer, mediaType: 1 }] },
      { ...LIST_BODY, manifests: undefined },
      { ...LIST_BODY, manifests: [{ runner: 'llamacpp' }] },
    ]) {
      const error = await expectRegistryError(
        clientReturning(() => json(body)).getManifestOrList(REF),
        'NETWORK_UNAVAILABLE',
      );
      // Error의 message·cause는 JSON.stringify에 나오지 않으므로 필드를 직접 본다
      expect(error.message, JSON.stringify(body)).not.toContain(MAKER_PATH);
      expect(error.cause, JSON.stringify(body)).toBeUndefined();
    }
  });

  it('JSON이 아닌 본문은 파싱 오류(본문 조각이 들어감)를 cause로 남기지 않는다', async () => {
    const error = await expectRegistryError(
      clientReturning(
        () => new Response(`{"from":"${MAKER_PATH}"`, { status: 200 }),
      ).getManifestOrList(REF),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.cause).toBeUndefined();
    expect(error.message).not.toContain(MAKER_PATH);
  });

  it('본문이 멈추면 제한 시간에 NETWORK_UNAVAILABLE로 끝낸다', async () => {
    const client = createOllamaRegistryClient({
      timeoutMs: 10,
      fetch: async () =>
        new Response(new ReadableStream({ start() {} }), { status: 200 }),
    });

    const error = await expectRegistryError(
      client.getManifestOrList(REF),
      'NETWORK_UNAVAILABLE',
    );
    expect(error.message).toContain('응답하지 않습니다');
  });
});

describe('createOllamaRegistryClient.getManifest', () => {
  it('Accept 없이 GET해 일반 manifest를 돌려준다', async () => {
    const calls: Call[] = [];
    const client = clientReturning(() => json(MANIFEST_BODY), calls);

    expect(await client.getManifest(REF)).toMatchObject({
      kind: 'manifest',
      layers: [{ digest: DIGEST_A }, { digest: DIGEST_B }],
    });
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.headers).toBeUndefined();
  });

  it('없는 태그는 null이고, list가 오면 형식이 바뀐 것이라 NETWORK_UNAVAILABLE이다', async () => {
    expect(
      await clientReturning(
        () => new Response(null, { status: 404 }),
      ).getManifest(REF),
    ).toBeNull();
    await expectRegistryError(
      clientReturning(() => json(LIST_BODY)).getManifest(REF),
      'NETWORK_UNAVAILABLE',
    );
  });
});
