// recommendation_decisions 쓰기(F1-8, 마이그레이션 0002).
import type { DatabaseSync } from 'node:sqlite';
import type { DecisionRecord } from '../services/recommend-decide';

export type DecisionRepository = {
  saveDecision: (decision: DecisionRecord) => void;
};

export function createDecisionRepository(db: DatabaseSync): DecisionRepository {
  const insert = db.prepare(
    `INSERT INTO recommendation_decisions
       (recommendation_id, run_id, source, fallback_reason, chosen_ollama_tag,
        chosen_model_id, reason, ranking_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return {
    saveDecision(d) {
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
      );
    },
  };
}
