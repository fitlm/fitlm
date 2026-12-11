import type { DatabaseSync } from 'node:sqlite';
import { readString } from './rows';

// settings 테이블 키. 값은 JSON으로 저장한다(docs/db-schema.md 6.2).
export const SETTING_KEYS = {
  // F1-4 설명에 쓸 Ollama 태그
  explainModel: 'explainModel',
  // F1-9 사용자 Gemini 키의 safeStorage 암호문(base64). 원문은 저장하지 않는다.
  geminiApiKey: 'geminiApiKey',
  // F3-1 하드웨어 정보 수집 동의(boolean). 없으면 아직 묻지 않은 것이다. 철회는 hardware 채널로만 해 저장된 사양도 함께 지운다.
  hardwareConsent: 'hardwareConsent',
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];

export type SettingsRepository = {
  // 없으면 null. 값의 형식은 쓰는 쪽에서 확인한다.
  get: (key: SettingKey) => unknown;
  set: (key: SettingKey, value: unknown) => void;
  delete: (key: SettingKey) => void;
};

export function createSettingsRepository(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): SettingsRepository {
  const select = db.prepare('SELECT value_json FROM settings WHERE key = ?');
  const upsert = db.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json,
                                     updated_at = excluded.updated_at`,
  );
  const remove = db.prepare('DELETE FROM settings WHERE key = ?');
  return {
    get(key) {
      const row = select.get(key);
      return row ? JSON.parse(readString(row, 'value_json')) : null;
    },
    set(key, value) {
      upsert.run(key, JSON.stringify(value), now().toISOString());
    },
    delete(key) {
      remove.run(key);
    },
  };
}
