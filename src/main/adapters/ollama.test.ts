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
