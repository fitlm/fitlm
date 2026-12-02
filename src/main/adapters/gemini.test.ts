import { describe, expect, it } from 'vitest';
import { createGeminiClient, GeminiError } from './gemini';

function status(code: number) {
  return async () => new Response('{}', { status: code });
}

async function expectFailure(promise: Promise<unknown>, reason: string) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GeminiError);
  expect(error).toMatchObject({ reason });
}

describe('createGeminiClient.verifyKey', () => {
  it('키를 URL이 아니라 x-goog-api-key 헤더로 보낸다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createGeminiClient({
      baseUrl: 'https://gemini.test/v1beta',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return new Response('{"models":[]}', { status: 200 });
      },
    });

    await expect(client.verifyKey('AIzaSECRET')).resolves.toBeUndefined();
    expect(requests[0]?.url).toBe(
      'https://gemini.test/v1beta/models?pageSize=1',
    );
    expect(requests[0]?.url).not.toContain('AIzaSECRET');
    expect(new Headers(requests[0]?.init?.headers).get('x-goog-api-key')).toBe(
      'AIzaSECRET',
    );
  });

  it.each([400, 401, 403])('HTTP %i이면 KEY_INVALID', async (code) => {
    await expectFailure(
      createGeminiClient({ fetch: status(code) }).verifyKey('k'),
      'KEY_INVALID',
    );
  });

  it('HTTP 429면 RATE_LIMITED', async () => {
    await expectFailure(
      createGeminiClient({ fetch: status(429) }).verifyKey('k'),
      'RATE_LIMITED',
    );
  });

  it('그 밖의 HTTP 오류면 BAD_RESPONSE', async () => {
    await expectFailure(
      createGeminiClient({ fetch: status(500) }).verifyKey('k'),
      'BAD_RESPONSE',
    );
  });

  it('연결 실패면 OFFLINE, 무응답이면 TIMEOUT', async () => {
    const refused = createGeminiClient({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const slow = createGeminiClient({
      timeoutMs: 10,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
    });

    await expectFailure(refused.verifyKey('k'), 'OFFLINE');
    await expectFailure(slow.verifyKey('k'), 'TIMEOUT');
  });

  it('오류 메시지에 키가 들어가지 않는다', async () => {
    const error = await createGeminiClient({ fetch: status(403) })
      .verifyKey('AIzaSECRET')
      .catch((e: unknown) => e);

    expect(String(error)).not.toContain('AIzaSECRET');
  });
});
