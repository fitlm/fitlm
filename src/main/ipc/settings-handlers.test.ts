import { describe, expect, it } from 'vitest';
import { IN_MEMORY, openUserDb } from '../db/connection';
import {
  createSettingsRepository,
  SETTING_KEYS,
} from '../db/settings-repository';
import type { AppSettingsStore } from '../services/app-settings';
import { createSettingsHandlers } from './settings-handlers';

async function realStore() {
  const db = await openUserDb(IN_MEMORY);
  return { db, store: createSettingsRepository(db) };
}

describe('settings:get / settings:set (실제 user.db)', () => {
  it('저장하고 읽고, null로 기본값으로 되돌린다', async () => {
    const { store } = await realStore();
    const handlers = createSettingsHandlers(store);

    await expect(handlers.get({ key: 'explainModel' })).resolves.toEqual({
      ok: true,
      data: { key: 'explainModel', value: null },
    });
    await expect(
      handlers.set({ key: 'explainModel', value: ' qwen2.5:3b ' }),
    ).resolves.toEqual({ ok: true, data: null });
    await expect(handlers.get({ key: 'explainModel' })).resolves.toEqual({
      ok: true,
      data: { key: 'explainModel', value: 'qwen2.5:3b' },
    });
    await expect(
      handlers.set({ key: 'explainModel', value: null }),
    ).resolves.toEqual({ ok: true, data: null });
    await expect(handlers.get({ key: 'explainModel' })).resolves.toMatchObject({
      data: { value: null },
    });
  });

  it('Gemini 키는 이 채널로 읽을 수도 쓸 수도 없다', async () => {
    const { db, store } = await realStore();
    store.set(SETTING_KEYS.geminiApiKey, 'ENCRYPTED-CIPHERTEXT');
    const handlers = createSettingsHandlers(store);

    const read = await handlers.get({ key: 'geminiApiKey' });
    const write = await handlers.set({ key: 'geminiApiKey', value: 'x' });

    expect(read).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    expect(JSON.stringify(read)).not.toContain('ENCRYPTED');
    expect(write).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    expect(
      db
        .prepare('SELECT value_json FROM settings WHERE key = ?')
        .get('geminiApiKey'),
    ).toEqual({ value_json: '"ENCRYPTED-CIPHERTEXT"' });
  });
});

describe('입력 검증', () => {
  const handlers = createSettingsHandlers({
    get: () => null,
    set: () => {},
    delete: () => {},
  });

  it.each([
    [undefined],
    [{}],
    [{ key: 'unknown' }],
    [{ key: 'explainModel', extra: 1 }],
  ])('get 잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(handlers.get(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it.each([
    [{ key: 'explainModel' }],
    [{ key: 'explainModel', value: 42 }],
    [{ key: 'explainModel', value: '' }],
    [{ key: 'explainModel', value: 'x'.repeat(201) }],
    [{ key: 'unknown', value: 'x' }],
  ])('set 잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(handlers.set(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('저장소 오류', () => {
  const broken: AppSettingsStore = {
    get: () => {
      throw new Error('disk');
    },
    set: () => {
      throw new Error('disk');
    },
    delete: () => {
      throw new Error('disk');
    },
  };

  it('예외는 INTERNAL_ERROR로 감싸고, DB가 없어도 INTERNAL_ERROR', async () => {
    for (const handlers of [
      createSettingsHandlers(broken),
      createSettingsHandlers(null),
    ]) {
      await expect(
        handlers.get({ key: 'explainModel' }),
      ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
      await expect(
        handlers.set({ key: 'explainModel', value: 'm' }),
      ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    }
  });
});
