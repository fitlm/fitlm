import { describe, expect, it } from 'vitest';
import {
  APP_SETTING_KEYS,
  APP_SETTING_SCHEMAS,
  readAppSetting,
  writeAppSetting,
  type AppSettingsStore,
} from './app-settings';

function memoryStore(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  const store: AppSettingsStore = {
    get: (key) => (data.has(key) ? data.get(key) : null),
    set: (key, value) => {
      data.set(key, value);
    },
    delete: (key) => {
      data.delete(key);
    },
  };
  return { store, data };
}

describe('허용 목록', () => {
  it('키 목록과 스키마 맵이 정확히 같다', () => {
    expect([...APP_SETTING_KEYS].sort()).toEqual(
      Object.keys(APP_SETTING_SCHEMAS).sort(),
    );
  });

  it('비밀 값(geminiApiKey)은 허용 목록에 없다', () => {
    expect(APP_SETTING_KEYS).not.toContain('geminiApiKey');
  });
});

describe('readAppSetting', () => {
  it('저장된 값을 읽고 없으면 null', () => {
    expect(readAppSetting(memoryStore().store, 'explainModel')).toBeNull();
    expect(
      readAppSetting(
        memoryStore({ explainModel: 'qwen2.5:3b' }).store,
        'explainModel',
      ),
    ).toBe('qwen2.5:3b');
  });

  it.each([[42], [''], [{ tag: 'x' }], ['x'.repeat(201)]])(
    '저장된 값 %j가 형식에 맞지 않으면 기본값(null)으로 본다',
    (stored) => {
      expect(
        readAppSetting(
          memoryStore({ explainModel: stored }).store,
          'explainModel',
        ),
      ).toBeNull();
    },
  );
});

describe('writeAppSetting', () => {
  it('값을 저장하고 null이면 지워 기본값으로 되돌린다', () => {
    const { store, data } = memoryStore();

    writeAppSetting(store, 'explainModel', 'llama3.2:1b');
    expect(data.get('explainModel')).toBe('llama3.2:1b');

    writeAppSetting(store, 'explainModel', null);
    expect(data.has('explainModel')).toBe(false);
  });
});
