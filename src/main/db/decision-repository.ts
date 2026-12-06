// recommendation_decisions 읽기·쓰기(F1-8, 마이그레이션 0002).
import type { DatabaseSync } from 'node:sqlite';
import type { DecisionRecord } from '../services/recommend-decide';
import type { DecisionResponse, FallbackReason } from '../../shared/ipc';
import { readNullableString, readNumber, readString, type Row } from './rows';

export type DecisionId = number;

export type DecisionRepository = {
  // 새 결정 id를 돌려준다. 챗봇 세션(F5-3)이 decisionId로 가리킨다.
  saveDecision: (decision: DecisionRecord) => DecisionId;
  getDecision: (id: DecisionId) => DecisionResponse | null;
};

const SOURCES = ['gemini', 'rule'] as const;
const FALLBACK_REASONS: readonly FallbackReason[] = [
  'NO_KEY',
  'OFFLINE',
  'KEY_INVALID',
  'RATE_LIMITED',
  'TIMEOUT',
  'BAD_RESPONSE',
];

function isRanking(value: unknown): value is DecisionResponse['ranking'] {
  return (
    Array.isArray(value) &&
    value.every(
      (r: unknown) =>
        typeof r === 'object' &&
        r !== null &&
        'ollamaTag' in r &&
        typeof r.ollamaTag === 'string' &&
        'reason' in r &&
        (r.reason === null || typeof r.reason === 'string'),
    )
  );
}

function toDecision(row: Row): DecisionResponse {
  const source = SOURCES.find((s) => s === readString(row, 'source'));
  if (!source) throw new Error('알 수 없는 recommendation_decisions.source');
  const rawReason = readNullableString(row, 'fallback_reason');
  const fallbackReason =
    rawReason === null
      ? null
      : (FALLBACK_REASONS.find((r) => r === rawReason) ?? null);
  const ranking: unknown = JSON.parse(readString(row, 'ranking_json'));
  if (!isRanking(ranking)) {
    throw new Error('recommendation_decisions.ranking_json 형식 다름');
  }
  return {
    recommendationId: readNumber(row, 'recommendation_id'),
    runId: readNumber(row, 'run_id'),
    source,
    fallbackReason,
    chosen: {
      ollamaTag: readString(row, 'chosen_ollama_tag'),
      modelId: readNullableString(row, 'chosen_model_id'),
    },
    reason: readString(row, 'reason'),
    ranking,
  };
}

export function createDecisionRepository(db: DatabaseSync): DecisionRepository {
  const insert = db.prepare(
    `INSERT INTO recommendation_decisions
       (recommendation_id, run_id, source, fallback_reason, chosen_ollama_tag,
        chosen_model_id, reason, ranking_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const select = db.prepare(
    'SELECT * FROM recommendation_decisions WHERE id = ?',
  );
  return {
    saveDecision(d) {
      return Number(
        insert.run(
          d.recommendationId,
          d.runId,
          d.source,
          d.fallbackReason,
          d.chosenOllamaTag,
          d.chosenModelId,
          d.reason,
          JSON.stringify(d.ranking),
          d.createdAt,
        ).lastInsertRowid,
      );
    },

    getDecision(id) {
      const row = select.get(id);
      return row ? toDecision(row) : null;
    },
  };
}
