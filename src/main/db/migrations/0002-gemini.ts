// 추천을 Gemini로 바꾸면서 추가(기능명세 5장 "Gemini 연동", docs/db-schema.md 6.7).
// 0001-init은 개발 PC에 이미 적용됐으므로 고치지 않고 이 파일로 더한다.
export const up = `
-- 기존 추천 행은 규칙 기반으로 만들어진 것이므로 기본값 'rule'
ALTER TABLE recommendations ADD COLUMN source TEXT NOT NULL DEFAULT 'rule'
  CHECK (source IN ('gemini', 'rule'));
ALTER TABLE recommendations ADD COLUMN fallback_reason TEXT
  CHECK (fallback_reason IS NULL OR fallback_reason IN
    ('NO_KEY', 'OFFLINE', 'KEY_INVALID', 'RATE_LIMITED', 'TIMEOUT', 'BAD_RESPONSE'));
ALTER TABLE recommendations ADD COLUMN summary TEXT;           -- Gemini 요약, 규칙이면 NULL
ALTER TABLE recommendation_candidates ADD COLUMN reason TEXT;  -- Gemini가 준 후보별 이유

CREATE TABLE recommendation_decisions (
  id INTEGER PRIMARY KEY,
  recommendation_id INTEGER NOT NULL REFERENCES recommendations(id) ON DELETE CASCADE,
  run_id INTEGER NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('gemini', 'rule')),
  fallback_reason TEXT
    CHECK (fallback_reason IS NULL OR fallback_reason IN
      ('NO_KEY', 'OFFLINE', 'KEY_INVALID', 'RATE_LIMITED', 'TIMEOUT', 'BAD_RESPONSE')),
  chosen_ollama_tag TEXT NOT NULL,
  chosen_model_id TEXT,                  -- 기준 데이터 미매칭 시 NULL
  reason TEXT NOT NULL,
  ranking_json TEXT NOT NULL CHECK (json_valid(ranking_json)),  -- [{ ollamaTag, reason }]
  created_at TEXT NOT NULL
);
-- 같은 추천·실행으로 여러 번 결정할 수 있고, 최신 행이 유효하다.
CREATE INDEX recommendation_decisions_latest
  ON recommendation_decisions (recommendation_id, run_id, created_at DESC);
`;
