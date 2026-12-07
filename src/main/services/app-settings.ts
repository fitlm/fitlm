// settings:get·set 허용 목록(기능명세 8장 "설정 채널"). 설정을 추가할 때는 명세 표와 이 목록을 함께 고친다.
// 여기 없는 키(예: geminiApiKey)는 이 채널로 읽거나 쓸 수 없다. 비밀 값은 전용 채널(gemini:*)로만 다룬다.
import { z } from 'zod';
import type { AppSettingKey, AppSettings } from '../../shared/ipc';

export const APP_SETTING_SCHEMAS = {
  explainModel: z.string().trim().min(1).max(200).nullable(),
} satisfies { [K in AppSettingKey]: z.ZodType<AppSettings[K]> };

// z.enum에 넘길 키 목록. 스키마 맵과 어긋나지 않는지는 app-settings.test.ts가 검사한다.
export const APP_SETTING_KEYS = [
  'explainModel',
] as const satisfies readonly AppSettingKey[];

export type AppSettingsStore = {
  get: (key: AppSettingKey) => unknown;
  set: (key: AppSettingKey, value: unknown) => void;
  delete: (key: AppSettingKey) => void;
};

// 저장된 값이 형식에 맞지 않으면(이전 버전 값, 손상) 기본값(null)으로 본다.
export function readAppSetting<K extends AppSettingKey>(
  store: AppSettingsStore,
  key: K,
): AppSettings[K] | null {
  const parsed = APP_SETTING_SCHEMAS[key].safeParse(store.get(key));
  return parsed.success ? parsed.data : null;
}

// null이면 행을 지워 기본값으로 되돌린다. 값은 호출 전에 스키마로 검증돼 있어야 한다.
export function writeAppSetting<K extends AppSettingKey>(
  store: AppSettingsStore,
  key: K,
  value: AppSettings[K],
): void {
  if (value === null) {
    store.delete(key);
    return;
  }
  store.set(key, value);
}
