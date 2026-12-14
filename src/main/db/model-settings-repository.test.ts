import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IN_MEMORY, openUserDb } from './connection';
import {
  createModelSettingsRepository,
  type ModelSettingsRepository,
} from './model-settings-repository';

const T0 = '2026-12-14T00:00:00.000Z';
const T1 = '2026-12-14T01:00:00.000Z';

describe('createModelSettingsRepository', () => {
  let db: DatabaseSync;
  let clock: string;
  let repo: ModelSettingsRepository;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    clock = T0;
    repo = createModelSettingsRepository(db, () => new Date(clock));
  });

  afterEach(() => {
    db.close();
  });

  it('저장한 적 없는 모델은 null', () => {
    expect(repo.get('qwen3:8b')).toBeNull();
  });

  it('처음 저장하면 앞뒤 공백만 지운 표기로 행을 만든다', () => {
    expect(repo.update(' Qwen3:8B ', { numCtx: 16384 })).toEqual({
      ollamaTag: 'Qwen3:8B',
      numCtx: 16384,
      updatedAt: T0,
    });
    expect(repo.get('Qwen3:8B')).toEqual({
      ollamaTag: 'Qwen3:8B',
      numCtx: 16384,
      updatedAt: T0,
    });
  });

  it('대소문자·:latest만 다른 태그는 같은 행으로 찾고 고친다. 표기는 처음 것을 둔다', () => {
    repo.update('Llama3.2', { numCtx: 4096 });
    clock = T1;

    expect(repo.get('llama3.2:latest')?.numCtx).toBe(4096);
    expect(repo.update('LLAMA3.2:LATEST', { numCtx: 8192 })).toEqual({
      ollamaTag: 'Llama3.2',
      numCtx: 8192,
      updatedAt: T1,
    });
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM model_settings').get()?.n,
    ).toBe(1);
  });

  it('없는 키는 그대로 두고 null이면 기본값(NULL)으로 되돌리되 행은 남긴다', () => {
    repo.update('qwen3:8b', { numCtx: 16384 });
    clock = T1;

    expect(repo.update('qwen3:8b', {})).toMatchObject({ numCtx: 16384 });
    expect(repo.update('qwen3:8b', { numCtx: null })).toEqual({
      ollamaTag: 'qwen3:8b',
      numCtx: null,
      updatedAt: T1,
    });
    expect(repo.get('qwen3:8b')).toEqual({
      ollamaTag: 'qwen3:8b',
      numCtx: null,
      updatedAt: T1,
    });
  });

  it('행이 없을 때 빈 변경은 모든 값이 NULL인 행을 만든다', () => {
    expect(repo.update('qwen3:8b', {})).toEqual({
      ollamaTag: 'qwen3:8b',
      numCtx: null,
      updatedAt: T0,
    });
  });
});
