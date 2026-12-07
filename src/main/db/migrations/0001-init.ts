// user.db 첫 스키마. 설계는 docs/db-schema.md 6장.
// 배포 후에는 이 파일을 고치지 않고 새 마이그레이션을 추가한다.
export const up = `
CREATE TABLE hardware_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  gpus_json TEXT NOT NULL CHECK (json_valid(gpus_json)),
  memory_type TEXT NOT NULL CHECK (memory_type IN ('dedicated', 'unified', 'cpu_only')),
  available_bytes INTEGER NOT NULL,
  bandwidth_bytes_per_sec INTEGER,
  ram_bytes INTEGER NOT NULL,
  cpu_cores INTEGER NOT NULL,
  cpu_model TEXT NOT NULL,
  os TEXT NOT NULL CHECK (os IN ('win32', 'darwin', 'linux')),
  confidence TEXT NOT NULL CHECK (confidence IN ('detected', 'partial')),
  detected_at TEXT NOT NULL,
  override_gpu_id TEXT,
  override_available_bytes INTEGER,
  override_updated_at TEXT
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL
);

CREATE TABLE recommendations (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL,
  language TEXT,
  context_length INTEGER NOT NULL,
  limit_count INTEGER NOT NULL,
  hardware_json TEXT NOT NULL CHECK (json_valid(hardware_json)),
  created_at TEXT NOT NULL
);

CREATE TABLE recommendation_candidates (
  id INTEGER PRIMARY KEY,
  recommendation_id INTEGER NOT NULL REFERENCES recommendations(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  quantization TEXT NOT NULL,
  ollama_tag TEXT,
  required_bytes INTEGER NOT NULL,
  usage_pct REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'tight')),
  score REAL,
  UNIQUE (recommendation_id, rank)
);

CREATE TABLE test_runs (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL,
  model_tags_json TEXT NOT NULL CHECK (json_valid(model_tags_json)),
  item_ids_json TEXT NOT NULL CHECK (json_valid(item_ids_json)),
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'cancelled', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX test_runs_started_at ON test_runs (started_at DESC);

CREATE TABLE test_results (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  ollama_tag TEXT NOT NULL,
  is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
  answer TEXT,
  latency_ms INTEGER,
  tokens_per_sec REAL,
  response_text TEXT,
  error TEXT CHECK (error IS NULL OR error = 'OLLAMA_TIMEOUT'),
  created_at TEXT NOT NULL,
  UNIQUE (run_id, ollama_tag, item_id)
);

CREATE TABLE leaderboard_snapshots (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  model_count INTEGER NOT NULL
);
CREATE INDEX leaderboard_snapshots_source_fetched
  ON leaderboard_snapshots (source, fetched_at DESC);

CREATE TABLE leaderboard_entries (
  id INTEGER PRIMARY KEY,
  snapshot_id INTEGER NOT NULL REFERENCES leaderboard_snapshots(id) ON DELETE CASCADE,
  model_id TEXT,
  model_name TEXT NOT NULL,
  hf_repo_id TEXT,
  score REAL NOT NULL
);
CREATE INDEX leaderboard_entries_snapshot ON leaderboard_entries (snapshot_id);

CREATE TABLE installed_models (
  id INTEGER PRIMARY KEY,
  model_id TEXT,
  model_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ollama', 'hf')),
  ollama_tag TEXT,
  file_path TEXT,
  quantization TEXT,
  revision_sha TEXT,
  digest TEXT,
  size_bytes INTEGER NOT NULL,
  installed_at TEXT NOT NULL,
  removed_at TEXT,
  CHECK (
    (source = 'ollama' AND ollama_tag IS NOT NULL AND file_path IS NULL) OR
    (source = 'hf' AND file_path IS NOT NULL AND ollama_tag IS NULL)
  )
);
CREATE UNIQUE INDEX installed_models_active_tag
  ON installed_models (ollama_tag) WHERE removed_at IS NULL AND source = 'ollama';
`;
