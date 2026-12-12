// F1-9 사용자 Gemini 키 관리. 암호화(Electron safeStorage)와 저장소는 주입받아 Electron·DB 없이 테스트한다.
import { log } from '../logger';
import type { GeminiStatus } from '../../shared/ipc';

export type SecretCipher = {
  // OS 보안 저장소로 암호화할 수 있는지. 약한 백엔드면 false여야 한다.
  isAvailable: () => Promise<boolean>;
  encrypt: (plain: string) => Promise<string>;
  // shouldReEncrypt: OS 쪽 암호 키가 바뀌어 다시 암호화해 저장하는 편이 좋다는 뜻
  decrypt: (
    cipherText: string,
  ) => Promise<{ plain: string; shouldReEncrypt: boolean }>;
};

export type KeyStore = {
  get: () => unknown;
  set: (cipherText: string) => void;
  delete: () => void;
};

export class SecureStorageUnavailableError extends Error {
  readonly code = 'SECURE_STORAGE_UNAVAILABLE';

  constructor() {
    super('OS 보안 저장소를 쓸 수 없어 Gemini 키를 저장하지 않음');
    this.name = 'SecureStorageUnavailableError';
  }
}

// Linux에서 키링이 없으면 Electron이 고정 비밀번호로 암호화하는 basic_text로 내려간다.
// 사실상 평문과 같아 키를 저장하지 않는다.
const WEAK_LINUX_BACKENDS = new Set(['basic_text', 'unknown']);

export function isStrongEncryption(input: {
  available: boolean;
  platform: NodeJS.Platform;
  linuxBackend: string | null;
}): boolean {
  if (!input.available) return false;
  if (input.platform !== 'linux') return true;
  return (
    input.linuxBackend !== null && !WEAK_LINUX_BACKENDS.has(input.linuxBackend)
  );
}

export type GeminiKeyService = {
  status: () => Promise<GeminiStatus>;
  // 키를 확인한 뒤 암호화해 저장한다. 확인에 실패하면 저장하지 않고 GeminiError를 던진다.
  setKey: (apiKey: string) => Promise<void>;
  clearKey: () => void;
  // Main 안에서 Gemini를 부를 때만 쓴다. 렌더러로 내보내지 않는다.
  loadKey: () => Promise<string | null>;
};

export function createGeminiKeyService(deps: {
  cipher: SecretCipher;
  store: KeyStore;
  verifyKey: (apiKey: string) => Promise<void>;
}): GeminiKeyService {
  const stored = () => {
    const value = deps.store.get();
    return typeof value === 'string' && value.length > 0 ? value : null;
  };

  return {
    async status() {
      return {
        configured: stored() !== null,
        encryptionAvailable: await deps.cipher.isAvailable(),
      };
    },

    async setKey(apiKey) {
      const key = apiKey.trim();
      // 저장할 수 없는 환경이면 키를 외부로 보내 확인할 이유도 없으므로 먼저 막는다.
      if (!(await deps.cipher.isAvailable())) {
        throw new SecureStorageUnavailableError();
      }
      await deps.verifyKey(key);
      deps.store.set(await deps.cipher.encrypt(key));
    },

    clearKey() {
      deps.store.delete();
    },

    async loadKey() {
      const cipherText = stored();
      if (!cipherText || !(await deps.cipher.isAvailable())) return null;
      let decrypted: { plain: string; shouldReEncrypt: boolean };
      try {
        decrypted = await deps.cipher.decrypt(cipherText);
      } catch (e) {
        // OS 키체인이 바뀌었거나 다른 PC에서 옮긴 DB. 키 없음으로 보고 다시 입력받는다.
        log.warn('저장된 Gemini 키를 복호화하지 못함', e);
        return null;
      }
      if (decrypted.shouldReEncrypt) {
        // 키는 이미 꺼냈으므로 다시 저장하지 못해도 이번 호출은 그대로 쓴다.
        try {
          deps.store.set(await deps.cipher.encrypt(decrypted.plain));
        } catch (e) {
          log.warn('Gemini 키를 다시 암호화하지 못함', e);
        }
      }
      return decrypted.plain;
    },
  };
}
