// 챗봇(기능명세 8장 F5)과 맞춤·기본 테스트(F1-6), 비교 후 삭제(F4-4·F4-5)를 위해 추가
// (docs/db-schema.md 6.8). 0001·0002는 개발 PC에 이미 적용됐으므로 고치지 않고 이 파일로 더한다.
export const up = `
-- 챗봇 세션 (F5-1~F5-4). 한 문제 = 한 세션
CREATE TABLE chat_sessions (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',        -- 첫 사용자 메시지 전까지 빈 문자열
  stage TEXT NOT NULL CHECK (stage IN ('consult', 'compare', 'solve')),
  intake_json TEXT CHECK (intake_json IS NULL OR json_valid(intake_json)),  -- F5-2 intake
  problem_summary TEXT,
  recommendation_id INTEGER REFERENCES recommendations(id) ON DELETE SET NULL,
  run_id INTEGER REFERENCES test_runs(id) ON DELETE SET NULL,
  decision_id INTEGER REFERENCES recommendation_decisions(id) ON DELETE SET NULL,
  chosen_ollama_tag TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX chat_sessions_updated_at ON chat_sessions (updated_at DESC);

-- 대화와 추론 기록 (F5-2·F5-5, F6-3 통계 원본)
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  kind TEXT NOT NULL DEFAULT 'text'
    CHECK (kind IN ('text', 'recommendation', 'compare', 'decision', 'handoff')),
  stage TEXT NOT NULL CHECK (stage IN ('consult', 'compare', 'solve')),
  content TEXT NOT NULL,                 -- 카드 kind는 가리키는 id의 JSON
  provider TEXT CHECK (provider IS NULL OR provider IN ('gemini', 'ollama')),
  model TEXT,                            -- provider가 NULL이면 NULL
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  ttft_ms INTEGER,
  latency_ms INTEGER,
  load_ms INTEGER,                       -- Ollama load_duration, Gemini는 NULL
  tokens_per_sec REAL,                   -- Gemini는 NULL
  options_json TEXT CHECK (options_json IS NULL OR json_valid(options_json)),
  finish_reason TEXT
    CHECK (finish_reason IS NULL OR finish_reason IN ('stop', 'length', 'cancelled', 'error')),
  -- 값이 늘 때마다 테이블을 다시 만들지 않도록 CHECK를 두지 않고 db/ 계층에서 검증한다
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX chat_messages_session ON chat_messages (session_id, id);
-- F6-3: 기간으로 자르고 provider·model로 묶는다. 사용자 메시지·앱 카드는 provider가 NULL이라 뺀다.
CREATE INDEX chat_messages_usage
  ON chat_messages (created_at, provider, model) WHERE provider IS NOT NULL;

-- 맞춤·기본 테스트 구분 (F1-6). 기존 실행은 모두 기본 테스트였다.
ALTER TABLE test_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'benchmark'
  CHECK (mode IN ('custom', 'benchmark'));
ALTER TABLE test_runs ADD COLUMN fallback_reason TEXT
  CHECK (fallback_reason IS NULL OR fallback_reason IN
    ('NO_KEY', 'OFFLINE', 'KEY_INVALID', 'RATE_LIMITED', 'TIMEOUT', 'BAD_RESPONSE'));
-- 세션을 지워도 테스트 기록은 남긴다(F1-7 지난 실행, F6-3 통계)
ALTER TABLE test_runs ADD COLUMN session_id INTEGER
  REFERENCES chat_sessions(id) ON DELETE SET NULL;

-- 맞춤 테스트는 is_correct가 NULL이어야 하는데(F1-7) ALTER로 NOT NULL을 풀 수 없어 다시 만든다.
-- test_results를 참조하는 테이블이 없으므로 외래 키를 끄지 않아도 된다.
CREATE TABLE test_results_new (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,                 -- 맞춤 테스트는 custom-{순번}
  ollama_tag TEXT NOT NULL,
  question TEXT,                         -- 문항 원문. 0003 이전 행은 NULL
  is_correct INTEGER CHECK (is_correct IS NULL OR is_correct IN (0, 1)),  -- 맞춤 테스트는 NULL
  answer TEXT,
  score REAL CHECK (score IS NULL OR score BETWEEN 0 AND 10),
  judge_reason TEXT,                     -- 맞춤 테스트 Gemini 채점 이유
  latency_ms INTEGER,                    -- 실패(타임아웃) 문항은 NULL
  tokens_per_sec REAL,
  response_text TEXT,
  error TEXT CHECK (error IS NULL OR error = 'OLLAMA_TIMEOUT'),
  created_at TEXT NOT NULL,
  UNIQUE (run_id, ollama_tag, item_id)
);
-- 기존 행은 기본 테스트: 정답 10점·오답 0점, 타임아웃은 NULL
INSERT INTO test_results_new
  (id, run_id, item_id, ollama_tag, question, is_correct, answer, score, judge_reason,
   latency_ms, tokens_per_sec, response_text, error, created_at)
SELECT
  id, run_id, item_id, ollama_tag, NULL, is_correct, answer,
  CASE WHEN error IS NULL THEN is_correct * 10.0 END, NULL,
  latency_ms, tokens_per_sec, response_text, error, created_at
FROM test_results;
DROP TABLE test_results;
ALTER TABLE test_results_new RENAME TO test_results;
CREATE INDEX test_results_created_at ON test_results (created_at);  -- F6-3

-- 비교 단계에서 새로 받은 모델 표시 (F4-4·F4-5). 세션을 지워도 설치 기록은 남긴다.
ALTER TABLE installed_models ADD COLUMN added_by_session_id INTEGER
  REFERENCES chat_sessions(id) ON DELETE SET NULL;
`;
