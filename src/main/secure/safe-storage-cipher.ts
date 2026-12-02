// Electron safeStorage로 만든 SecretCipher. Electron API라 services가 아닌 Main 계층에 둔다.
// safeStorage는 app ready 이후에만 쓸 수 있으므로 등록 시점(whenReady 안)에 만든다.
import { safeStorage } from 'electron';
import { isStrongEncryption, type SecretCipher } from '../services/gemini-key';

export function createSafeStorageCipher(): SecretCipher {
  return {
    isAvailable: () =>
      isStrongEncryption({
        available: safeStorage.isEncryptionAvailable(),
        platform: process.platform,
        linuxBackend:
          process.platform === 'linux'
            ? safeStorage.getSelectedStorageBackend()
            : null,
      }),
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (cipherText) =>
      safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
  };
}
