import { describe, expect, it } from 'vitest';
import {
  createGeminiClient,
  GeminiError,
  readInteractionUsage,
} from './gemini';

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

  it('HTTP 503(요청 몰림)이면 RATE_LIMITED', async () => {
    await expectFailure(
      createGeminiClient({ fetch: status(503) }).verifyKey('k'),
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

function interaction(text: string, status = 'completed') {
  return new Response(
    JSON.stringify({
      id: 'i-1',
      status,
      steps: [
        { type: 'thought', summary: [] },
        {
          type: 'model_output',
          content: [
            { type: 'text', text: text.slice(0, 5) },
            { type: 'text', text: text.slice(5) },
          ],
        },
      ],
    }),
    { status: 200 },
  );
}

const parseObj = (v: unknown) => {
  if (typeof v !== 'object' || v === null || !('ok' in v)) {
    throw new Error('형식 다름');
  }
  return v;
};

describe('createGeminiClient.generateJson', () => {
  it('Interactions API에 store=false·구조화 출력으로 요청하고 조각난 텍스트를 이어 JSON으로 읽는다', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const client = createGeminiClient({
      baseUrl: 'https://gemini.test/v1beta',
      model: 'gemini-test',
      fetch: async (url, init) => {
        requests.push({ url, init });
        return interaction('{"ok": true}');
      },
    });

    await expect(
      client.generateJson({
        apiKey: 'AIzaSECRET',
        systemInstruction: 'SYS',
        input: 'IN',
        schema: { type: 'object' },
        parse: parseObj,
      }),
    ).resolves.toEqual({ ok: true });

    expect(requests[0]?.url).toBe('https://gemini.test/v1beta/interactions');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(new Headers(requests[0]?.init?.headers).get('x-goog-api-key')).toBe(
      'AIzaSECRET',
    );
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      model: 'gemini-test',
      system_instruction: 'SYS',
      input: 'IN',
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: { type: 'object' },
      },
      store: false,
    });
  });

  it.each([
    ['완료되지 않은 상태', () => interaction('{"ok":1}', 'incomplete')],
    ['JSON이 아닌 텍스트', () => interaction('not json at all')],
    ['스키마와 다른 JSON', () => interaction('{"nope": 1}')],
    ['텍스트 없음', () => new Response('{"status":"completed","steps":[]}')],
    ['본문이 JSON 아님', () => new Response('<html>')],
  ])('%s이면 BAD_RESPONSE', async (_label, make) => {
    const client = createGeminiClient({ fetch: async () => make() });

    await expectFailure(
      client.generateJson({
        apiKey: 'k',
        systemInstruction: '',
        input: '',
        schema: {},
        parse: parseObj,
      }),
      'BAD_RESPONSE',
    );
  });

  it.each([
    [
      400,
      '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
      'KEY_INVALID',
    ],
    [400, '{"error":{"message":"Invalid schema"}}', 'BAD_RESPONSE'],
    [403, '{}', 'KEY_INVALID'],
    [429, '{}', 'RATE_LIMITED'],
    [503, '{}', 'RATE_LIMITED'],
    [500, '{}', 'BAD_RESPONSE'],
  ])('HTTP %i (%s) → %s', async (code, body, reason) => {
    const client = createGeminiClient({
      fetch: async () => new Response(body, { status: code }),
      retryDelayMs: 0,
    });

    await expectFailure(
      client.generateJson({
        apiKey: 'k',
        systemInstruction: '',
        input: '',
        schema: {},
        parse: parseObj,
      }),
      reason,
    );
  });
});

describe('createGeminiClient.generateJson 503 재시도', () => {
  const ok = () =>
    new Response(
      JSON.stringify({
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: '{"a":1}' }],
          },
        ],
      }),
      { status: 200 },
    );
  const req = (signal?: AbortSignal) => ({
    apiKey: 'k',
    systemInstruction: '',
    input: '',
    schema: {},
    parse: (v: unknown) => v,
    signal,
  });

  it('503이면 다시 보내 성공하면 그 답을 쓴다', async () => {
    const bodies: unknown[] = [];
    const responses = [new Response('{}', { status: 503 }), ok()];
    const client = createGeminiClient({
      retryDelayMs: 0,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return responses.shift() ?? ok();
      },
    });

    await expect(client.generateJson(req())).resolves.toEqual({ a: 1 });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it('503이 두 번 이어져도 세 번째에 성공하면 그 답을 쓴다', async () => {
    const responses = [
      new Response('{}', { status: 503 }),
      new Response('{}', { status: 503 }),
      ok(),
    ];
    let calls = 0;
    const client = createGeminiClient({
      retryDelayMs: 0,
      fetch: async () => {
        calls++;
        return responses.shift() ?? ok();
      },
    });

    await expect(client.generateJson(req())).resolves.toEqual({ a: 1 });
    expect(calls).toBe(3);
  });

  it('두 번 다시 보내도 503이면 RATE_LIMITED이고 더 보내지 않는다', async () => {
    let calls = 0;
    const client = createGeminiClient({
      retryDelayMs: 0,
      fetch: async () => {
        calls++;
        return new Response('{}', { status: 503 });
      },
    });

    await expectFailure(client.generateJson(req()), 'RATE_LIMITED');
    expect(calls).toBe(3);
  });

  it('429는 다시 보내지 않는다', async () => {
    let calls = 0;
    const client = createGeminiClient({
      retryDelayMs: 0,
      fetch: async () => {
        calls++;
        return new Response('{}', { status: 429 });
      },
    });

    await expectFailure(client.generateJson(req()), 'RATE_LIMITED');
    expect(calls).toBe(1);
  });

  it('기다리는 사이 취소하면 다시 보내지 않는다', async () => {
    let calls = 0;
    const controller = new AbortController();
    const client = createGeminiClient({
      retryDelayMs: 10_000,
      fetch: async () => {
        calls++;
        setTimeout(() => controller.abort(new Error('취소')), 0);
        return new Response('{}', { status: 503 });
      },
    });

    await expect(client.generateJson(req(controller.signal))).rejects.toThrow(
      '취소',
    );
    expect(calls).toBe(1);
  });

  it('기본 모델은 gemini-3.5-flash-lite', async () => {
    const bodies: { model?: unknown }[] = [];
    const client = createGeminiClient({
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return ok();
      },
    });

    await client.generateJson(req());
    expect(bodies[0]?.model).toBe('gemini-3.5-flash-lite');
  });
});

describe('readInteractionUsage', () => {
  it('입력 토큰과, 생성·생각 토큰을 더한 출력 토큰을 읽는다', () => {
    // Interactions API 문서 예시 그대로
    expect(
      readInteractionUsage({
        usage: {
          input_tokens_by_modality: [{ modality: 'text', tokens: 7 }],
          total_cached_tokens: 0,
          total_input_tokens: 7,
          total_output_tokens: 23,
          total_thought_tokens: 49,
          total_tokens: 79,
          total_tool_use_tokens: 0,
        },
      }),
    ).toEqual({ promptTokens: 7, completionTokens: 72 });
  });

  it('생각 토큰이 없으면 생성 토큰만', () => {
    expect(
      readInteractionUsage({
        usage: { total_input_tokens: 10, total_output_tokens: 5 },
      }),
    ).toEqual({ promptTokens: 10, completionTokens: 5 });
  });

  it.each([
    ['usage 없음', {}],
    ['usage가 객체 아님', { usage: 3 }],
    ['숫자가 아닌 값', { usage: { total_input_tokens: '7' } }],
    [
      '음수·소수',
      { usage: { total_input_tokens: -1, total_output_tokens: 1.5 } },
    ],
  ])('%s → null', (_label, body) => {
    expect(readInteractionUsage(body)).toBeNull();
  });

  it('한쪽만 있으면 다른 쪽은 null', () => {
    expect(readInteractionUsage({ usage: { total_output_tokens: 4 } })).toEqual(
      { promptTokens: null, completionTokens: 4 },
    );
  });
});

describe('createGeminiClient.generateJson 사용량', () => {
  const withUsage = (body: Record<string, unknown>) =>
    new Response(
      JSON.stringify({
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: '{"ok":1}' }],
          },
        ],
        ...body,
      }),
    );

  it('parse가 성공하면 onUsage로 알린다', async () => {
    const seen: unknown[] = [];
    const client = createGeminiClient({
      fetch: async () =>
        withUsage({
          usage: { total_input_tokens: 7, total_output_tokens: 23 },
        }),
    });

    await client.generateJson({
      apiKey: 'k',
      systemInstruction: '',
      input: '',
      schema: {},
      parse: parseObj,
      onUsage: (usage) => seen.push(usage),
    });

    expect(seen).toEqual([{ promptTokens: 7, completionTokens: 23 }]);
  });

  it('usage가 없거나 parse가 실패하면 부르지 않는다', async () => {
    const seen: unknown[] = [];
    const noUsage = createGeminiClient({ fetch: async () => withUsage({}) });
    await noUsage.generateJson({
      apiKey: 'k',
      systemInstruction: '',
      input: '',
      schema: {},
      parse: parseObj,
      onUsage: (usage) => seen.push(usage),
    });

    const badParse = createGeminiClient({
      fetch: async () => withUsage({ usage: { total_input_tokens: 7 } }),
    });
    await expectFailure(
      badParse.generateJson({
        apiKey: 'k',
        systemInstruction: '',
        input: '',
        schema: {},
        parse: () => {
          throw new Error('형식 다름');
        },
        onUsage: (usage) => seen.push(usage),
      }),
      'BAD_RESPONSE',
    );

    expect(seen).toEqual([]);
  });
});
