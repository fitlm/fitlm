// 챗봇 세션 저장소(docs/db-schema.md 6.8 chat_sessions). F5를 구현하면서 넓힌다.
// 지금은 맞춤 테스트(F1-6)가 세션의 문제 요약을 읽는 데만 쓴다.
import type { DatabaseSync } from 'node:sqlite';
import { readNullableString } from './rows';

export type ChatSessionRepository = {
  // 세션이 없거나 요약이 아직 없으면 null
  getProblemSummary: (sessionId: number) => string | null;
};

export function createChatSessionRepository(
  db: DatabaseSync,
): ChatSessionRepository {
  const selectSummary = db.prepare(
    'SELECT problem_summary FROM chat_sessions WHERE id = ?',
  );
  return {
    getProblemSummary(sessionId) {
      const row = selectSummary.get(sessionId);
      if (!row) return null;
      const summary = readNullableString(row, 'problem_summary')?.trim();
      return summary ? summary : null;
    },
  };
}
