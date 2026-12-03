import { describe, expect, it, vi } from 'vitest';
import {
  checkHfModelUpdate,
  HF_HUB_BASE_URL,
  HfHubError,
  type HfFetchFn,
  type HfHubErrorCode,
} from './hf-hub';

function createJsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

async function expectHfHubError(
  promise: Promise<unknown>,
  expectedCode: HfHubErrorCode,
): Promise<HfHubError> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(HfHubError);
    if (error instanceof HfHubError) {
      expect(error.code).toBe(expectedCode);
      return error;
    }
  }
  throw new Error(`예상한 HfHubError(${expectedCode})가 발생하지 않았습니다.`);
}

describe('hf-hub 어댑터', () => {
  it('installedRevision이 null이면 fetch 호출 없이 즉시 단축 반환한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>();

    const result = await checkHfModelUpdate(
      {
        repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
        installedRevision: null,
        quantization: 'Q4_K_M',
      },
      { fetchFn },
    );

    expect(fetchFn).not.toHaveBeenCalled();
    expect(result).toEqual({
      installedRevision: null,
      latestRevision: null,
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
    });
  });

  it('1차 조회의 sha가 installedRevision과 일치하면 1회 요청만으로 hasUpdate=false를 반환한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({ sha: 'rev-111' }),
    );

    const result = await checkHfModelUpdate(
      {
        repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
        installedRevision: 'rev-111',
        quantization: 'Q4_K_M',
      },
      { fetchFn },
    );

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      `${HF_HUB_BASE_URL}/api/models/Qwen/Qwen2.5-7B-Instruct-GGUF`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result).toEqual({
      installedRevision: 'rev-111',
      latestRevision: 'rev-111',
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
    });
  });

  it('sha가 달라도 paths-info의 lfs.oid가 같으면(README 등 타 파일 변경) hasUpdate=false를 반환한다', async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];

    const fetchFn = vi.fn<HfFetchFn>(async (url, init) => {
      const method = init?.method ?? 'GET';
      const parsedBody =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, body: parsedBody });

      if (url.endsWith('/api/models/bartowski/Llama-3.1-8B-Instruct-GGUF')) {
        return createJsonResponse({ sha: 'rev-new' });
      }
      if (url.includes('/paths-info/rev-old')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'Llama-3.1-8B-Instruct-Q4_K_M.gguf',
            oid: 'pointer-oid-old',
            size: 4_920_000_000,
            lfs: { oid: 'lfs-sha256-same', size: 4_920_000_000 },
          },
        ]);
      }
      if (url.includes('/paths-info/rev-new')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'Llama-3.1-8B-Instruct-Q4_K_M.gguf',
            oid: 'pointer-oid-new',
            size: 4_920_000_000,
            lfs: { oid: 'lfs-sha256-same', size: 4_920_000_000 },
          },
        ]);
      }
      return createJsonResponse({}, 404);
    });

    const result = await checkHfModelUpdate(
      {
        repoId: 'bartowski/Llama-3.1-8B-Instruct-GGUF',
        installedRevision: 'rev-old',
        filePath: 'Llama-3.1-8B-Instruct-Q4_K_M.gguf',
      },
      { fetchFn },
    );

    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(requests[1]).toEqual({
      url: `${HF_HUB_BASE_URL}/api/models/bartowski/Llama-3.1-8B-Instruct-GGUF/paths-info/rev-old`,
      method: 'POST',
      body: { paths: ['Llama-3.1-8B-Instruct-Q4_K_M.gguf'] },
    });
    expect(requests[2]).toEqual({
      url: `${HF_HUB_BASE_URL}/api/models/bartowski/Llama-3.1-8B-Instruct-GGUF/paths-info/rev-new`,
      method: 'POST',
      body: { paths: ['Llama-3.1-8B-Instruct-Q4_K_M.gguf'] },
    });
    expect(result).toEqual({
      installedRevision: 'rev-old',
      latestRevision: 'rev-new',
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
    });
  });

  it('paths-info에서 대상 파일의 lfs.oid가 변경되면 hasUpdate=true와 변경 파일·크기를 반환한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/bartowski/Llama-3.1-8B-Instruct-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/paths-info/rev-1')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'model-Q4_K_M.gguf',
            oid: 'git-oid-1',
            size: 4_000_000_000,
            lfs: { oid: 'lfs-oid-1', size: 4_000_000_000 },
          },
        ]);
      }
      if (url.includes('/paths-info/rev-2')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'model-Q4_K_M.gguf',
            oid: 'git-oid-2',
            size: 4_123_456_789,
            lfs: { oid: 'lfs-oid-2', size: 4_123_456_789 },
          },
        ]);
      }
      return createJsonResponse({}, 404);
    });

    const result = await checkHfModelUpdate(
      {
        repoId: 'bartowski/Llama-3.1-8B-Instruct-GGUF',
        installedRevision: 'rev-1',
        filePath: 'model-Q4_K_M.gguf',
      },
      { fetchFn },
    );

    expect(result).toEqual({
      installedRevision: 'rev-1',
      latestRevision: 'rev-2',
      hasUpdate: true,
      changedFiles: [
        {
          fileName: 'model-Q4_K_M.gguf',
          sizeBytes: 4_123_456_789,
        },
      ],
      downloadSizeBytes: 4_123_456_789,
    });
  });

  it('paths-info에서 대상 파일이 최신 리비전에서 삭제되었거나 non-LFS oid 비교 시 올바르게 처리한다', async () => {
    const deletedFetch = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/repo')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/paths-info/rev-1')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'model-Q4_K_M.gguf',
            oid: 'git-1',
            size: 1000,
            lfs: { oid: 'lfs-1', size: 1000 },
          },
        ]);
      }
      return createJsonResponse([]);
    });

    const deletedResult = await checkHfModelUpdate(
      {
        repoId: 'org/repo',
        installedRevision: 'rev-1',
        filePath: 'model-Q4_K_M.gguf',
      },
      { fetchFn: deletedFetch },
    );

    expect(deletedResult).toEqual({
      installedRevision: 'rev-1',
      latestRevision: 'rev-2',
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
    });

    const nonLfsFetch = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/repo')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/paths-info/rev-1')) {
        return createJsonResponse([
          { type: 'file', path: 'small.gguf', oid: 'oid-a', size: 512 },
        ]);
      }
      return createJsonResponse([
        { type: 'file', path: 'small.gguf', oid: 'oid-b', size: 1024 },
      ]);
    });

    const nonLfsResult = await checkHfModelUpdate(
      {
        repoId: 'org/repo',
        installedRevision: 'rev-1',
        filePath: 'small.gguf',
      },
      { fetchFn: nonLfsFetch },
    );

    expect(nonLfsResult).toEqual({
      installedRevision: 'rev-1',
      latestRevision: 'rev-2',
      hasUpdate: true,
      changedFiles: [{ fileName: 'small.gguf', sizeBytes: 1024 }],
      downloadSizeBytes: 1024,
    });
  });

  it('tree?recursive=true에서 양자화 토큰 경계를 준수해 분할 GGUF 변경분만 집계하고 유사 양자화 오매칭을 방지한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/Qwen/Qwen2.5-72B-Instruct-GGUF')) {
        return createJsonResponse({ sha: 'rev-latest' });
      }
      if (url.includes('/tree/rev-installed?recursive=true')) {
        return createJsonResponse([
          { type: 'directory', oid: 'dir-1', path: 'Q4_K_M' },
          {
            type: 'file',
            path: 'Q4_K_M/README.md',
            oid: 'readme-1',
            size: 1200,
          },
          {
            type: 'file',
            path: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00001-of-00002.gguf',
            oid: 'ptr-1',
            size: 20_000_000_000,
            lfs: { oid: 'lfs-shard-1-same', size: 20_000_000_000 },
          },
          {
            type: 'file',
            path: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00002-of-00002.gguf',
            oid: 'ptr-2',
            size: 21_000_000_000,
            lfs: { oid: 'lfs-shard-2-old', size: 21_000_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-Q4_K_M_XL.gguf',
            oid: 'ptr-xl-1',
            size: 25_000_000_000,
            lfs: { oid: 'lfs-xl-old', size: 25_000_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-Q4_K_S.gguf',
            oid: 'ptr-s-1',
            size: 19_000_000_000,
            lfs: { oid: 'lfs-s-old', size: 19_000_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-IQ4_K_M.gguf',
            oid: 'ptr-iq-1',
            size: 18_000_000_000,
            lfs: { oid: 'lfs-iq-old', size: 18_000_000_000 },
          },
        ]);
      }
      if (url.includes('/tree/rev-latest?recursive=true')) {
        return createJsonResponse([
          { type: 'directory', oid: 'dir-2', path: 'Q4_K_M' },
          {
            type: 'file',
            path: 'Q4_K_M/README.md',
            oid: 'readme-2',
            size: 1500,
          },
          {
            type: 'file',
            path: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00001-of-00002.gguf',
            oid: 'ptr-1b',
            size: 20_000_000_000,
            lfs: { oid: 'lfs-shard-1-same', size: 20_000_000_000 },
          },
          {
            type: 'file',
            path: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00002-of-00002.gguf',
            oid: 'ptr-2b',
            size: 21_500_000_000,
            lfs: { oid: 'lfs-shard-2-new', size: 21_500_000_000 },
          },
          {
            type: 'file',
            path: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00003-of-00003.gguf',
            oid: 'ptr-3b',
            size: 5_000_000_000,
            lfs: { oid: 'lfs-shard-3-added', size: 5_000_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-Q4_K_M_XL.gguf',
            oid: 'ptr-xl-2',
            size: 26_000_000_000,
            lfs: { oid: 'lfs-xl-changed', size: 26_000_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-Q4_K_S.gguf',
            oid: 'ptr-s-2',
            size: 19_500_000_000,
            lfs: { oid: 'lfs-s-changed', size: 19_500_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-IQ4_K_M.gguf',
            oid: 'ptr-iq-2',
            size: 18_500_000_000,
            lfs: { oid: 'lfs-iq-changed', size: 18_500_000_000 },
          },
          {
            type: 'file',
            path: 'qwen2.5-72b-instruct-Q4_K_M.gguf.sha256',
            oid: 'sha-file',
            size: 64,
          },
        ]);
      }
      return createJsonResponse({}, 404);
    });

    const result = await checkHfModelUpdate(
      {
        repoId: 'Qwen/Qwen2.5-72B-Instruct-GGUF',
        installedRevision: 'rev-installed',
        quantization: 'Q4_K_M',
      },
      { fetchFn },
    );

    expect(result).toEqual({
      installedRevision: 'rev-installed',
      latestRevision: 'rev-latest',
      hasUpdate: true,
      changedFiles: [
        {
          fileName: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00002-of-00002.gguf',
          sizeBytes: 21_500_000_000,
        },
        {
          fileName: 'Q4_K_M/qwen2.5-72b-instruct-q4_k_m-00003-of-00003.gguf',
          sizeBytes: 5_000_000_000,
        },
      ],
      downloadSizeBytes: 26_500_000_000,
    });
  });

  it('tree?recursive=true에서 대상 양자화 파일은 동일하고 타 양자화만 변경된 경우 hasUpdate=false를 반환한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/model-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/tree/rev-1?recursive=true')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'model-Q4_K_M.gguf',
            oid: 'o1',
            size: 1000,
            lfs: { oid: 'same', size: 1000 },
          },
          {
            type: 'file',
            path: 'model-Q4_K_M_XL.gguf',
            oid: 'xl1',
            size: 2000,
            lfs: { oid: 'xl-old', size: 2000 },
          },
        ]);
      }
      if (url.includes('/tree/rev-2?recursive=true')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'model-Q4_K_M.gguf',
            oid: 'o2',
            size: 1000,
            lfs: { oid: 'same', size: 1000 },
          },
          {
            type: 'file',
            path: 'model-Q4_K_M_XL.gguf',
            oid: 'xl2',
            size: 2500,
            lfs: { oid: 'xl-new', size: 2500 },
          },
        ]);
      }
      return createJsonResponse({}, 404);
    });

    const result = await checkHfModelUpdate(
      {
        repoId: 'org/model-GGUF',
        installedRevision: 'rev-1',
        quantization: 'Q4_K_M',
      },
      { fetchFn },
    );

    expect(result).toEqual({
      installedRevision: 'rev-1',
      latestRevision: 'rev-2',
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
    });
  });

  it('변경 파일 크기 합계가 Number.MAX_SAFE_INTEGER를 초과하면 NETWORK_UNAVAILABLE을 던진다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/huge-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/tree/rev-1?recursive=true')) {
        return createJsonResponse([]);
      }
      if (url.includes('/tree/rev-2?recursive=true')) {
        return createJsonResponse([
          {
            type: 'file',
            path: 'huge-Q4_K_M-00001-of-00002.gguf',
            oid: 'o1',
            size: Number.MAX_SAFE_INTEGER,
          },
          {
            type: 'file',
            path: 'huge-Q4_K_M-00002-of-00002.gguf',
            oid: 'o2',
            size: 1,
          },
        ]);
      }
      return createJsonResponse({}, 404);
    });

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/huge-GGUF',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn },
      ),
      'NETWORK_UNAVAILABLE',
    );
  });

  it('token이 제공되면 Authorization Bearer 헤더를 주입하고 오류 메시지에 토큰을 노출하지 않는다', async () => {
    const secretToken = 'hf_super_secret_token_12345';
    const capturedAuthHeaders: Array<string | null> = [];

    const fetchFn = vi.fn<HfFetchFn>(async (url, init) => {
      capturedAuthHeaders.push(new Headers(init?.headers).get('Authorization'));
      if (url.endsWith('/api/models/org/private-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      return createJsonResponse({}, 500);
    });

    const err = await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/private-GGUF',
          installedRevision: 'rev-1',
          filePath: 'model.gguf',
        },
        {
          fetchFn,
          token: secretToken,
          baseUrl: 'https://hub.example.com/',
        },
      ),
      'NETWORK_UNAVAILABLE',
    );

    expect(capturedAuthHeaders.length).toBeGreaterThanOrEqual(2);
    for (const header of capturedAuthHeaders) {
      expect(header).toBe(`Bearer ${secretToken}`);
    }
    expect(err.message).not.toContain(secretToken);
  });

  it('HTTP 429 응답 시 UPSTREAM_RATE_LIMITED와 Retry-After 정수 초를 반환한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({ error: 'rate limit' }, 429, {
        'Retry-After': '120',
      }),
    );

    const err = await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn },
      ),
      'UPSTREAM_RATE_LIMITED',
    );

    expect(err.statusCode).toBe(429);
    expect(err.retryAfterSec).toBe(120);
  });

  it('HTTP 429 응답에 정수가 아닌 Retry-After가 오면 retryAfterSec는 undefined가 된다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({ error: 'rate limit' }, 429, {
        'Retry-After': 'invalid-value',
      }),
    );

    const err = await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn },
      ),
      'UPSTREAM_RATE_LIMITED',
    );

    expect(err.statusCode).toBe(429);
    expect(err.retryAfterSec).toBeUndefined();

    const invalidNumericValues = ['12.5', '-10'];
    for (const rawHeader of invalidNumericValues) {
      const numericInvalidFetch = vi.fn<HfFetchFn>(async () =>
        createJsonResponse({ error: 'rate limit' }, 429, {
          'Retry-After': rawHeader,
        }),
      );
      const numericErr = await expectHfHubError(
        checkHfModelUpdate(
          {
            repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
            installedRevision: 'rev-1',
            quantization: 'Q4_K_M',
          },
          { fetchFn: numericInvalidFetch },
        ),
        'UPSTREAM_RATE_LIMITED',
      );
      expect(numericErr.retryAfterSec).toBeUndefined();
    }
  });

  it('HTTP 429 응답의 Retry-After HTTP-date 문자열을 남은 초(과거 시각이면 0)로 파싱한다', async () => {
    const fixedNowMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNowMs);
    try {
      const futureDate = new Date(fixedNowMs + 60_000).toUTCString();
      const futureFetch = vi.fn<HfFetchFn>(async () =>
        createJsonResponse({ error: 'rate limit' }, 429, {
          'Retry-After': futureDate,
        }),
      );
      const futureErr = await expectHfHubError(
        checkHfModelUpdate(
          {
            repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
            installedRevision: 'rev-1',
            quantization: 'Q4_K_M',
          },
          { fetchFn: futureFetch },
        ),
        'UPSTREAM_RATE_LIMITED',
      );
      expect(futureErr.retryAfterSec).toBe(60);

      const pastFetch = vi.fn<HfFetchFn>(async () =>
        createJsonResponse({ error: 'rate limit' }, 429, {
          'Retry-After': 'Wed, 21 Oct 2015 07:28:00 GMT',
        }),
      );
      const pastErr = await expectHfHubError(
        checkHfModelUpdate(
          {
            repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
            installedRevision: 'rev-1',
            quantization: 'Q4_K_M',
          },
          { fetchFn: pastFetch },
        ),
        'UPSTREAM_RATE_LIMITED',
      );
      expect(pastErr.retryAfterSec).toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('네트워크 오류·기타 HTTP 오류·비정상 JSON을 NETWORK_UNAVAILABLE로 매핑한다', async () => {
    const networkFailFetch = vi.fn<HfFetchFn>(async () => {
      throw new TypeError('fetch failed');
    });
    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: networkFailFetch },
      ),
      'NETWORK_UNAVAILABLE',
    );

    const serverErrorFetch = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({ error: 'bad gateway' }, 502),
    );
    const serverErr = await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: serverErrorFetch },
      ),
      'NETWORK_UNAVAILABLE',
    );
    expect(serverErr.statusCode).toBe(502);

    const invalidJsonFetch = vi.fn<HfFetchFn>(
      async () => new Response('not-json', { status: 200 }),
    );
    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: invalidJsonFetch },
      ),
      'NETWORK_UNAVAILABLE',
    );

    const missingShaFetch = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({ id: 'org/repo' }, 200),
    );
    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: missingShaFetch },
      ),
      'NETWORK_UNAVAILABLE',
    );
  });

  it('요청 타임아웃 또는 외부 AbortSignal 중단 시 NETWORK_UNAVAILABLE을 던진다', async () => {
    const hangingFetch = vi.fn<HfFetchFn>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: hangingFetch, timeoutMs: 15 },
      ),
      'NETWORK_UNAVAILABLE',
    );

    const signalIgnoringFetch = vi.fn<HfFetchFn>(
      () => new Promise<Response>(() => {}),
    );
    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: signalIgnoringFetch, timeoutMs: 15 },
      ),
      'NETWORK_UNAVAILABLE',
    );

    const externalController = new AbortController();
    externalController.abort();

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: hangingFetch, signal: externalController.signal },
      ),
      'NETWORK_UNAVAILABLE',
    );
  });

  it('응답 헤더 수신 후 response.json() 지연·외부 signal 중단 시 타임아웃/중단 NETWORK_UNAVAILABLE을 던진다', async () => {
    const delayedBodyFetch = vi.fn<HfFetchFn>(async () => {
      const response = new Response(null, { status: 200 });
      response.json = () => new Promise<never>(() => {});
      return response;
    });

    const timeoutErr = await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: delayedBodyFetch, timeoutMs: 15 },
      ),
      'NETWORK_UNAVAILABLE',
    );
    expect(timeoutErr.message).toContain('시간이 초과');

    const externalController = new AbortController();
    const abortingBodyFetch = vi.fn<HfFetchFn>(async () => {
      const response = new Response(null, { status: 200 });
      response.json = () =>
        new Promise<never>((_resolve, reject) => {
          externalController.signal.addEventListener(
            'abort',
            () => {
              reject(new Error('stream aborted'));
            },
            { once: true },
          );
          setTimeout(() => {
            externalController.abort();
          }, 5);
        });
      return response;
    });

    const abortErr = await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
          quantization: 'Q4_K_M',
        },
        { fetchFn: abortingBodyFetch, signal: externalController.signal },
      ),
      'NETWORK_UNAVAILABLE',
    );
    expect(abortErr.message).toContain('중단');
  });

  it('잘못된 repoId, 공백 installedRevision, filePath/quantization 모두 누락 시 VALIDATION_ERROR를 던진다', async () => {
    const fetchFn = vi.fn<HfFetchFn>();
    const invalidRepoIds = [
      '',
      '   ',
      'owner',
      'owner/repo/extra',
      '/repo',
      'owner/',
      'owner/../repo',
      '../repo',
      'owner/..',
      'owner/my repo',
      ' owner/repo',
      'owner/.',
    ];

    for (const repoId of invalidRepoIds) {
      await expectHfHubError(
        checkHfModelUpdate(
          {
            repoId,
            installedRevision: 'rev-1',
            quantization: 'Q4_K_M',
          },
          { fetchFn },
        ),
        'VALIDATION_ERROR',
      );
    }

    const invalidRevisions = [
      '',
      '   ',
      '..',
      '.',
      'rev 1',
      ' rev-1',
      'main/sub',
      'main\\sub',
      'rev\u0000',
      'rev\u007f',
    ];

    for (const installedRevision of invalidRevisions) {
      await expectHfHubError(
        checkHfModelUpdate(
          {
            repoId: 'org/repo',
            installedRevision,
            quantization: 'Q4_K_M',
          },
          { fetchFn },
        ),
        'VALIDATION_ERROR',
      );
    }

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/repo',
          installedRevision: 'rev-1',
        },
        { fetchFn },
      ),
      'VALIDATION_ERROR',
    );

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'invalid-repo',
          installedRevision: null,
        },
        { fetchFn },
      ),
      'VALIDATION_ERROR',
    );

    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('응답 sha가 ..·.·슬래시·공백·제어문자 등 비정상 값이면 NETWORK_UNAVAILABLE을 던진다', async () => {
    const invalidShas = ['..', '.', 'a/b', 'a\\b', 'rev 2', 'rev\u0000'];

    for (const sha of invalidShas) {
      const fetchFn = vi.fn<HfFetchFn>(async () => createJsonResponse({ sha }));
      await expectHfHubError(
        checkHfModelUpdate(
          {
            repoId: 'org/repo',
            installedRevision: 'rev-1',
            quantization: 'Q4_K_M',
          },
          { fetchFn },
        ),
        'NETWORK_UNAVAILABLE',
      );
    }
  });

  it('Q4_K는 Q4_K_M에, Q4_XS는 IQ4_XS에, Q4_K_M은 Q4_K_M2에 오매칭되지 않고 밑줄 구분 GGUF는 매칭한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/quant-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/tree/rev-1?recursive=true')) {
        return createJsonResponse([]);
      }
      return createJsonResponse([
        {
          type: 'file',
          path: 'model-Q4_K_M.gguf',
          oid: 'o1',
          size: 1000,
          lfs: { oid: 'l1', size: 1000 },
        },
        {
          type: 'file',
          path: 'model-Q4_K_M2.gguf',
          oid: 'o-m2',
          size: 1500,
          lfs: { oid: 'l-m2', size: 1500 },
        },
        {
          type: 'file',
          path: 'model-IQ4_XS.gguf',
          oid: 'o2',
          size: 2000,
          lfs: { oid: 'l2', size: 2000 },
        },
      ]);
    });

    const q4kResult = await checkHfModelUpdate(
      {
        repoId: 'org/quant-GGUF',
        installedRevision: 'rev-1',
        quantization: 'Q4_K',
      },
      { fetchFn },
    );
    expect(q4kResult.hasUpdate).toBe(false);

    const q4xsResult = await checkHfModelUpdate(
      {
        repoId: 'org/quant-GGUF',
        installedRevision: 'rev-1',
        quantization: 'Q4_XS',
      },
      { fetchFn },
    );
    expect(q4xsResult.hasUpdate).toBe(false);

    const q4kmResult = await checkHfModelUpdate(
      {
        repoId: 'org/quant-GGUF',
        installedRevision: 'rev-1',
        quantization: 'Q4_K_M',
      },
      { fetchFn },
    );
    expect(q4kmResult.changedFiles).toEqual([
      { fileName: 'model-Q4_K_M.gguf', sizeBytes: 1000 },
    ]);

    const underscoreFetch = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/underscore-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/tree/rev-1?recursive=true')) {
        return createJsonResponse([]);
      }
      return createJsonResponse([
        {
          type: 'file',
          path: 'llama3_8b_Q4_K_M.gguf',
          oid: 'u1',
          size: 100,
          lfs: { oid: 'lu1', size: 100 },
        },
        {
          type: 'file',
          path: 'model-Q4_K_M_00001_of_00002.gguf',
          oid: 'u2',
          size: 200,
          lfs: { oid: 'lu2', size: 200 },
        },
        {
          type: 'file',
          path: 'llama3_8b_Q4_K_M_XL.gguf',
          oid: 'u3',
          size: 300,
          lfs: { oid: 'lu3', size: 300 },
        },
      ]);
    });

    const underscoreResult = await checkHfModelUpdate(
      {
        repoId: 'org/underscore-GGUF',
        installedRevision: 'rev-1',
        quantization: 'Q4_K_M',
      },
      { fetchFn: underscoreFetch },
    );
    expect(underscoreResult.changedFiles).toEqual([
      { fileName: 'llama3_8b_Q4_K_M.gguf', sizeBytes: 100 },
      { fileName: 'model-Q4_K_M_00001_of_00002.gguf', sizeBytes: 200 },
    ]);
    expect(underscoreResult.downloadSizeBytes).toBe(300);
  });

  it('양자화 문자열에 정규식 메타문자(Q4.K+M)가 포함되어도 안전하게 이스케이프하여 매칭한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/meta-GGUF')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/tree/rev-1?recursive=true')) {
        return createJsonResponse([]);
      }
      return createJsonResponse([
        {
          type: 'file',
          path: 'model-Q4.K+M.gguf',
          oid: 'm1',
          size: 500,
          lfs: { oid: 'lm1', size: 500 },
        },
        {
          type: 'file',
          path: 'model-Q4xKMM.gguf',
          oid: 'm2',
          size: 600,
          lfs: { oid: 'lm2', size: 600 },
        },
      ]);
    });

    const result = await checkHfModelUpdate(
      {
        repoId: 'org/meta-GGUF',
        installedRevision: 'rev-1',
        quantization: 'Q4.K+M',
      },
      { fetchFn },
    );

    expect(result.changedFiles).toEqual([
      { fileName: 'model-Q4.K+M.gguf', sizeBytes: 500 },
    ]);
    expect(result.downloadSizeBytes).toBe(500);
  });

  it('raw.size가 null이어도 유효한 lfs.size를 사용하고 공백만 있는 oid/lfs.oid는 거부한다', async () => {
    const validLfsFetch = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/null-size')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/paths-info/rev-1')) {
        return createJsonResponse([]);
      }
      return createJsonResponse([
        {
          type: 'file',
          path: 'model-Q4_K_M.gguf',
          oid: 'git-oid',
          size: null,
          lfs: { oid: 'lfs-oid-valid', size: 4_096 },
        },
      ]);
    });

    const validResult = await checkHfModelUpdate(
      {
        repoId: 'org/null-size',
        installedRevision: 'rev-1',
        filePath: 'model-Q4_K_M.gguf',
      },
      { fetchFn: validLfsFetch },
    );
    expect(validResult.hasUpdate).toBe(true);
    expect(validResult.changedFiles).toEqual([
      { fileName: 'model-Q4_K_M.gguf', sizeBytes: 4_096 },
    ]);

    const blankOidFetch = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/blank-oid')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/paths-info/rev-1')) {
        return createJsonResponse([]);
      }
      return createJsonResponse([
        {
          type: 'file',
          path: 'model-Q4_K_M.gguf',
          oid: '   ',
          size: 1000,
        },
      ]);
    });

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/blank-oid',
          installedRevision: 'rev-1',
          filePath: 'model-Q4_K_M.gguf',
        },
        { fetchFn: blankOidFetch },
      ),
      'NETWORK_UNAVAILABLE',
    );

    const blankLfsOidFetch = vi.fn<HfFetchFn>(async (url) => {
      if (url.endsWith('/api/models/org/blank-lfs-oid')) {
        return createJsonResponse({ sha: 'rev-2' });
      }
      if (url.includes('/paths-info/rev-1')) {
        return createJsonResponse([]);
      }
      return createJsonResponse([
        {
          type: 'file',
          path: 'model-Q4_K_M.gguf',
          oid: 'valid-git-oid',
          size: 1000,
          lfs: { oid: '   ', size: 1000 },
        },
      ]);
    });

    await expectHfHubError(
      checkHfModelUpdate(
        {
          repoId: 'org/blank-lfs-oid',
          installedRevision: 'rev-1',
          filePath: 'model-Q4_K_M.gguf',
        },
        { fetchFn: blankLfsOidFetch },
      ),
      'NETWORK_UNAVAILABLE',
    );
  });
});
