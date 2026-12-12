// recommendations·recommendation_candidates 읽기·쓰기(F1-3·F1-4·F1-8). 0002 컬럼 포함.
import type { DatabaseSync } from 'node:sqlite';
import type { NewRecommendation } from '../services/recommend-create';
import type {
  RecommendationCandidateRecord,
  RecommendationRecord,
} from '../services/recommend-explain';
import type {
  FallbackReason,
  RecommendationId,
  RecommendationResponse,
} from '../../shared/ipc';
import { withTransaction } from './connection';
import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
  type Row,
} from './rows';

function readCandidateStatus(row: Row): 'ok' | 'tight' {
  const status = readString(row, 'status');
  if (status !== 'ok' && status !== 'tight') {
    throw new Error(`알 수 없는 recommendation_candidates.status: ${status}`);
  }
  return status;
}

function readSource(row: Row): 'gemini' | 'rule' {
  const source = readString(row, 'source');
  if (source !== 'gemini' && source !== 'rule') {
    throw new Error(`알 수 없는 recommendations.source: ${source}`);
  }
  return source;
}

const FALLBACK_REASONS: readonly FallbackReason[] = [
  'NO_KEY',
  'OFFLINE',
  'KEY_INVALID',
  'RATE_LIMITED',
  'TIMEOUT',
  'BAD_RESPONSE',
];

function readFallbackReason(row: Row): FallbackReason | null {
  const value = readNullableString(row, 'fallback_reason');
  if (value === null) return null;
  const reason = FALLBACK_REASONS.find((r) => r === value);
  if (!reason) {
    throw new Error(`알 수 없는 recommendations.fallback_reason: ${value}`);
  }
  return reason;
}

function toCandidate(row: Row): RecommendationCandidateRecord {
  return {
    rank: readNumber(row, 'rank'),
    modelId: readString(row, 'model_id'),
    modelName: readString(row, 'model_name'),
    quantization: readString(row, 'quantization'),
    ollamaTag: readNullableString(row, 'ollama_tag'),
    requiredBytes: readNumber(row, 'required_bytes'),
    usagePct: readNumber(row, 'usage_pct'),
    status: readCandidateStatus(row),
    score: readNullableNumber(row, 'score'),
    reason: readNullableString(row, 'reason'),
  };
}

export type RecommendationRepository = {
  getRecommendation: (id: RecommendationId) => RecommendationRecord | null;
  saveRecommendation: (recommendation: NewRecommendation) => RecommendationId;
  // 챗봇 추천 카드(F5-3)에 그릴 F1-3 응답 모양. 언어는 기준 데이터에서 채운다.
  getRecommendationResponse: (
    id: RecommendationId,
    languagesOf: (modelId: string) => string[],
  ) => RecommendationResponse | null;
};

export function createRecommendationRepository(
  db: DatabaseSync,
): RecommendationRepository {
  const selectRecommendation = db.prepare(
    `SELECT id, purpose, language, context_length, hardware_json, source,
            summary, created_at
       FROM recommendations WHERE id = ?`,
  );
  const selectCandidates = db.prepare(
    `SELECT rank, model_id, model_name, quantization, ollama_tag,
            required_bytes, usage_pct, status, score, reason
       FROM recommendation_candidates
      WHERE recommendation_id = ? ORDER BY rank`,
  );
  const selectFallbackReason = db.prepare(
    'SELECT fallback_reason FROM recommendations WHERE id = ?',
  );
  const insertRecommendation = db.prepare(
    `INSERT INTO recommendations
       (purpose, language, context_length, limit_count, hardware_json,
        source, fallback_reason, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertCandidate = db.prepare(
    `INSERT INTO recommendation_candidates
       (recommendation_id, rank, model_id, model_name, quantization, ollama_tag,
        required_bytes, usage_pct, status, score, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  function getRecommendation(
    id: RecommendationId,
  ): RecommendationRecord | null {
    const row = selectRecommendation.get(id);
    if (!row) return null;
    return {
      id: readNumber(row, 'id'),
      purpose: readString(row, 'purpose'),
      language: readNullableString(row, 'language'),
      contextLength: readNumber(row, 'context_length'),
      hardware: JSON.parse(readString(row, 'hardware_json')),
      candidates: selectCandidates.all(id).map(toCandidate),
      source: readSource(row),
      summary: readNullableString(row, 'summary'),
      createdAt: readString(row, 'created_at'),
    };
  }

  return {
    getRecommendation,

    getRecommendationResponse(id, languagesOf) {
      const record = getRecommendation(id);
      const row = selectFallbackReason.get(id);
      if (!record || !row) return null;
      return {
        recommendationId: record.id,
        source: record.source,
        fallbackReason: readFallbackReason(row),
        summary: record.summary,
        candidates: record.candidates.map((c) => ({
          modelId: c.modelId,
          // origin은 저장하지 않고 id 접두사로 정한다(docs/db-schema.md 3장)
          origin: c.modelId.startsWith('hf:') ? 'hf' : 'catalog',
          model: c.modelName,
          quantization: c.quantization,
          requiredBytes: c.requiredBytes,
          usagePct: c.usagePct,
          status: c.status,
          languages: languagesOf(c.modelId),
          score: c.score,
          ollamaTag: c.ollamaTag,
          reason: c.reason,
        })),
      };
    },

    // 추천과 후보를 트랜잭션 하나로 저장해 후보 없는 추천 행이 남지 않게 한다.
    saveRecommendation(r) {
      return withTransaction(db, () => {
        const id = Number(
          insertRecommendation.run(
            r.purpose,
            r.language,
            r.contextLength,
            r.limit,
            JSON.stringify(r.hardware),
            r.source,
            r.fallbackReason,
            r.summary,
            r.createdAt,
          ).lastInsertRowid,
        );
        r.candidates.forEach((c, rank) => {
          insertCandidate.run(
            id,
            rank,
            c.modelId,
            c.model,
            c.quantization,
            c.ollamaTag,
            c.requiredBytes,
            c.usagePct,
            c.status,
            c.score,
            c.reason,
          );
        });
        return id;
      });
    },
  };
}
