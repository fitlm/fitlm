import type { DatabaseSync } from 'node:sqlite';
import { readString } from './rows';

// settings 테이블 키. 값은 JSON으로 저장한다(docs/db-schema.md 6.2).
export const SETTING_KEYS = {
  // F1-4 설명에 쓸 Ollama 태그
  explainModel: 'explainModel',
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];

export type SettingsRepository = {
  // 없으면 null. 값의 형식은 쓰는 쪽에서 확인한다.
  get: (key: SettingKey) => unknown;
};

export function createSettingsRepository(db: DatabaseSync): SettingsRepository {
  const select = db.prepare('SELECT value_json FROM settings WHERE key = ?');
  return {
    get(key) {
      const row = select.get(key);
      return row ? JSON.parse(readString(row, 'value_json')) : null;
    },
  };
}
