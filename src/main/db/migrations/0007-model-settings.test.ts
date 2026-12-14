import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../connection';
import { MIGRATIONS } from './index';

const T = '2026-12-14T00:00:00.000Z';

describe('0007-model-settings: 모델 실행 설정', () => {
  it('문맥 길이는 NULL이거나 1,024 이상만 받는다', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS);
    const insert = db.prepare(
      'INSERT INTO model_settings (ollama_tag, num_ctx, updated_at) VALUES (?, ?, ?)',
    );

    insert.run('a:1b', null, T);
    insert.run('b:1b', 1024, T);
    expect(() => insert.run('c:1b', 1023, T)).toThrow(/CHECK/);
    expect(() => insert.run('a:1b', 2048, T)).toThrow(/UNIQUE|PRIMARY/);
  });
});
