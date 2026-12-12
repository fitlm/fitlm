import { describe, expect, it } from 'vitest';
import { GeminiError } from '../adapters/gemini';
import {
  createGeminiKeyService,
  isStrongEncryption,
  SecureStorageUnavailableError,
  type SecretCipher,
} from './gemini-key';

function setup(
  options: {
    available?: boolean;
    verify?: () => Promise<void>;
    failEncrypt?: boolean;
  } = {},
) {
  let stored: unknown = null;
  const verified: string[] = [];
  const cipher: SecretCipher = {
    isAvailable: async () => options.available ?? true,
    encrypt: async (plain) => {
      if (options.failEncrypt) throw new Error('암호화 실패');
      return `enc(${plain})`;
    },
    decrypt: async (text) => {
      const m = /^(old|enc)\((.*)\)$/.exec(text);
      if (!m?.[2]) throw new Error('복호화 실패');
      return { plain: m[2], shouldReEncrypt: m[1] === 'old' };
    },
  };
  const service = createGeminiKeyService({
    cipher,
    store: {
      get: () => stored,
      set: (v) => {
        stored = v;
      },
      delete: () => {
        stored = null;
      },
    },
    verifyKey: async (key) => {
      verified.push(key);
      await options.verify?.();
    },
  });
  return {
    service,
    verified,
    getStored: () => stored,
    setStored: (v: unknown) => (stored = v),
  };
}

describe('createGeminiKeyService', () => {
  it('키를 확인한 뒤 암호문만 저장하고 다시 꺼낼 수 있다', async () => {
    const { service, verified, getStored } = setup();

    await service.setKey('  AIzaKEY  ');

    expect(verified).toEqual(['AIzaKEY']);
    expect(getStored()).toBe('enc(AIzaKEY)');
    await expect(service.status()).resolves.toEqual({
      configured: true,
      encryptionAvailable: true,
    });
    await expect(service.loadKey()).resolves.toBe('AIzaKEY');
  });

  it('키 확인에 실패하면 저장하지 않는다', async () => {
    const { service, getStored } = setup({
      verify: async () => {
        throw new GeminiError('KEY_INVALID', '403');
      },
    });

    await expect(service.setKey('bad')).rejects.toBeInstanceOf(GeminiError);
    expect(getStored()).toBeNull();
  });

  it('보안 저장소를 못 쓰면 키를 외부로 보내지도 않는다', async () => {
    const { service, verified } = setup({ available: false });

    await expect(service.setKey('k')).rejects.toBeInstanceOf(
      SecureStorageUnavailableError,
    );
    expect(verified).toEqual([]);
  });

  it('지우면 설정 안 됨, 복호화 실패는 키 없음으로 본다', async () => {
    const { service, setStored } = setup();
    await service.setKey('k');
    service.clearKey();
    expect((await service.status()).configured).toBe(false);

    setStored('garbage');
    await expect(service.loadKey()).resolves.toBeNull();
  });

  it('OS 암호 키가 바뀐 암호문은 다시 암호화해 저장한다', async () => {
    const { service, setStored, getStored } = setup();
    setStored('old(AIzaKEY)');

    await expect(service.loadKey()).resolves.toBe('AIzaKEY');
    expect(getStored()).toBe('enc(AIzaKEY)');
  });

  it('다시 암호화에 실패해도 꺼낸 키는 쓰고 예전 암호문은 남긴다', async () => {
    const { service, setStored, getStored } = setup({ failEncrypt: true });
    setStored('old(AIzaKEY)');

    await expect(service.loadKey()).resolves.toBe('AIzaKEY');
    expect(getStored()).toBe('old(AIzaKEY)');
  });

  it('보안 저장소를 못 쓰면 저장된 키도 꺼내지 않는다', async () => {
    const { service, setStored } = setup({ available: false });
    setStored('enc(AIzaKEY)');

    await expect(service.loadKey()).resolves.toBeNull();
    await expect(service.status()).resolves.toEqual({
      configured: true,
      encryptionAvailable: false,
    });
  });
});

describe('isStrongEncryption', () => {
  it.each([
    [
      { available: true, platform: 'darwin' as const, linuxBackend: null },
      true,
    ],
    [
      { available: false, platform: 'win32' as const, linuxBackend: null },
      false,
    ],
    [
      {
        available: true,
        platform: 'linux' as const,
        linuxBackend: 'gnome_libsecret',
      },
      true,
    ],
    [
      {
        available: true,
        platform: 'linux' as const,
        linuxBackend: 'basic_text',
      },
      false,
    ],
    [
      { available: true, platform: 'linux' as const, linuxBackend: null },
      false,
    ],
  ])('%j → %s', (input, expected) => {
    expect(isStrongEncryption(input)).toBe(expected);
  });
});
