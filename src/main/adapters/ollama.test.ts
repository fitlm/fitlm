import { describe, expect, it, vi } from 'vitest';
import { PullManager, type PullProgressEvent } from '../services/pull-manager';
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
      doneReason: null,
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
      {
        response: 'B',
        evalCount: null,
        evalDurationNs: null,
        doneReason: null,
      },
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

describe('createOllamaClient.listRunning', () => {
  it('GET /api/ps의 모델을 읽고 형식이 다른 항목은 건너뛴다', async () => {
    const urls: string[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url) => {
        urls.push(url);
        return jsonResponse({
          models: [
            {
              name: 'qwen3:8b',
              size: 6e9,
              size_vram: 4.5e9,
              expires_at: '2026-12-06T10:05:00Z',
            },
            { name: 'gemma4:e4b' },
            { size: 1 },
          ],
        });
      },
    });

    await expect(client.listRunning()).resolves.toEqual([
      {
        name: 'qwen3:8b',
        sizeBytes: 6e9,
        sizeVramBytes: 4.5e9,
        expiresAt: '2026-12-06T10:05:00Z',
      },
      {
        name: 'gemma4:e4b',
        sizeBytes: null,
        sizeVramBytes: null,
        expiresAt: null,
      },
    ]);
    expect(urls).toEqual(['http://ollama.test/api/ps']);
  });

  it('형식이 다르면 OLLAMA_UNAVAILABLE', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({ nope: true }),
    });

    await expectOllamaError(client.listRunning(), 'OLLAMA_UNAVAILABLE');
  });
});

describe('createOllamaClient.unload', () => {
  it('prompt 없이 keep_alive 0으로 /api/generate를 부른다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return jsonResponse({ model: 'qwen3:8b', done_reason: 'unload' });
      },
    });

    await expect(client.unload('qwen3:8b')).resolves.toBeUndefined();
    expect(requests[0]?.url).toBe('http://ollama.test/api/generate');
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'qwen3:8b',
      keep_alive: 0,
    });
  });

  it('없는 모델(404)은 내릴 것이 없으니 성공', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({ error: 'not found' }, 404),
    });

    await expect(client.unload('x:1b')).resolves.toBeUndefined();
  });

  it('연결 실패·서버 오류는 OLLAMA_UNAVAILABLE', async () => {
    for (const client of [
      createOllamaClient({
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      }),
      createOllamaClient({
        fetch: async () => jsonResponse({ error: 'x' }, 500),
      }),
    ]) {
      await expectOllamaError(client.unload('qwen3:8b'), 'OLLAMA_UNAVAILABLE');
    }
  });
});

describe('createOllamaClient.deleteModel', () => {
  it('DELETE /api/delete에 model을 보내고 지웠으면 true', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return new Response(null, { status: 200 });
      },
    });

    await expect(client.deleteModel('Qwen3:8b')).resolves.toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('http://ollama.test/api/delete');
    expect(requests[0]?.init?.method).toBe('DELETE');
    // 받은 원문 그대로 보낸다(대소문자는 Ollama가 무시한다)
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'Qwen3:8b',
    });
  });

  it('없는 모델(404)이면 오류가 아니라 false', async () => {
    const client = createOllamaClient({
      fetch: async () =>
        jsonResponse({ error: "model 'nothere:1b' not found" }, 404),
    });

    await expect(client.deleteModel('nothere:1b')).resolves.toBe(false);
  });

  it('연결 실패·404 밖의 HTTP 오류는 OLLAMA_UNAVAILABLE', async () => {
    for (const client of [
      createOllamaClient({
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      }),
      createOllamaClient({
        fetch: async () => jsonResponse({ error: 'x' }, 500),
      }),
      createOllamaClient({
        fetch: async () => jsonResponse({ error: 'invalid model name' }, 400),
      }),
    ]) {
      await expectOllamaError(
        client.deleteModel('qwen3:8b'),
        'OLLAMA_UNAVAILABLE',
      );
    }
  });

  it('timeoutMs 안에 응답이 없으면 OLLAMA_TIMEOUT', async () => {
    const client = createOllamaClient({
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    await expectOllamaError(client.deleteModel('qwen3:8b'), 'OLLAMA_TIMEOUT');
  });
});

describe('createOllamaClient.hasBlob', () => {
  const DIGEST = 'ab'.repeat(32);

  it('HEAD /api/blobs/sha256:<digest>로 묻고 200이면 true', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return new Response(null, { status: 200 });
      },
    });

    await expect(client.hasBlob(DIGEST)).resolves.toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      `http://ollama.test/api/blobs/sha256:${DIGEST}`,
    );
    expect(requests[0]?.init?.method).toBe('HEAD');
  });

  it('없으면(404) false', async () => {
    const client = createOllamaClient({
      fetch: async () => new Response(null, { status: 404 }),
    });

    await expect(client.hasBlob(DIGEST)).resolves.toBe(false);
  });

  it('200·404 밖의 응답과 연결 실패는 없다고 하지 않고 OLLAMA_UNAVAILABLE', async () => {
    for (const client of [
      createOllamaClient({
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      }),
      createOllamaClient({
        fetch: async () => new Response(null, { status: 400 }),
      }),
      createOllamaClient({
        fetch: async () => new Response(null, { status: 500 }),
      }),
      // 200만 있음으로 본다(204 등 다른 2xx는 Ollama가 주지 않는 답이다)
      createOllamaClient({
        fetch: async () => new Response(null, { status: 204 }),
      }),
    ]) {
      await expectOllamaError(client.hasBlob(DIGEST), 'OLLAMA_UNAVAILABLE');
    }
  });

  it('timeoutMs 안에 응답이 없으면 OLLAMA_TIMEOUT', async () => {
    const client = createOllamaClient({
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    await expectOllamaError(client.hasBlob(DIGEST), 'OLLAMA_TIMEOUT');
  });
});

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
      doneReason: null,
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

describe('createOllamaClient.chatStream', () => {
  it('/api/chat으로 메시지·옵션을 보내고 답 조각과 측정값을 돌려준다', async () => {
    const chunks: string[] = [];
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: (url, init) => {
        requests.push({ url, init });
        return streamResponse([
          line({ message: { role: 'assistant', thinking: '음' }, done: false }),
          line({
            message: { role: 'assistant', content: '안녕' },
            done: false,
          }),
          line({
            message: { role: 'assistant', content: '하세요' },
            done: false,
          }),
          line({
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'length',
            prompt_eval_count: 30,
            eval_count: 2,
            eval_duration: 1e8,
            load_duration: 5e8,
          }),
        ])(url, init);
      },
    });

    const result = await client.chatStream({
      model: 'qwen3:8b',
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
      ],
      options: { num_ctx: 8192 },
      onChunk: (t) => chunks.push(t),
    });

    expect(chunks).toEqual(['안녕', '하세요']);
    expect(result).toEqual({
      content: '안녕하세요',
      doneReason: 'length',
      promptEvalCount: 30,
      evalCount: 2,
      evalDurationNs: 1e8,
      loadDurationNs: 5e8,
    });
    expect(requests[0]?.url).toBe('http://ollama.test/api/chat');
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'qwen3:8b',
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
      ],
      stream: true,
      options: { num_ctx: 8192 },
    });
  });

  it('측정값이 없으면 null', async () => {
    const client = createOllamaClient({
      fetch: streamResponse([line({ done: true })]),
    });

    await expect(
      client.chatStream({ model: 'm', messages: [], onChunk: () => {} }),
    ).resolves.toEqual({
      content: '',
      doneReason: null,
      promptEvalCount: null,
      evalCount: null,
      evalDurationNs: null,
      loadDurationNs: null,
    });
  });

  it('토큰 사이 무응답이 timeoutMs를 넘으면 OLLAMA_TIMEOUT', async () => {
    const chunks: string[] = [];
    const client = createOllamaClient({
      timeoutMs: 20,
      fetch: streamResponse([line({ message: { content: 'a' } })], {
        hang: true,
      }),
    });

    await expectOllamaError(
      client.chatStream({
        model: 'm',
        messages: [],
        onChunk: (t) => chunks.push(t),
      }),
      'OLLAMA_TIMEOUT',
    );
    expect(chunks).toEqual(['a']);
  });

  it('error 줄이나 연결 실패면 OLLAMA_UNAVAILABLE', async () => {
    for (const client of [
      createOllamaClient({
        fetch: streamResponse([line({ error: 'model not found' })]),
      }),
      createOllamaClient({
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      }),
    ]) {
      await expectOllamaError(
        client.chatStream({ model: 'm', messages: [], onChunk: () => {} }),
        'OLLAMA_UNAVAILABLE',
      );
    }
  });
});

async function collectPullStream(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

// 모델 로딩처럼 첫 응답만 늦게 오고 그 뒤 토큰은 바로 오는 스트림
function lateFirstResponse(delayMs: number, chunks: string[]) {
  return async (url: string, init?: RequestInit) => {
    await new Promise((r) => setTimeout(r, delayMs));
    return streamResponse(chunks)(url, init);
  };
}

function hangingFetch(_url: string, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });
}

describe('createOllamaClient 모델 로딩 대기', () => {
  it('첫 응답은 timeoutMs를 넘어도 loadTimeoutMs 안이면 기다린다', async () => {
    const client = createOllamaClient({
      timeoutMs: 20,
      loadTimeoutMs: 1_000,
      fetch: lateFirstResponse(60, [
        line({ message: { content: '안녕' } }),
        line({ done: true }),
      ]),
    });

    await expect(
      client.chatStream({ model: 'm', messages: [], onChunk: () => {} }),
    ).resolves.toMatchObject({ content: '안녕' });

    const gen = createOllamaClient({
      timeoutMs: 20,
      loadTimeoutMs: 1_000,
      fetch: lateFirstResponse(60, [
        line({ response: 'a' }),
        line({ done: true }),
      ]),
    });
    await expect(
      gen.generateStream({ model: 'm', prompt: 'P', onChunk: () => {} }),
    ).resolves.toMatchObject({ response: 'a' });
  });

  it('첫 응답이 loadTimeoutMs를 넘으면 OLLAMA_TIMEOUT', async () => {
    const client = createOllamaClient({
      timeoutMs: 10,
      loadTimeoutMs: 30,
      fetch: hangingFetch,
    });

    await expectOllamaError(
      client.chatStream({ model: 'm', messages: [], onChunk: () => {} }),
      'OLLAMA_TIMEOUT',
    );
  });
});

describe('createOllamaClient.loadModel', () => {
  it('prompt 없이 모델만 POST /api/generate로 보낸다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return jsonResponse({ done: true, done_reason: 'load' });
      },
    });

    await expect(client.loadModel({ model: 'qwen3:8b' })).resolves.toBe(
      undefined,
    );
    expect(requests[0]?.url).toBe('http://ollama.test/api/generate');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'qwen3:8b',
    });
  });

  it('timeoutMs가 아니라 loadTimeoutMs까지 기다린다', async () => {
    const client = createOllamaClient({
      timeoutMs: 10,
      loadTimeoutMs: 1_000,
      fetch: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return jsonResponse({ done: true });
      },
    });

    await expect(client.loadModel({ model: 'm' })).resolves.toBe(undefined);
  });

  it('loadTimeoutMs를 넘으면 OLLAMA_TIMEOUT, 없는 모델이면 OLLAMA_UNAVAILABLE', async () => {
    await expectOllamaError(
      createOllamaClient({
        loadTimeoutMs: 20,
        fetch: hangingFetch,
      }).loadModel({ model: 'm' }),
      'OLLAMA_TIMEOUT',
    );
    await expectOllamaError(
      createOllamaClient({
        fetch: async () => jsonResponse({ error: 'model not found' }, 404),
      }).loadModel({ model: 'm' }),
      'OLLAMA_UNAVAILABLE',
    );
  });

  it('호출한 쪽이 취소하면 취소 사유를 그대로 던진다', async () => {
    const controller = new AbortController();
    const client = createOllamaClient({ fetch: hangingFetch });

    const pending = client.loadModel({
      model: 'm',
      signal: controller.signal,
    });
    controller.abort();

    const error = await pending.catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(OllamaError);
    expect(error).toMatchObject({ name: 'AbortError' });
  });
});

describe('createOllamaClient.pullStream', () => {
  it('POST /api/pull로 요청하고 다중 청크 스트림을 순서대로 돌려준다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const expectedLines = [
      line({ status: 'pulling manifest' }),
      line({
        status: 'downloading',
        digest: 'sha256:aaa',
        completed: 50,
        total: 100,
      }),
      line({ status: 'success' }),
    ];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: (url, init) => {
        requests.push({ url, init });
        return streamResponse(expectedLines)(url, init);
      },
    });

    const stream = await client.pullStream({ model: 'qwen2.5:7b' });
    const chunks = await collectPullStream(stream);
    const decoder = new TextDecoder();
    const combined = chunks.map((chunk) => decoder.decode(chunk)).join('');

    expect(chunks).toHaveLength(3);
    for (const chunk of chunks) {
      expect(chunk).toBeInstanceOf(Uint8Array);
    }
    expect(combined).toBe(expectedLines.join(''));
    expect(requests[0]?.url).toBe('http://ollama.test/api/pull');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(requests[0]?.init?.headers).toEqual({
      'content-type': 'application/json',
    });
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'qwen2.5:7b',
      stream: true,
    });
  });

  it('핸드셰이크가 timeoutMs 안에 응답하지 않으면 OLLAMA_TIMEOUT', async () => {
    const client = createOllamaClient({
      timeoutMs: 15,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    await expectOllamaError(
      client.pullStream({ model: 'qwen2.5:7b' }),
      'OLLAMA_TIMEOUT',
    );
    await expectOllamaError(
      client.pullStream({
        model: 'qwen2.5:7b',
        signal: new AbortController().signal,
      }),
      'OLLAMA_TIMEOUT',
    );
  });

  it('핸드셰이크 완료 후 본문 청크가 timeoutMs보다 늦게 도착해도 타임아웃되지 않는다', async () => {
    const encoder = new TextEncoder();
    const client = createOllamaClient({
      timeoutMs: 20,
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(encoder.encode(line({ status: 'pulling' })));
              }, 5);
              setTimeout(() => {
                controller.enqueue(encoder.encode(line({ status: 'success' })));
                controller.close();
              }, 50);
            },
          }),
        ),
    });

    const stream = await client.pullStream({ model: 'qwen2.5:7b' });
    const chunks = await collectPullStream(stream);
    const decoder = new TextDecoder();
    const text = chunks.map((c) => decoder.decode(c)).join('');

    expect(text).toBe(
      `${line({ status: 'pulling' })}${line({ status: 'success' })}`,
    );
  });

  it('연결 거부·HTTP 오류·응답 본문 없음이면 OLLAMA_UNAVAILABLE', async () => {
    const refused = createOllamaClient({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const notFound = createOllamaClient({
      fetch: async () => jsonResponse({ error: 'model not found' }, 404),
    });
    const emptyBody = createOllamaClient({
      fetch: async () => new Response(null, { status: 200 }),
    });

    for (const client of [refused, notFound, emptyBody]) {
      await expectOllamaError(
        client.pullStream({ model: 'qwen2.5:7b' }),
        'OLLAMA_UNAVAILABLE',
      );
    }
  });

  it('스트림 읽기 중 오류가 나면 OLLAMA_UNAVAILABLE을 던지고 reader를 취소·해제한다', async () => {
    const encoder = new TextEncoder();
    let cancelSpy: ReturnType<typeof vi.spyOn> | undefined;
    let releaseSpy: ReturnType<typeof vi.spyOn> | undefined;
    const rawStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('first\n'));
        setTimeout(() => controller.error(new Error('socket reset')), 5);
      },
    });
    const res = new Response(rawStream);
    const body = res.body;
    if (body) {
      const origGetReader = body.getReader.bind(body);
      vi.spyOn(body, 'getReader').mockImplementation(() => {
        const reader = origGetReader();
        cancelSpy = vi.spyOn(reader, 'cancel');
        releaseSpy = vi.spyOn(reader, 'releaseLock');
        return reader;
      });
    }

    const client = createOllamaClient({ fetch: async () => res });
    const stream = await client.pullStream({ model: 'qwen2.5:7b' });

    await expectOllamaError(collectPullStream(stream), 'OLLAMA_UNAVAILABLE');
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(body?.locked).toBe(false);
  });

  it('호출자 AbortSignal로 핸드셰이크 중 취소하면 취소 사유를 그대로 전파한다', async () => {
    const preAborted = new AbortController();
    const preReason = new Error('이미 취소됨');
    preAborted.abort(preReason);
    let fetchCalled = false;
    const preClient = createOllamaClient({
      fetch: async () => {
        fetchCalled = true;
        return jsonResponse({});
      },
    });

    const preError = await preClient
      .pullStream({ model: 'qwen2.5:7b', signal: preAborted.signal })
      .catch((e: unknown) => e);
    expect(preError).toBe(preReason);
    expect(fetchCalled).toBe(false);

    const controller = new AbortController();
    const customReason = new Error('핸드셰이크 취소');
    const client = createOllamaClient({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    const pending = client.pullStream({
      model: 'qwen2.5:7b',
      signal: controller.signal,
    });
    controller.abort(customReason);

    const error = await pending.catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(OllamaError);
    expect(error).toBe(customReason);
  });

  it('호출자 AbortSignal로 스트림 읽기 중 취소하면 취소 사유를 전파하고 reader를 취소한다', async () => {
    const encoder = new TextEncoder();
    const controller = new AbortController();
    const customReason = new Error('스트림 읽기 취소');
    let streamCancelled = false;
    let cancelSpy: ReturnType<typeof vi.spyOn> | undefined;
    let releaseSpy: ReturnType<typeof vi.spyOn> | undefined;

    const rawStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(encoder.encode('chunk-1\n'));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const res = new Response(rawStream);
    const body = res.body;
    if (body) {
      const origGetReader = body.getReader.bind(body);
      vi.spyOn(body, 'getReader').mockImplementation(() => {
        const reader = origGetReader();
        cancelSpy = vi.spyOn(reader, 'cancel');
        releaseSpy = vi.spyOn(reader, 'releaseLock');
        return reader;
      });
    }

    const client = createOllamaClient({ fetch: async () => res });
    const stream = await client.pullStream({
      model: 'qwen2.5:7b',
      signal: controller.signal,
    });

    const received: string[] = [];
    const decoder = new TextDecoder();
    const readPromise = (async () => {
      for await (const chunk of stream) {
        received.push(decoder.decode(chunk));
        setTimeout(() => controller.abort(customReason), 5);
      }
    })();

    const error = await readPromise.catch((e: unknown) => e);
    expect(received).toEqual(['chunk-1\n']);
    expect(error).not.toBeInstanceOf(OllamaError);
    expect(error).toBe(customReason);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(streamCancelled).toBe(true);
    expect(body?.locked).toBe(false);
  });

  it('PullManager의 streamFactory로 연결하면 진행률 이벤트와 완료 결과를 전달한다', async () => {
    const client = createOllamaClient({
      fetch: streamResponse([
        line({ status: 'pulling manifest' }),
        line({
          status: 'downloading',
          digest: 'sha256:layer1',
          completed: 40,
          total: 100,
        }),
        line({
          status: 'downloading',
          digest: 'sha256:layer1',
          completed: 100,
          total: 100,
        }),
        line({ status: 'verifying sha256 digest' }),
        line({ status: 'success' }),
      ]),
    });

    const manager = new PullManager({
      generateJobId: () => 'pull-job-1',
      streamFactory: (ollamaTag, signal) =>
        client.pullStream({ model: ollamaTag, signal }),
    });

    const events: PullProgressEvent[] = [];
    const handle = manager.startPull('qwen2.5:7b', (event) => {
      events.push(event);
    });

    await expect(handle.completion).resolves.toEqual({
      status: 'completed',
      jobId: 'pull-job-1',
      ollamaTag: 'qwen2.5:7b',
    });
    expect(events).toEqual([
      {
        jobId: 'pull-job-1',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling manifest',
      },
      {
        jobId: 'pull-job-1',
        ollamaTag: 'qwen2.5:7b',
        status: 'downloading',
        completedBytes: 40,
        totalBytes: 100,
      },
      {
        jobId: 'pull-job-1',
        ollamaTag: 'qwen2.5:7b',
        status: 'downloading',
        completedBytes: 100,
        totalBytes: 100,
      },
      {
        jobId: 'pull-job-1',
        ollamaTag: 'qwen2.5:7b',
        status: 'verifying sha256 digest',
      },
      {
        jobId: 'pull-job-1',
        ollamaTag: 'qwen2.5:7b',
        status: 'success',
      },
    ]);
  });
});

describe('createOllamaClient.showModel', () => {
  it('POST /api/show로 세부 정보·템플릿·파라미터 원문을 읽는다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createOllamaClient({
      baseUrl: 'http://ollama.test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return jsonResponse({
          template: '{{ .Prompt }}',
          parameters: 'temperature 0.6\nstop "<|im_end|>"',
          details: { parameter_size: '8.2B', quantization_level: 'Q4_K_M' },
          model_info: {
            'general.architecture': 'qwen3',
            'qwen3.context_length': 40960,
            'qwen3.block_count': 36,
          },
        });
      },
    });

    await expect(client.showModel('qwen3:8b')).resolves.toEqual({
      parameterSize: '8.2B',
      quantization: 'Q4_K_M',
      template: '{{ .Prompt }}',
      parameters: 'temperature 0.6\nstop "<|im_end|>"',
      contextLength: 40960,
    });
    expect(requests[0]?.url).toBe('http://ollama.test/api/show');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'qwen3:8b',
    });
  });

  it('빠진 필드는 null', async () => {
    const client = createOllamaClient({ fetch: async () => jsonResponse({}) });

    await expect(client.showModel('a:1b')).resolves.toEqual({
      parameterSize: null,
      quantization: null,
      template: null,
      parameters: null,
      contextLength: null,
    });
  });

  it('문맥 길이는 아키텍처 이름이 붙은 키에서만 읽고, 양의 정수가 아니면 null', async () => {
    const show = (modelInfo: unknown) =>
      createOllamaClient({
        fetch: async () => jsonResponse({ model_info: modelInfo }),
      }).showModel('a:1b');

    await expect(
      show({ 'general.architecture': 'llama', 'llama.context_length': 8192 }),
    ).resolves.toMatchObject({ contextLength: 8192 });
    // 아키텍처가 없으면 어느 키인지 모른다
    await expect(show({ 'llama.context_length': 8192 })).resolves.toMatchObject(
      { contextLength: null },
    );
    await expect(
      show({ 'general.architecture': 'llama', 'qwen3.context_length': 8192 }),
    ).resolves.toMatchObject({ contextLength: null });
    for (const bad of [0, -1, 1.5, '8192']) {
      await expect(
        show({ 'general.architecture': 'llama', 'llama.context_length': bad }),
      ).resolves.toMatchObject({ contextLength: null });
    }
  });

  it('없는 모델(404)이면 null', async () => {
    const client = createOllamaClient({
      fetch: async () => jsonResponse({ error: 'not found' }, 404),
    });

    await expect(client.showModel('nothere:1b')).resolves.toBeNull();
  });

  it('연결 실패·그 밖의 HTTP 오류·형식 오류는 OLLAMA_UNAVAILABLE', async () => {
    for (const client of [
      createOllamaClient({
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      }),
      createOllamaClient({ fetch: async () => jsonResponse({}, 500) }),
      createOllamaClient({ fetch: async () => jsonResponse([1, 2]) }),
      createOllamaClient({
        fetch: async () => new Response('not json', { status: 200 }),
      }),
    ]) {
      await expectOllamaError(client.showModel('a:1b'), 'OLLAMA_UNAVAILABLE');
    }
  });
});
