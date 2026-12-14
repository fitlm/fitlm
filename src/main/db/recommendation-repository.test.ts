import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { IN_MEMORY, openUserDb } from './connection';
import { createDecisionRepository } from './decision-repository';
import { createHardwareProfileReader } from './hardware-profile-repository';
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
          reason: null,
        },
        expect.objectContaining({ rank: 1, ollamaTag: null, score: null }),
      ],
      source: 'rule',
      summary: null,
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

    const decisions = createDecisionRepository(db);
    const decisionId = decisions.saveDecision({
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
    // 챗봇 결정 카드(F5-3)가 id로 다시 읽는다
    expect(decisions.getDecision(decisionId)).toEqual({
      recommendationId: 1,
      runId: 1,
      source: 'rule',
      fallbackReason: 'NO_KEY',
      chosen: { ollamaTag: 'a:7b', modelId: null },
      reason: '정답률이 가장 높음',
      ranking: [{ ollamaTag: 'a:7b', reason: null }],
    });
    expect(decisions.getDecision(decisionId + 1)).toBeNull();
    // 0002 이전 기본값: 기존 추천 행은 규칙 기반
    expect(db.prepare('SELECT source FROM recommendations').get()).toEqual({
      source: 'rule',
    });
  });
});

describe('추천 저장 (F1-3)', () => {
  it('추천·후보를 0002 컬럼까지 저장하고 순위대로 다시 읽는다', async () => {
    const db = await openUserDb(IN_MEMORY);
    const repo = createRecommendationRepository(db);
    const candidate = {
      modelId: 'qwen-7b',
      origin: 'catalog' as const,
      model: 'Qwen 7B',
      quantization: 'Q8_0',
      requiredBytes: 9_000,
      usagePct: 54.1,
      status: 'ok' as const,
      languages: ['ko'],
      score: 1300,
      ollamaTag: 'qwen:7b',
      reason: '여유 있음',
    };

    const id = repo.saveRecommendation({
      purpose: 'coding',
      language: 'ko',
      contextLength: 4096,
      problemSummary: null,
      expandCandidates: false,
      limit: 5,
      hardware: { availableBytes: 16, bandwidthBytesPerSec: null },
      source: 'gemini',
      fallbackReason: null,
      summary: '요약',
      candidates: [
        candidate,
        {
          ...candidate,
          modelId: 'mid-14b',
          status: 'tight',
          score: null,
          reason: null,
        },
      ],
      createdAt: T,
    });

    expect(repo.getRecommendation(id)).toMatchObject({
      id,
      source: 'gemini',
      summary: '요약',
      hardware: { availableBytes: 16, bandwidthBytesPerSec: null },
      candidates: [
        {
          rank: 0,
          modelId: 'qwen-7b',
          modelName: 'Qwen 7B',
          reason: '여유 있음',
        },
        {
          rank: 1,
          modelId: 'mid-14b',
          status: 'tight',
          score: null,
          reason: null,
        },
      ],
    });
    expect(
      db
        .prepare('SELECT fallback_reason, limit_count FROM recommendations')
        .get(),
    ).toEqual({ fallback_reason: null, limit_count: 5 });
  });

  it('챗봇 추천 카드용으로 F1-3 응답 모양을 다시 만든다', async () => {
    const db = await openUserDb(IN_MEMORY);
    const repo = createRecommendationRepository(db);
    const candidate = {
      modelId: 'qwen-7b',
      origin: 'catalog' as const,
      model: 'Qwen 7B',
      quantization: 'Q4_K_M',
      requiredBytes: 9_000,
      usagePct: 54.1,
      status: 'ok' as const,
      languages: ['ko'],
      score: null,
      ollamaTag: 'qwen:7b',
      reason: null,
    };
    const id = repo.saveRecommendation({
      purpose: 'coding',
      language: null,
      contextLength: 4096,
      problemSummary: null,
      expandCandidates: false,
      limit: 5,
      hardware: { availableBytes: 16, bandwidthBytesPerSec: null },
      source: 'rule',
      fallbackReason: 'OFFLINE',
      summary: null,
      candidates: [
        candidate,
        {
          ...candidate,
          modelId: 'hf:bartowski/M-GGUF',
          origin: 'hf' as const,
          ollamaTag: 'hf.co/bartowski/M-GGUF:Q4_K_M',
        },
      ],
      createdAt: T,
    });

    expect(
      repo.getRecommendationResponse(id, (modelId) =>
        modelId === 'qwen-7b' ? ['ko', 'en'] : [],
      ),
    ).toEqual({
      recommendationId: id,
      source: 'rule',
      fallbackReason: 'OFFLINE',
      summary: null,
      // origin은 저장하지 않고 hf: 접두사로 다시 정한다
      candidates: [
        { ...candidate, languages: ['ko', 'en'] },
        {
          ...candidate,
          modelId: 'hf:bartowski/M-GGUF',
          origin: 'hf',
          ollamaTag: 'hf.co/bartowski/M-GGUF:Q4_K_M',
          languages: [],
        },
      ],
    });
    expect(repo.getRecommendationResponse(id + 1, () => [])).toBeNull();
  });

  it('후보 저장 중 실패하면 추천 행도 남기지 않는다', async () => {
    const db = await openUserDb(IN_MEMORY);
    const repo = createRecommendationRepository(db);

    expect(() =>
      repo.saveRecommendation({
        purpose: 'coding',
        language: null,
        contextLength: 4096,
        problemSummary: null,
        expandCandidates: false,
        limit: 5,
        hardware: { availableBytes: 16, bandwidthBytesPerSec: null },
        source: 'rule',
        fallbackReason: 'NO_KEY',
        summary: null,
        candidates: [
          {
            modelId: 'm',
            origin: 'catalog',
            model: 'M',
            quantization: 'Q4',
            requiredBytes: 1,
            usagePct: 1,
            // CHECK 제약(ok·tight)에 걸린다
            status: 'no' as unknown as 'ok',
            languages: [],
            score: null,
            ollamaTag: null,
            reason: null,
          },
        ],
        createdAt: T,
      }),
    ).toThrow(/CHECK/);
    expect(
      db.prepare('SELECT count(*) AS n FROM recommendations').get(),
    ).toEqual({
      n: 0,
    });
  });
});

describe('createHardwareProfileReader (F1-3)', () => {
  it('프로필이 없으면 null, 있으면 감지 요약을 돌려주고 수동 보정은 반영하지 않는다', async () => {
    const db = await openUserDb(IN_MEMORY);
    const reader = createHardwareProfileReader(db);
    expect(reader.getStoredHardware()).toBeNull();

    db.prepare(
      `INSERT INTO hardware_profile
         (id, gpus_json, memory_type, available_bytes, bandwidth_bytes_per_sec,
          ram_bytes, cpu_cores, cpu_model, os, confidence, detected_at)
       VALUES (1, ?, 'unified', 12, 273, 16, 12, 'M4 Pro', 'darwin', 'detected', ?)`,
    ).run(JSON.stringify([{ name: 'Apple M4 Pro', vramBytes: null }]), T);
    expect(reader.getStoredHardware()).toEqual({
      availableBytes: 12,
      bandwidthBytesPerSec: 273,
      memoryType: 'unified',
      ramBytes: 16,
      os: 'darwin',
      gpus: [{ name: 'Apple M4 Pro' }],
    });

    db.prepare(
      'UPDATE hardware_profile SET override_available_bytes = 10',
    ).run();
    // 보정 반영은 services/hardware-resolve가 한다(이중 적용 방지).
    expect(reader.getStoredHardware()?.availableBytes).toBe(12);
  });
});
