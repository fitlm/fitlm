import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { IN_MEMORY, openUserDb } from './connection';
import { createDecisionRepository } from './decision-repository';
import { createRecommendationRepository } from './recommendation-repository';
import { createSettingsRepository, SETTING_KEYS } from './settings-repository';

const T = '2026-12-03T00:00:00.000Z';

describe('createRecommendationRepository', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
  });

  function insertRecommendation(hardware: unknown = { availableBytes: 1 }) {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO recommendations (purpose, language, context_length, limit_count, hardware_json, created_at)
         VALUES ('coding', NULL, 4096, 5, ?, ?)`,
      )
      .run(JSON.stringify(hardware), T);
    return Number(lastInsertRowid);
  }

  function insertCandidate(
    recommendationId: number,
    rank: number,
    ollamaTag: string | null,
    score: number | null,
  ) {
    db.prepare(
      `INSERT INTO recommendation_candidates
         (recommendation_id, rank, model_id, model_name, quantization, ollama_tag,
          required_bytes, usage_pct, status, score)
       VALUES (?, ?, ?, ?, 'Q4_K_M', ?, 1000, 42.5, 'ok', ?)`,
    ).run(recommendationId, rank, `m-${rank}`, `M${rank}`, ollamaTag, score);
  }

  it('추천과 후보를 순위순으로 읽고 JSON·null을 복원한다', () => {
    const id = insertRecommendation({
      availableBytes: 8,
      memoryType: 'unified',
    });
    insertCandidate(id, 1, null, null);
    insertCandidate(id, 0, 'm0:7b', 70.5);

    expect(createRecommendationRepository(db).getRecommendation(id)).toEqual({
      id,
      purpose: 'coding',
      language: null,
      contextLength: 4096,
      hardware: { availableBytes: 8, memoryType: 'unified' },
      candidates: [
        {
          rank: 0,
          modelId: 'm-0',
          modelName: 'M0',
          quantization: 'Q4_K_M',
          ollamaTag: 'm0:7b',
          requiredBytes: 1000,
          usagePct: 42.5,
          status: 'ok',
          score: 70.5,
        },
        expect.objectContaining({ rank: 1, ollamaTag: null, score: null }),
      ],
      createdAt: T,
    });
  });

  it('없는 추천이면 null', () => {
    expect(createRecommendationRepository(db).getRecommendation(9)).toBeNull();
  });
});

describe('createSettingsRepository', () => {
  it('JSON 값을 읽고, 없으면 null', async () => {
    const db = await openUserDb(IN_MEMORY);
    const settings = createSettingsRepository(db);

    expect(settings.get(SETTING_KEYS.explainModel)).toBeNull();
    db.prepare('INSERT INTO settings VALUES (?, ?, ?)').run(
      SETTING_KEYS.explainModel,
      JSON.stringify('qwen2.5:3b'),
      T,
    );
    expect(settings.get(SETTING_KEYS.explainModel)).toBe('qwen2.5:3b');
  });
});

describe('createSettingsRepository 쓰기 (F1-9)', () => {
  it('값을 저장·덮어쓰기·삭제한다', async () => {
    const db = await openUserDb(IN_MEMORY);
    const settings = createSettingsRepository(db, () => new Date(T));

    settings.set(SETTING_KEYS.geminiApiKey, 'cipher-1');
    settings.set(SETTING_KEYS.geminiApiKey, 'cipher-2');
    expect(settings.get(SETTING_KEYS.geminiApiKey)).toBe('cipher-2');
    expect(db.prepare('SELECT count(*) AS n FROM settings').get()).toEqual({
      n: 1,
    });

    settings.delete(SETTING_KEYS.geminiApiKey);
    settings.delete(SETTING_KEYS.geminiApiKey);
    expect(settings.get(SETTING_KEYS.geminiApiKey)).toBeNull();
  });
});

describe('createDecisionRepository (F1-8)', () => {
  it('결정을 저장하고 순위는 JSON으로 남긴다', async () => {
    const db = await openUserDb(IN_MEMORY);
    db.prepare(
      `INSERT INTO recommendations (purpose, context_length, limit_count, hardware_json, created_at)
       VALUES ('g', 4096, 5, '{}', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO test_runs (purpose, model_tags_json, item_ids_json, status, started_at)
       VALUES ('g', '[]', '[]', 'done', ?)`,
    ).run(T);

    createDecisionRepository(db).saveDecision({
      recommendationId: 1,
      runId: 1,
      source: 'rule',
      fallbackReason: 'NO_KEY',
      reason: '정답률이 가장 높음',
      chosenOllamaTag: 'a:7b',
      chosenModelId: null,
      ranking: [{ ollamaTag: 'a:7b', reason: null }],
      createdAt: T,
    });

    expect(
      db.prepare('SELECT * FROM recommendation_decisions').get(),
    ).toMatchObject({
      source: 'rule',
      fallback_reason: 'NO_KEY',
      chosen_ollama_tag: 'a:7b',
      chosen_model_id: null,
      ranking_json: '[{"ollamaTag":"a:7b","reason":null}]',
    });
    // 0002 이전 기본값: 기존 추천 행은 규칙 기반
    expect(db.prepare('SELECT source FROM recommendations').get()).toEqual({
      source: 'rule',
    });
  });
});
