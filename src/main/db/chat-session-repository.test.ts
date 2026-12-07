import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatIntake } from '../../shared/ipc';
import {
  createChatSessionRepository,
  type ChatSessionRepository,
} from './chat-session-repository';
import { IN_MEMORY, openUserDb } from './connection';

const T0 = '2026-12-03T00:00:00.000Z';
const T1 = '2026-12-03T00:01:00.000Z';
const T2 = '2026-12-03T00:02:00.000Z';

const INTAKE: ChatIntake = {
  ready: true,
  title: '회의록 요약',
  purpose: 'general',
  language: 'ko',
  contextLength: 8192,
  problemSummary: '회의록을 세 줄로 요약',
};

describe('createChatSessionRepository', () => {
  let db: DatabaseSync;
  let repo: ChatSessionRepository;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    repo = createChatSessionRepository(db);
  });

  const userMessage = (sessionId: number, content: string, createdAt = T0) =>
    repo.addMessage({
      sessionId,
      role: 'user',
      kind: 'text',
      stage: 'consult',
      content,
      provider: null,
      model: null,
      finishReason: 'stop',
      createdAt,
    });

  it('세션을 만들면 빈 제목·빈 메시지의 상세를 돌려준다', () => {
    const id = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
    });

    expect(repo.getSession(id)).toEqual({
      id,
      title: '',
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
      updatedAt: T0,
      intake: null,
      problemSummary: null,
      recommendationId: null,
      runId: null,
      decisionId: null,
      messages: [],
    });
    expect(repo.getSession(99)).toBeNull();
  });

  it('세션 필드를 갱신하고 intake는 JSON으로 저장했다가 그대로 읽는다', () => {
    const id = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
    });

    repo.updateSession(
      id,
      { title: '회의록', intake: INTAKE, problemSummary: '요약' },
      T1,
    );

    expect(repo.getSession(id)).toMatchObject({
      title: '회의록',
      intake: INTAKE,
      problemSummary: '요약',
      updatedAt: T1,
    });
    expect(repo.getProblemSummary(id)).toBe('요약');
  });

  it('메시지를 더하면 세션 수정 시각이 바뀌고 목록은 최근 수정 순이다', () => {
    const a = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
    });
    const b = repo.createSession({
      stage: 'solve',
      chosenOllamaTag: 'qwen3:8b',
      createdAt: T1,
    });

    userMessage(a, '안녕', T2);

    expect(repo.listSessions().map((s) => [s.id, s.updatedAt])).toEqual([
      [a, T2],
      [b, T1],
    ]);
  });

  it('생성 중 메시지는 finishReason null로 만들고, 끝나면 측정값과 함께 채운다', () => {
    const id = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
    });
    const pending = repo.addMessage({
      sessionId: id,
      role: 'assistant',
      kind: 'text',
      stage: 'consult',
      content: '',
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      options: { temperature: 0.2 },
      finishReason: null,
      createdAt: T0,
    });
    expect(pending).toMatchObject({ content: '', finishReason: null });

    const done = repo.updateMessage(pending.id, {
      content: '어떤 언어로 쓰나요?',
      latencyMs: 1200,
      finishReason: 'stop',
    });

    expect(done).toEqual({
      id: pending.id,
      sessionId: id,
      role: 'assistant',
      kind: 'text',
      stage: 'consult',
      content: '어떤 언어로 쓰나요?',
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      promptTokens: null,
      completionTokens: null,
      ttftMs: null,
      latencyMs: 1200,
      loadMs: null,
      tokensPerSec: null,
      options: { temperature: 0.2 },
      finishReason: 'stop',
      error: null,
      createdAt: T0,
    });
  });

  it('단계별 메시지를 시간순으로 읽는다', () => {
    const id = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
    });
    userMessage(id, '첫 질문');
    repo.addMessage({
      sessionId: id,
      role: 'system',
      kind: 'handoff',
      stage: 'solve',
      content: '여기부터',
      provider: null,
      model: null,
      finishReason: 'stop',
      createdAt: T1,
    });
    userMessage(id, '둘째 질문', T2);

    expect(repo.listStageMessages(id, 'consult').map((m) => m.content)).toEqual(
      ['첫 질문', '둘째 질문'],
    );
    expect(repo.getSession(id)?.messages).toHaveLength(3);
  });

  it('세션을 지우면 메시지도 지워지고, 없는 세션이면 false', () => {
    const id = repo.createSession({
      stage: 'consult',
      chosenOllamaTag: null,
      createdAt: T0,
    });
    userMessage(id, '안녕');

    expect(repo.deleteSession(id)).toBe(true);
    expect(db.prepare('SELECT count(*) AS n FROM chat_messages').get()).toEqual(
      { n: 0 },
    );
    expect(repo.deleteSession(id)).toBe(false);
  });

  it('문제 요약은 앞뒤 공백을 지우고, 세션이 없거나 비어 있으면 null', () => {
    const insert = db.prepare(
      `INSERT INTO chat_sessions (stage, problem_summary, created_at, updated_at)
       VALUES ('compare', ?, ?, ?)`,
    );
    insert.run(' 회의록 요약 ', T0, T0);
    insert.run(null, T0, T0);
    insert.run('   ', T0, T0);

    expect(repo.getProblemSummary(1)).toBe('회의록 요약');
    expect(repo.getProblemSummary(2)).toBeNull();
    expect(repo.getProblemSummary(3)).toBeNull();
    expect(repo.getProblemSummary(99)).toBeNull();
  });
});
