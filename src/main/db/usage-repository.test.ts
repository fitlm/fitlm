import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { IN_MEMORY, openUserDb } from './connection';
import { createUsageRepository } from './usage-repository';

const OLD = '2026-12-01T00:00:00.000Z';
const NEW = '2026-12-12T00:00:00.000Z';

describe('createUsageRepository.listSince', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    db.prepare(
      `INSERT INTO chat_sessions (id, stage, created_at, updated_at)
       VALUES (1, 'solve', ?, ?)`,
    ).run(OLD, OLD);
    db.prepare(
      `INSERT INTO test_runs (id, purpose, model_tags_json, item_ids_json, status, started_at)
       VALUES (1, 'general', '[]', '[]', 'done', ?)`,
    ).run(OLD);
  });

  function chat(values: {
    provider: string | null;
    model?: string | null;
    createdAt: string;
    finishReason?: string | null;
  }) {
    db.prepare(
      `INSERT INTO chat_messages
         (session_id, role, kind, stage, content, provider, model, prompt_tokens,
          completion_tokens, tokens_per_sec, ttft_ms, finish_reason, created_at)
       VALUES (1, 'assistant', 'text', 'solve', '답', ?, ?, 10, 20, 30.5, 400, ?, ?)`,
    ).run(
      values.provider,
      values.model ?? null,
      values.finishReason ?? null,
      values.createdAt,
    );
  }

  function testResult(itemId: string, createdAt: string, tps: number | null) {
    db.prepare(
      `INSERT INTO test_results (run_id, item_id, ollama_tag, latency_ms, tokens_per_sec, created_at)
       VALUES (1, ?, 'qwen3:8b', 100, ?, ?)`,
    ).run(itemId, tps, createdAt);
  }

  it('since 이후의 답한 메시지와 테스트 결과를 읽는다', () => {
    chat({
      provider: 'ollama',
      model: 'qwen3:8b',
      createdAt: NEW,
      finishReason: 'length',
    });
    chat({ provider: 'gemini', model: 'gemini-x', createdAt: OLD });
    testResult('a', NEW, 12);
    testResult('b', OLD, 12);

    const records = createUsageRepository(db).listSince(
      '2026-12-10T00:00:00.000Z',
    );

    expect(records).toEqual([
      {
        at: NEW,
        provider: 'ollama',
        model: 'qwen3:8b',
        promptTokens: 10,
        completionTokens: 20,
        tokensPerSec: 30.5,
        ttftMs: 400,
        truncated: true,
      },
      {
        at: NEW,
        provider: 'ollama',
        model: 'qwen3:8b',
        promptTokens: null,
        completionTokens: null,
        tokensPerSec: 12,
        ttftMs: null,
        truncated: false,
      },
    ]);
  });

  it('테스트 문항도 길이 제한으로 잘렸으면(finish_reason length) 잘림으로 센다', () => {
    testResult('a', NEW, 12);
    db.prepare(
      "UPDATE test_results SET finish_reason = 'length' WHERE item_id = 'a'",
    ).run();
    testResult('b', NEW, 12);

    const records = createUsageRepository(db).listSince(OLD);

    expect(records.map((r) => r.truncated)).toEqual([true, false]);
  });

  it('사용자 메시지·카드(provider 없음)는 빼고, 모델 이름이 없으면 unknown', () => {
    chat({ provider: null, createdAt: NEW });
    chat({ provider: 'gemini', model: null, createdAt: NEW });
    testResult('timeout', NEW, null);

    const records = createUsageRepository(db).listSince(OLD);

    expect(records.map((r) => [r.provider, r.model, r.tokensPerSec])).toEqual([
      ['gemini', 'unknown', 30.5],
      ['ollama', 'qwen3:8b', null],
    ]);
  });
});
