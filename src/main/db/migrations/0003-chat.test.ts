import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../connection';
import { MIGRATIONS } from './index';

const T = '2026-12-03T00:00:00.000Z';

function openAt(version: number) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, version));
  return db;
}

describe('0003-chat: 기존 데이터 이전', () => {
  it('test_results를 다시 만들면서 기존 행의 id·값을 그대로 옮기고 score를 채운다', () => {
    const db = openAt(2);
    db.exec(`
      INSERT INTO test_runs (purpose, model_tags_json, item_ids_json, status, started_at)
        VALUES ('general', '["m"]', '["a","b","c"]', 'done', '${T}');
      INSERT INTO test_results
        (id, run_id, item_id, ollama_tag, is_correct, answer, latency_ms, tokens_per_sec, response_text, error, created_at)
      VALUES
        (7, 1, 'a', 'm', 1, 'B', 120, 30.5, 'B입니다', NULL, '${T}'),
        (8, 1, 'b', 'm', 0, 'C', 100, 31.0, 'C', NULL, '${T}'),
        (9, 1, 'c', 'm', 0, NULL, NULL, NULL, NULL, 'OLLAMA_TIMEOUT', '${T}');
      INSERT INTO installed_models (model_name, source, ollama_tag, size_bytes, installed_at)
        VALUES ('M', 'ollama', 'm', 1, '${T}');
    `);

    migrate(db, MIGRATIONS.slice(0, 3));

    expect(
      db
        .prepare(
          `SELECT id, item_id, is_correct, answer, score, question, judge_reason,
                  latency_ms, tokens_per_sec, response_text, error
           FROM test_results ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        id: 7,
        item_id: 'a',
        is_correct: 1,
        answer: 'B',
        score: 10,
        question: null,
        judge_reason: null,
        latency_ms: 120,
        tokens_per_sec: 30.5,
        response_text: 'B입니다',
        error: null,
      },
      {
        id: 8,
        item_id: 'b',
        is_correct: 0,
        answer: 'C',
        score: 0,
        question: null,
        judge_reason: null,
        latency_ms: 100,
        tokens_per_sec: 31,
        response_text: 'C',
        error: null,
      },
      {
        id: 9,
        item_id: 'c',
        is_correct: 0,
        answer: null,
        score: null,
        question: null,
        judge_reason: null,
        latency_ms: null,
        tokens_per_sec: null,
        response_text: null,
        error: 'OLLAMA_TIMEOUT',
      },
    ]);
    expect(
      db
        .prepare('SELECT mode, fallback_reason, session_id FROM test_runs')
        .get(),
    ).toEqual({ mode: 'benchmark', fallback_reason: null, session_id: null });
    expect(
      db.prepare('SELECT added_by_session_id FROM installed_models').get(),
    ).toEqual({ added_by_session_id: null });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // 다시 만든 뒤에도 실행을 지우면 결과가 같이 지워진다
    db.exec('DELETE FROM test_runs');
    expect(db.prepare('SELECT count(*) AS n FROM test_results').get()).toEqual({
      n: 0,
    });
  });
});

describe('0003-chat 스키마 제약', () => {
  let db: DatabaseSync;
  const run = (sql: string, ...params: SQLInputValue[]) =>
    db.prepare(sql).run(...params);
  const count = (table: string) =>
    db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n;

  beforeEach(() => {
    db = openAt(3);
    run(
      `INSERT INTO test_runs (purpose, model_tags_json, item_ids_json, status, started_at)
       VALUES ('general', '["m"]', '[]', 'running', ?)`,
      T,
    );
  });

  const createSession = (stage = 'consult') =>
    run(
      'INSERT INTO chat_sessions (stage, created_at, updated_at) VALUES (?, ?, ?)',
      stage,
      T,
      T,
    );

  it('맞춤 테스트 결과는 is_correct가 NULL이고 score는 0~10만 받는다', () => {
    const insert = (itemId: string, score: number | null) =>
      run(
        `INSERT INTO test_results (run_id, item_id, ollama_tag, question, score, judge_reason, created_at)
         VALUES (1, ?, 'm', '질문', ?, '이유', ?)`,
        itemId,
        score,
        T,
      );

    insert('custom-1', 7.5);
    insert('custom-2', null);
    expect(() => insert('custom-3', 10.5)).toThrow(/CHECK/);
    expect(() => insert('custom-4', -1)).toThrow(/CHECK/);
    expect(
      db
        .prepare(
          "SELECT is_correct FROM test_results WHERE item_id = 'custom-1'",
        )
        .get(),
    ).toEqual({ is_correct: null });
  });

  it('test_runs의 mode·fallback_reason은 정해진 값만 받는다', () => {
    expect(() => run("UPDATE test_runs SET mode = 'auto'")).toThrow(/CHECK/);
    expect(() => run("UPDATE test_runs SET fallback_reason = 'OTHER'")).toThrow(
      /CHECK/,
    );
    run("UPDATE test_runs SET mode = 'custom', fallback_reason = NULL");
    run("UPDATE test_runs SET mode = 'benchmark', fallback_reason = 'NO_KEY'");
  });

  it('세션은 단계·intake JSON을 검사하고 제목 기본값은 빈 문자열이다', () => {
    expect(() => createSession('done')).toThrow(/CHECK/);
    expect(() =>
      run(
        `INSERT INTO chat_sessions (stage, intake_json, created_at, updated_at)
         VALUES ('consult', '{broken', ?, ?)`,
        T,
        T,
      ),
    ).toThrow(/json_valid/);
    createSession();
    expect(db.prepare('SELECT title FROM chat_sessions').get()).toEqual({
      title: '',
    });
  });

  it('메시지는 역할·종류·단계·제공자·종료 사유를 검사한다', () => {
    createSession();
    const insert = (
      role: string,
      kind: string,
      stage: string,
      provider: string | null,
      finishReason: string | null,
    ) =>
      run(
        `INSERT INTO chat_messages (session_id, role, kind, stage, content, provider, finish_reason, created_at)
         VALUES (1, ?, ?, ?, '', ?, ?, ?)`,
        role,
        kind,
        stage,
        provider,
        finishReason,
        T,
      );

    expect(() => insert('bot', 'text', 'consult', null, null)).toThrow(/CHECK/);
    expect(() => insert('user', 'card', 'consult', null, null)).toThrow(
      /CHECK/,
    );
    expect(() => insert('user', 'text', 'done', null, null)).toThrow(/CHECK/);
    expect(() =>
      insert('assistant', 'text', 'consult', 'openai', 'stop'),
    ).toThrow(/CHECK/);
    expect(() =>
      insert('assistant', 'text', 'solve', 'ollama', 'timeout'),
    ).toThrow(/CHECK/);
    insert('assistant', 'text', 'solve', 'ollama', 'length');
    insert('assistant', 'recommendation', 'compare', null, null);
    // error는 CHECK가 없어 새 오류 코드도 저장된다
    run("UPDATE chat_messages SET error = 'OLLAMA_UNAVAILABLE' WHERE id = 1");
  });

  it('세션을 지우면 메시지는 지워지고 테스트·설치 기록은 세션 연결만 끊긴다', () => {
    createSession('compare');
    run(
      "INSERT INTO chat_messages (session_id, role, stage, content, created_at) VALUES (1, 'user', 'consult', '안녕', ?)",
      T,
    );
    run('UPDATE test_runs SET session_id = 1');
    run(
      `INSERT INTO installed_models (model_name, source, ollama_tag, size_bytes, installed_at, added_by_session_id)
       VALUES ('M', 'ollama', 'm', 1, ?, 1)`,
      T,
    );
    run('UPDATE chat_sessions SET run_id = 1');

    run('DELETE FROM chat_sessions WHERE id = 1');

    expect(count('chat_messages')).toBe(0);
    expect(count('test_runs')).toBe(1);
    expect(db.prepare('SELECT session_id FROM test_runs').get()).toEqual({
      session_id: null,
    });
    expect(
      db.prepare('SELECT added_by_session_id FROM installed_models').get(),
    ).toEqual({ added_by_session_id: null });
  });

  it('세션이 가리키는 실행을 지우면 세션의 run_id만 NULL이 된다', () => {
    createSession('compare');
    run('UPDATE chat_sessions SET run_id = 1');
    run('DELETE FROM test_runs WHERE id = 1');
    expect(db.prepare('SELECT run_id FROM chat_sessions').get()).toEqual({
      run_id: null,
    });
  });

  it('없는 세션에는 메시지를 넣을 수 없다', () => {
    expect(() =>
      run(
        "INSERT INTO chat_messages (session_id, role, stage, content, created_at) VALUES (99, 'user', 'consult', 'x', ?)",
        T,
      ),
    ).toThrow(/FOREIGN KEY/);
  });

  it('F6-3 사용량 조회는 부분 인덱스를 탄다', () => {
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT provider, model, count(*) FROM chat_messages
         WHERE provider IS NOT NULL AND created_at >= ?
         GROUP BY provider, model`,
      )
      .all(T)
      .map((row) => String(row.detail));
    expect(plan.some((d) => d.includes('chat_messages_usage'))).toBe(true);
  });
});
