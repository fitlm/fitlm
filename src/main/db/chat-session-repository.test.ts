import { describe, expect, it } from 'vitest';
import { createChatSessionRepository } from './chat-session-repository';
import { IN_MEMORY, openUserDb } from './connection';

const T = '2026-12-03T00:00:00.000Z';

describe('createChatSessionRepository', () => {
  it('세션의 문제 요약을 읽고, 세션이 없거나 요약이 비어 있으면 null', async () => {
    const db = await openUserDb(IN_MEMORY);
    const insert = db.prepare(
      `INSERT INTO chat_sessions (stage, problem_summary, created_at, updated_at)
       VALUES ('compare', ?, ?, ?)`,
    );
    insert.run(' 회의록 요약 ', T, T);
    insert.run(null, T, T);
    insert.run('   ', T, T);
    const repo = createChatSessionRepository(db);

    expect(repo.getProblemSummary(1)).toBe('회의록 요약');
    expect(repo.getProblemSummary(2)).toBeNull();
    expect(repo.getProblemSummary(3)).toBeNull();
    expect(repo.getProblemSummary(99)).toBeNull();
  });
});
