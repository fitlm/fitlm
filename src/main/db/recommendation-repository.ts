// recommendations·recommendation_candidates 읽기·쓰기(F1-3·F1-4·F1-8). 0002 컬럼 포함.
import type { DatabaseSync } from 'node:sqlite';
import type { NewRecommendation } from '../services/recommend-create';
import type {
  RecommendationCandidateRecord,
  RecommendationRecord,
} from '../services/recommend-explain';
import type { RecommendationId } from '../../shared/ipc';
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

  return {
    getRecommendation(id) {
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
