// Electron safeStorage로 만든 SecretCipher. Electron API라 services가 아닌 Main 계층에 둔다.
// safeStorage는 app ready 이후에만 쓸 수 있으므로 등록 시점(whenReady 안)에 만든다.
// 동기 API(encryptString 등)는 Electron에서 지원 중단 경고가 나므로 비동기 API만 쓴다.
// 예전 동기 API로 만든 암호문도 decryptStringAsync로 풀린다(Electron 문서).
import { safeStorage } from 'electron';
import { isStrongEncryption, type SecretCipher } from '../services/gemini-key';

export function createSafeStorageCipher(): SecretCipher {
  return {
    isAvailable: async () =>
      isStrongEncryption({
        available: await safeStorage.isAsyncEncryptionAvailable(),
        platform: process.platform,
        linuxBackend:
          process.platform === 'linux'
            ? safeStorage.getSelectedStorageBackend()
            : null,
      }),
    encrypt: async (plain) =>
      (await safeStorage.encryptStringAsync(plain)).toString('base64'),
    decrypt: async (cipherText) => {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(cipherText, 'base64'),
      );
      return { plain: result, shouldReEncrypt };
    },
  };
}
