import { describe, expect, it } from 'vitest';
import {
  createOllamaClient,
  findOllamaExecutable,
  OllamaError,
  ollamaExecutableCandidates,
} from './ollama';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

async function expectOllamaError(promise: Promise<unknown>, code: string) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(OllamaError);
  expect(error).toMatchObject({ code });
}

describe('createOllamaClient.getVersion', () => {
  it('/api/version 응답의 버전 문자열을 돌려준다', async () => {
    const urls: string[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url) => {
        urls.push(url);
        return jsonResponse({ version: '0.12.3' });
      },
    });

    await expect(client.getVersion()).resolves.toBe('0.12.3');
    expect(urls).toEqual(['http://ollama.test/api/version']);
  });

  it('연결이 거부되면 OLLAMA_UNAVAILABLE', async () => {
    const client = createOllamaClient({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });

    await expectOllamaError(client.getVersion(), 'OLLAMA_UNAVAILABLE');
  });

  it('제한 시간 안에 응답이 없으면 OLLAMA_TIMEOUT', async () => {
    const client = createOllamaClient({
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    await expectOllamaError(client.getVersion(), 'OLLAMA_TIMEOUT');
  });

  it('HTTP 오류 상태면 OLLAMA_UNAVAILABLE', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({}, 500),
    });

    await expectOllamaError(client.getVersion(), 'OLLAMA_UNAVAILABLE');
  });

  it('다른 프로그램이 포트를 쓰고 있어 형식이 다르면 OLLAMA_UNAVAILABLE', async () => {
    const client = createOllamaClient({
      fetch: async () => new Response('<html></html>', { status: 200 }),
    });
    await expectOllamaError(client.getVersion(), 'OLLAMA_UNAVAILABLE');

    const wrongShape = createOllamaClient({
      fetch: async () => jsonResponse({ version: 12 }),
    });
    await expectOllamaError(wrongShape.getVersion(), 'OLLAMA_UNAVAILABLE');
  });
});

describe('createOllamaClient.listModels', () => {
  it('/api/tags의 모델 이름·크기·다이제스트·양자화를 돌려준다', async () => {
    const client = createOllamaClient({
      fetch: async () =>
        jsonResponse({
          models: [
            {
              name: 'qwen2.5:7b',
              size: 4683087332,
              digest: 'sha256:abc',
              details: { quantization_level: 'Q4_K_M' },
            },
            { name: 'llama3.1:latest' },
            {},
          ],
        }),
    });

    await expect(client.listModels()).resolves.toEqual([
      {
        name: 'qwen2.5:7b',
        sizeBytes: 4683087332,
        digest: 'sha256:abc',
        quantization: 'Q4_K_M',
      },
      {
        name: 'llama3.1:latest',
        sizeBytes: null,
        digest: null,
        quantization: null,
      },
    ]);
  });

  it('형식이 다르면 OLLAMA_UNAVAILABLE', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({ items: [] }),
    });

    await expectOllamaError(client.listModels(), 'OLLAMA_UNAVAILABLE');
  });
});

describe('createOllamaClient.generate', () => {
  it('stream false, temperature 0으로 POST하고 응답과 측정값을 돌려준다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return jsonResponse({
          response: 'B',
          eval_count: 3,
          eval_duration: 150_000_000,
        });
      },
    });

    await expect(
      client.generate({ model: 'qwen2.5:7b', prompt: 'Q' }),
    ).resolves.toEqual({
      response: 'B',
      evalCount: 3,
      evalDurationNs: 150_000_000,
    });
    expect(requests[0]?.url).toBe('http://ollama.test/api/generate');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'qwen2.5:7b',
      prompt: 'Q',
      stream: false,
      options: { temperature: 0 },
    });
  });

  it('측정값이 없으면 null', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({ response: 'B' }),
    });

    await expect(client.generate({ model: 'm', prompt: 'Q' })).resolves.toEqual(
      { response: 'B', evalCount: null, evalDurationNs: null },
    );
  });

  it('없는 모델(404)이면 OLLAMA_UNAVAILABLE', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({ error: 'model not found' }, 404),
    });

    await expectOllamaError(
      client.generate({ model: 'm', prompt: 'Q' }),
      'OLLAMA_UNAVAILABLE',
    );
  });

  it('호출한 쪽이 취소하면 Ollama 오류가 아니라 취소 사유를 그대로 던진다', async () => {
    const controller = new AbortController();
    const client = createOllamaClient({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    const pending = client.generate({
      model: 'm',
      prompt: 'Q',
      signal: controller.signal,
    });
    controller.abort();

    const error = await pending.catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(OllamaError);
    expect(error).toMatchObject({ name: 'AbortError' });
  });

  it('취소 신호를 넘겨도 타임아웃은 OLLAMA_TIMEOUT', async () => {
    const client = createOllamaClient({
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    await expectOllamaError(
      client.generate({
        model: 'm',
        prompt: 'Q',
        signal: new AbortController().signal,
      }),
      'OLLAMA_TIMEOUT',
    );
  });
});

describe('ollamaExecutableCandidates', () => {
  it('Windows는 Path 변수와 LOCALAPPDATA 설치 위치를 확인한다', () => {
    const candidates = ollamaExecutableCandidates('win32', {
      Path: 'C:\\Windows;C:\\Tools',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    });

    expect(candidates).toEqual([
      'C:\\Windows\\ollama.exe',
      'C:\\Tools\\ollama.exe',
      'C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe',
    ]);
  });

  it('macOS는 PATH가 비어도 앱 번들과 Homebrew 위치를 확인한다', () => {
    const candidates = ollamaExecutableCandidates('darwin', {
      HOME: '/Users/me',
    });

    expect(candidates).toEqual([
      '/Applications/Ollama.app',
      '/usr/local/bin/ollama',
      '/opt/homebrew/bin/ollama',
      '/Users/me/Applications/Ollama.app',
    ]);
  });

  it('Linux는 PATH와 겹치는 경로를 한 번만 확인한다', () => {
    const candidates = ollamaExecutableCandidates('linux', {
      PATH: '/usr/local/bin::/home/me/bin',
    });

    expect(candidates).toEqual([
      '/usr/local/bin/ollama',
      '/home/me/bin/ollama',
      '/usr/bin/ollama',
      '/snap/bin/ollama',
    ]);
  });
});

describe('findOllamaExecutable', () => {
  it('처음 발견한 경로를 돌려준다', async () => {
    const found = await findOllamaExecutable({
      platform: 'linux',
      env: { PATH: '/a:/b' },
      exists: async (p) => p === '/b/ollama' || p === '/usr/bin/ollama',
    });

    expect(found).toBe('/b/ollama');
  });

  it('아무 데도 없으면 null', async () => {
    const found = await findOllamaExecutable({
      platform: 'darwin',
      env: {},
      exists: async () => false,
    });

    expect(found).toBeNull();
  });
});

// Ollama 스트림처럼 NDJSON을 여러 조각으로 나눠 흘려보내는 응답
function streamResponse(
  chunks: string[],
  options: { gapMs?: number; hang?: boolean } = {},
) {
  const encoder = new TextEncoder();
  return (_url: string, init?: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            const signal = init?.signal;
            signal?.addEventListener('abort', () =>
              controller.error(signal.reason),
            );
            for (const chunk of chunks) {
              if (options.gapMs) {
                await new Promise((r) => setTimeout(r, options.gapMs));
              }
              if (signal?.aborted) return;
              controller.enqueue(encoder.encode(chunk));
            }
            if (!options.hang) controller.close();
          },
        }),
      ),
    );
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

describe('createOllamaClient.generateStream', () => {
  it('조각난 NDJSON을 줄 단위로 모아 토큰을 순서대로 전달한다', async () => {
    const chunks: string[] = [];
    const requests: RequestInit[] = [];
    const body = [
      line({ response: '안녕', done: false }),
      line({ response: '하세요', done: false }),
      line({ response: '', done: true, eval_count: 2, eval_duration: 1e8 }),
    ].join('');
    const client = createOllamaClient({
      fetch: (url, init) => {
        if (init) requests.push(init);
        // 한 줄이 여러 조각에 걸치도록 7바이트씩 자른다.
        const parts = body.match(/[\s\S]{1,7}/g) ?? [];
        return streamResponse(parts)(url, init);
      },
    });

    const result = await client.generateStream({
      model: 'm',
      prompt: 'P',
      onChunk: (t) => chunks.push(t),
    });

    expect(chunks).toEqual(['안녕', '하세요']);
    expect(result).toEqual({
      response: '안녕하세요',
      evalCount: 2,
      evalDurationNs: 1e8,
    });
    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      model: 'm',
      prompt: 'P',
      stream: true,
    });
  });

  it('토큰이 계속 오면 전체 시간이 timeoutMs를 넘어도 끊지 않는다', async () => {
    const client = createOllamaClient({
      timeoutMs: 40,
      fetch: streamResponse(
        [
          line({ response: 'a' }),
          line({ response: 'b' }),
          line({ response: 'c' }),
          line({ done: true }),
        ],
        { gapMs: 20 },
      ),
    });

    await expect(
      client.generateStream({ model: 'm', prompt: 'P', onChunk: () => {} }),
    ).resolves.toMatchObject({ response: 'abc' });
  });

  it('토큰 사이 무응답이 timeoutMs를 넘으면 OLLAMA_TIMEOUT', async () => {
    const chunks: string[] = [];
    const client = createOllamaClient({
      timeoutMs: 20,
      fetch: streamResponse([line({ response: 'a' })], { hang: true }),
    });

    await expectOllamaError(
      client.generateStream({
        model: 'm',
        prompt: 'P',
        onChunk: (t) => chunks.push(t),
      }),
      'OLLAMA_TIMEOUT',
    );
    expect(chunks).toEqual(['a']);
  });

  it('호출한 쪽이 취소하면 취소 사유를 그대로 던진다', async () => {
    const controller = new AbortController();
    const client = createOllamaClient({
      fetch: streamResponse([line({ response: 'a' })], { hang: true }),
    });

    const pending = client.generateStream({
      model: 'm',
      prompt: 'P',
      signal: controller.signal,
      onChunk: () => controller.abort(),
    });

    const error = await pending.catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(OllamaError);
    expect(error).toMatchObject({ name: 'AbortError' });
  });

  it.each([
    ['error 줄', [line({ error: 'model not found' })]],
    ['done 없이 끝남', [line({ response: 'a' })]],
    ['JSON이 아닌 줄', ['<html>\n']],
  ])('%s이면 OLLAMA_UNAVAILABLE', async (_label, chunks) => {
    const client = createOllamaClient({ fetch: streamResponse(chunks) });

    await expectOllamaError(
      client.generateStream({ model: 'm', prompt: 'P', onChunk: () => {} }),
      'OLLAMA_UNAVAILABLE',
    );
  });

  it('연결 실패·HTTP 오류면 OLLAMA_UNAVAILABLE', async () => {
    const refused = createOllamaClient({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const notFound = createOllamaClient({
      fetch: async () => jsonResponse({ error: 'x' }, 404),
    });

    for (const client of [refused, notFound]) {
      await expectOllamaError(
        client.generateStream({ model: 'm', prompt: 'P', onChunk: () => {} }),
        'OLLAMA_UNAVAILABLE',
      );
    }
  });
});
