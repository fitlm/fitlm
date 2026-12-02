// recommendations·recommendation_candidates 읽기. 쓰기는 F1-3 추천 생성에서 추가한다.
import type { DatabaseSync } from 'node:sqlite';
import type {
  RecommendationCandidateRecord,
  RecommendationRecord,
} from '../services/recommend-explain';
import type { RecommendationId } from '../../shared/ipc';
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
  };
}

export type RecommendationRepository = {
  getRecommendation: (id: RecommendationId) => RecommendationRecord | null;
};

export function createRecommendationRepository(
  db: DatabaseSync,
): RecommendationRepository {
  const selectRecommendation = db.prepare(
    `SELECT id, purpose, language, context_length, hardware_json, created_at
       FROM recommendations WHERE id = ?`,
  );
  const selectCandidates = db.prepare(
    `SELECT rank, model_id, model_name, quantization, ollama_tag,
            required_bytes, usage_pct, status, score
       FROM recommendation_candidates
      WHERE recommendation_id = ? ORDER BY rank`,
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
        createdAt: readString(row, 'created_at'),
      };
    },
  };
}
