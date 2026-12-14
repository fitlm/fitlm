import { describe, expect, it } from 'vitest';
import { GeminiError, type GeminiFailure } from '../adapters/gemini';
import {
  SecureStorageUnavailableError,
  type GeminiKeyService,
} from '../services/gemini-key';
import { createGeminiHandlers } from './gemini-handlers';

function service(
  overrides: Partial<GeminiKeyService> = {},
): GeminiKeyService & { keys: string[]; cleared: number } {
  const state = { keys: [] as string[], cleared: 0 };
  return Object.assign(state, {
    status: async () => ({
      configured: state.keys.length > 0,
      encryptionAvailable: true,
    }),
    setKey: async (key: string) => {
      state.keys.push(key);
    },
    clearKey: () => {
      state.cleared += 1;
    },
    loadKey: async () => null,
    ...overrides,
  });
}

describe('gemini:setKey', () => {
  it('키를 저장하고 null을 돌려준다', async () => {
    const s = service();

    await expect(
      createGeminiHandlers(s).setKey({ apiKey: ' AIzaKEY ' }),
    ).resolves.toEqual({ ok: true, data: null });
    expect(s.keys).toEqual(['AIzaKEY']);
  });

  it.each([
    [undefined],
    [{}],
    [{ apiKey: '' }],
    [{ apiKey: '   ' }],
    [{ apiKey: 1 }],
    [{ apiKey: 'x'.repeat(513) }],
    [{ apiKey: 'k', extra: true }],
  ])('잘못된 입력 %#는 VALIDATION_ERROR', async (raw) => {
    await expect(
      createGeminiHandlers(service()).setKey(raw),
    ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('검증 오류 메시지에 입력값이 들어가지 않는다', async () => {
    const res = await createGeminiHandlers(service()).setKey({
      apiKey: 'AIzaSECRET',
      extra: 'x',
    });

    expect(JSON.stringify(res)).not.toContain('AIzaSECRET');
  });

  it.each([
    ['KEY_INVALID', 'GEMINI_KEY_INVALID'],
    ['OFFLINE', 'NETWORK_UNAVAILABLE'],
    ['TIMEOUT', 'NETWORK_UNAVAILABLE'],
    ['RATE_LIMITED', 'UPSTREAM_RATE_LIMITED'],
    ['BAD_RESPONSE', 'INTERNAL_ERROR'],
  ] satisfies [GeminiFailure, string][])(
    'Gemini %s → %s',
    async (reason, code) => {
      const handlers = createGeminiHandlers(
        service({
          setKey: async () => {
            throw new GeminiError(reason, 'x');
          },
        }),
      );

      await expect(handlers.setKey({ apiKey: 'k' })).resolves.toMatchObject({
        ok: false,
        code,
      });
    },
  );

  it('보안 저장소를 못 쓰면 SECURE_STORAGE_UNAVAILABLE', async () => {
    const handlers = createGeminiHandlers(
      service({
        setKey: async () => {
          throw new SecureStorageUnavailableError();
        },
      }),
    );

    await expect(handlers.setKey({ apiKey: 'k' })).resolves.toMatchObject({
      ok: false,
      code: 'SECURE_STORAGE_UNAVAILABLE',
    });
  });
});

describe('gemini:status / gemini:clearKey', () => {
  it('상태를 돌려주고 키를 지운다', async () => {
    const s = service();
    const handlers = createGeminiHandlers(s);

    await expect(handlers.status()).resolves.toEqual({
      ok: true,
      data: { configured: false, encryptionAvailable: true },
    });
    await expect(handlers.clearKey()).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(s.cleared).toBe(1);
  });

  it('DB를 열지 못했으면 세 채널 모두 INTERNAL_ERROR (setKey는 검증 먼저)', async () => {
    const handlers = createGeminiHandlers(null);

    for (const res of [
      await handlers.status(),
      await handlers.setKey({ apiKey: 'k' }),
      await handlers.clearKey(),
    ]) {
      expect(res).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    }
    await expect(handlers.setKey({})).resolves.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
