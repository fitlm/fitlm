# 데이터 저장 설계

> 상태: **확정** (#9 머지, 2026-12-03). 기능명세서 11장과 `docs/agent-coding-rules.md` 7장이 이 문서를 따른다.
> 기준 문서: `docs/feature-spec.md`

## 1. 요약

| 구분          | 저장 방식                             | 위치                               | 쓰기                        |
| ------------- | ------------------------------------- | ---------------------------------- | --------------------------- |
| 기준 데이터   | **JSON 파일** (기존 안: `seed.db`)    | `src/main/seed/*.json` → Main 번들 | 팀이 PR로 수정, 앱은 읽기만 |
| 사용자 데이터 | **SQLite** (`node:sqlite`, `user.db`) | `app.getPath('userData')/user.db`  | 앱이 실행 중 기록           |

## 2. 왜 이렇게 나누나

**기준 데이터를 JSON으로 바꾸는 이유**

- 양이 작다(모델·GPU 수백 개, 문항 수십~수백 개). 앱 시작 시 메모리에 올려 필터링하면 충분하고 SQL이 필요 없다.
- 읽기 전용이라 트랜잭션·동시성 문제가 없다.
- `seed.db`는 바이너리라 PR에서 무엇이 바뀌었는지 리뷰할 수 없고 충돌도 손으로 풀 수 없다. JSON은 한 줄 단위로 리뷰·충돌 해결이 된다.
- "시드 스크립트로 `seed.db` 재생성" 단계가 사라진다. Vite가 JSON을 Main 번들에 넣으므로 `process.resourcesPath`·asar 경로 처리도 필요 없다.

**사용자 데이터는 SQLite를 유지하는 이유**

- 테스트 결과는 실행 중 문항마다 추가되고, 리더보드 스냅샷은 계속 쌓인다. JSON 파일로는 매번 전체를 다시 쓰거나 원자적 쓰기·파일 분할·인덱스를 직접 구현해야 한다.
- 최신순 목록, 실행별 결과 조회, 직전 스냅샷 해시 비교 같은 조회가 SQL 한 줄이다.
- `node:sqlite`는 Node 내장이라 네이티브 모듈 빌드가 없다. Electron 45(Node 24.22)에서 플래그 없이 동작함을 확인했다(SQLite 3.54).

## 3. ID 규칙 (명세 13장 미결 사항 해결 제안)

| 엔티티                                                                                                             | 타입                         | 예                    | 이유                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------- | --------------------- | --------------------------------------------------------------------------------------- |
| `modelId`, `gpuId`, 테스트 문항 `itemId`                                                                           | **string** (kebab-case slug) | `qwen2.5-7b-instruct` | 앱 버전이 바뀌어도 같은 대상을 가리켜야 사용자 기록이 깨지지 않는다. JSON에서 읽기 쉽다 |
| `recommendationId`, `runId`, `snapshotId`, `installedId`, `decisionId`, `sessionId`, 채팅 메시지 `id`, `testSetId` | **integer** (자동 증가)      | `42`                  | 한 PC 안에서만 쓰는 기록 번호. 명세의 `runId: integer`와 일치                           |

- 맞춤 테스트(F1-6 `custom`) 문항은 기준 데이터가 아니라 실행마다 Gemini가 만들므로 `itemId`를 `custom-{순번}`(1부터)으로 둔다. 실행 안에서만 유일하다. 문항 세트(F1-12)로 돌릴 때도 같은 형식이며 순번은 `test_set_items.seq`다.
- 모델 실행 설정(F4-6)은 정수 id 없이 `ollamaTag`를 키로 쓴다(명세 11장). 모델마다 한 행이고 `installed_models` 행과 연결하지 않는다.

- 추천 후보(`recommendation_candidates.model_id`, F1-3)는 기준 데이터 slug이거나, 후보 넓히기로 Hugging Face에서 받은 모델이면 `hf:{GGUF 저장소 id}`(예: `hf:bartowski/Qwen3-8B-GGUF`)다. 접두사로 slug와 겹치지 않게 한다. 컬럼 형식은 그대로라 마이그레이션은 없다.
- 기준 데이터 ID는 한 번 배포하면 바꾸지 않는다. 모델을 빼더라도 같은 ID를 다른 모델에 재사용하지 않는다.
- 사용자 기록은 기준 데이터 ID를 FK 없이 문자열로 저장한다(기준 데이터는 DB 밖에 있음). 나중에 기준 데이터에서 빠진 모델도 기록이 남도록 모델 이름을 함께 저장한다.

## 4. 공통 규칙 (SQLite)

- 컬럼은 snake_case, IPC·서비스 타입은 camelCase. 변환은 `src/main/db/`에서 끝낸다.
- 시각은 `TEXT`, ISO 8601 UTC 밀리초 형식(`2026-12-02T09:30:00.000Z`, `Date#toISOString()`). 문자열 정렬이 시간 순서와 같아 F2-3 최신순 판단에 그대로 쓴다.
- 불리언은 `INTEGER` 0/1 + `CHECK`.
- 바이트 값은 `INTEGER`(명세의 정수 바이트 통일). 점수·사용률·속도는 `REAL`.
- 배열·객체 스냅샷은 `TEXT` JSON + `CHECK (json_valid(...))`. 조회 조건에 쓰지 않는 값만 JSON으로 둔다.
- 연결 직후 `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`.
- 자식 테이블은 `ON DELETE CASCADE`.
- SQL은 항상 파라미터 바인딩(`?`).

## 5. 기준 데이터 (JSON)

`src/main/seed/`에 세 파일을 둔다. `variants`는 모델 안에 넣어 `model_variants` 테이블을 없앤다.

### 5.1 `models.json`

```jsonc
[
  {
    "id": "qwen2.5-7b-instruct",
    "name": "Qwen2.5 7B Instruct",
    "hfRepoId": "Qwen/Qwen2.5-7B-Instruct",
    "paramsB": 7.6,
    "languages": ["ko", "en", "zh"],
    "purposes": ["general", "coding"],
    "maxContext": 32768,
    "license": "Apache-2.0",
    // F3-4 KV 캐시 계산용
    "numLayers": 28,
    "numKvHeads": 4,
    "headDim": 128,
    // 선택: LMArena 리더보드 표시 이름. LMArena는 hfRepoId를 주지 않아 이 이름으로 매칭한다(F2-1)
    "arenaNames": ["Qwen2.5-7B-Instruct"],
    "variants": [
      {
        "quantization": "Q4_K_M",
        "fileSizeBytes": 4683073536,
        "ollamaTag": "qwen2.5:7b-instruct-q4_K_M",
      },
    ],
  },
]
```

### 5.2 `gpus.json`

```jsonc
[
  {
    "id": "nvidia-rtx-4090",
    "name": "NVIDIA GeForce RTX 4090",
    "vendor": "nvidia",
    "vramBytes": 25769803776,
    "bandwidthBytesPerSec": 1008000000000,
    "memoryType": "dedicated",
    // 선택: systeminformation이 돌려주는 이름이 다를 때 매칭용 (F3-1 담당 확인 필요)
    "aliases": ["GeForce RTX 4090"],
  },
]
```

`unified`(Apple Silicon 등)는 `vramBytes: null`.

### 5.3 `test-items.json`

```jsonc
[
  {
    "id": "mmlu-cs-0001",
    "purpose": "coding",
    "benchmark": "mmlu",
    "question": "Which data structure ...?",
    "choices": ["Stack", "Queue", "Heap", "Trie"],
    "answer": "B",
  },
  {
    "id": "gsm8k-0001",
    "purpose": "math",
    "benchmark": "gsm8k",
    "question": "Natalia sold clips ...",
    "choices": null,
    "answer": "72",
  },
]
```

- 객관식 `answer`는 선택지 문자(`A`~`Z`)로 통일한다(#7 채점은 선택지 텍스트도 받지만 데이터는 문자로 맞춘다).
- 주관식은 `choices: null`, `answer`는 정답 문자열·숫자.

### 5.4 검증

- 로딩 시 런타임 검증 대신 **Vitest로 시드 파일을 검사**한다. 시드는 빌드에 포함되므로 테스트가 통과하면 앱에서도 유효하다.
  - 필수 필드·타입, ID 형식(kebab-case)과 중복, 모델별 `variants` 비어 있지 않음, 바이트 값 양의 정수
  - 객관식 `answer`가 선택지 범위 안, `purposes`와 `test-items.purpose` 값이 허용 목록 안
- 허용 `purpose`·`language` 값 목록은 `src/shared/`에 상수로 둔다(렌더러 선택지와 공유).

### 5.5 `models.json` 생성 (`npm run seed:models`)

`models.json`은 손으로 고치지 않고 `scripts/seed-models.ts`로 만든다.

1. `scripts/seed-models.source.json`에 사람이 고르는 값만 적는다. 작성 예는 `scripts/seed-models.example.json`.
   - 필수: `id`, `name`, `hfRepoId`, `purposes`, `languages`, `gguf.repo`, `gguf.variants[]`(`quantization`, `ollamaTag`)
   - 선택: `arenaNames`(LMArena 매칭용), `variants[].file`(같은 양자화 파일이 여러 개일 때), `license`·`paramsB`·`architecture`(HF 값이 없거나 틀릴 때 덮어쓰기)
2. `npm run seed:models`를 실행한다. Hugging Face에서 다음 값을 읽는다.
   - 모델 정보 API: 라이선스(`cardData.license`, `other`면 `license_name`), 파라미터 수(`safetensors.total`)
   - `config.json`: 레이어 수, KV 헤드 수(없으면 어텐션 헤드 수), 헤드 차원(없으면 `hidden_size ÷ 헤드 수`), 최대 문맥 길이. 멀티모달 모델은 `text_config` 안의 값
   - GGUF 저장소 파일 목록: 양자화 파일이 있는지 확인하고, Ollama 태그가 없는 양자화는 이 파일 크기를 쓴다. 분할 파일(`-00001-of-0000N`)은 합친다
   - Ollama 레지스트리(`registry.ollama.ai`) 매니페스트: 양자화별 `ollamaTag`의 모델 레이어 크기를 `fileSizeBytes`로 쓴다. 앱은 Ollama로 설치하는데 같은 양자화라도 Ollama 패키지가 HF GGUF보다 최대 30% 가까이 커서(비전 인코더 포함 등), 메모리 판정(F3-4)이 실제 설치 크기를 쓰게 하기 위해서다
3. `npm test`로 결과를 검사하고, 바뀐 `models.json`과 소스를 함께 커밋한다.

- 승인이 필요한 저장소(Gemma, Llama 등)는 토큰 없이 `config.json`이 401이다. `HF_TOKEN` 환경 변수를 쓰거나 소스에 `architecture`를 적는다. 토큰은 커밋하지 않는다.
- 하나라도 실패하면 `models.json`을 덮어쓰지 않는다.
- `ollamaTag`는 직접 골라 적는다. 레지스트리에 없는 태그면 실패하므로 오타는 생성 때 걸린다. `hf.co/…` 태그는 레지스트리에서 읽지 않고 HF 크기를 쓴다.

## 6. 사용자 데이터 (SQLite `user.db`) 테이블

명세 11장의 테이블 15개를 쓴다. `0001-init`이 6.1~6.6의 9개, `0002-gemini`가 `recommendation_decisions`(6.7), `0003-chat`이 `chat_sessions`·`chat_messages`(6.8)를 만든다. 6.9의 `test_sets`·`test_set_items`·`model_settings`는 각 기능의 마이그레이션이 만든다(7장).

### 6.1 `hardware_profile` (F3-1, F3-3)

자동 감지 결과와 수동 보정을 한 행에 함께 둔다. 보정 컬럼만 지우면 "자동 감지로 되돌리기"가 된다.

```sql
CREATE TABLE hardware_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),          -- 항상 한 행
  gpus_json TEXT NOT NULL CHECK (json_valid(gpus_json)),  -- GpuInfo[]
  memory_type TEXT NOT NULL CHECK (memory_type IN ('dedicated', 'unified', 'cpu_only')),
  available_bytes INTEGER NOT NULL,
  bandwidth_bytes_per_sec INTEGER,
  ram_bytes INTEGER NOT NULL,
  cpu_cores INTEGER NOT NULL,
  cpu_model TEXT NOT NULL,
  os TEXT NOT NULL CHECK (os IN ('win32', 'darwin', 'linux')),
  confidence TEXT NOT NULL CHECK (confidence IN ('detected', 'partial')),
  detected_at TEXT NOT NULL,
  -- F3-3 수동 보정. 값이 있으면 confidence는 'manual'로 응답한다.
  override_gpu_id TEXT,
  override_available_bytes INTEGER,
  override_updated_at TEXT
);
```

### 6.2 `settings`

```sql
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL
);
```

예: `explainModel`(F1-4 설명용 Ollama 태그), `leaderboardAutoFetch`(F2-1), `hardwareConsent`(F3-1 하드웨어 정보 수집 동의, boolean).

### 6.3 `recommendations`, `recommendation_candidates` (F1-3, F1-4)

```sql
CREATE TABLE recommendations (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL,
  language TEXT,
  context_length INTEGER NOT NULL,
  limit_count INTEGER NOT NULL,
  -- 추천 당시 하드웨어. F1-4 설명 프롬프트와 나중의 재현에 쓴다.
  hardware_json TEXT NOT NULL CHECK (json_valid(hardware_json)),
  created_at TEXT NOT NULL
);

CREATE TABLE recommendation_candidates (
  id INTEGER PRIMARY KEY,
  recommendation_id INTEGER NOT NULL REFERENCES recommendations(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,                 -- 0부터, score 순서
  model_id TEXT NOT NULL,
  model_name TEXT NOT NULL,              -- 기준 데이터에서 빠져도 기록 유지
  quantization TEXT NOT NULL,
  ollama_tag TEXT,
  required_bytes INTEGER NOT NULL,
  usage_pct REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'tight')),
  score REAL,                            -- 점수 규칙 미정
  UNIQUE (recommendation_id, rank)
);
```

### 6.4 `test_runs`, `test_results` (F1-6, F1-7)

#8 `TestRunStore`(`createRun`, `saveItemResult`, `finishRun`)와 1:1로 맞춘다. 아래는 `0001-init` 기준이며, 맞춤 테스트용 컬럼은 `0003-chat`에서 바뀐다(6.8).

```sql
CREATE TABLE test_runs (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL,
  model_tags_json TEXT NOT NULL CHECK (json_valid(model_tags_json)),  -- 실행 순서 유지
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
  latency_ms INTEGER,                    -- 실패(타임아웃) 문항은 NULL
  tokens_per_sec REAL,
  response_text TEXT,
  error TEXT CHECK (error IS NULL OR error = 'OLLAMA_TIMEOUT'),
  created_at TEXT NOT NULL,
  UNIQUE (run_id, ollama_tag, item_id)
);
```

- 앱이 실행 중 종료되면 `status = 'running'`인 실행이 남는다. 앱 시작 시 이를 `failed`로 바꾸고 `finished_at`을 채운다.
- F1-7 모델별 요약은 저장하지 않고 조회 시 `test_results`로 계산한다(#7 `summarizeModels`).

### 6.5 `leaderboard_snapshots`, `leaderboard_entries` (F2-1~F2-3)

#6 `LeaderboardRepository`(`listSnapshots`, `getEntries`)와 맞춘다.

```sql
CREATE TABLE leaderboard_snapshots (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,                  -- LeaderboardSource.id
  fetched_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,            -- 정규화한 항목의 SHA-256 (F2-1 중복 방지)
  model_count INTEGER NOT NULL
);
CREATE INDEX leaderboard_snapshots_source_fetched ON leaderboard_snapshots (source, fetched_at DESC);

CREATE TABLE leaderboard_entries (
  id INTEGER PRIMARY KEY,
  snapshot_id INTEGER NOT NULL REFERENCES leaderboard_snapshots(id) ON DELETE CASCADE,
  model_id TEXT,                         -- 기준 데이터 미매칭 시 NULL
  model_name TEXT NOT NULL,
  hf_repo_id TEXT,
  score REAL NOT NULL
);
CREATE INDEX leaderboard_entries_snapshot ON leaderboard_entries (snapshot_id);
```

- 용량 추정: 항목 1,000개 × 약 100바이트 = 스냅샷당 약 100KB. 하루 한 번 새로 생겨도 1년 약 36MB이고, 내용이 같으면 해시로 생성을 건너뛰므로 실제로는 더 작다. 보존 기간 정리는 당장 두지 않는다.

### 6.6 `installed_models` (F4-1~F4-5)

`0001-init` 기준이며, `added_by_session_id`는 `0003-chat`에서(6.8), `installed_models_active_file` 인덱스는 `0004-hf-active-file`에서, 새 버전 확인(F4-3) 컬럼은 `0005-hf-update-check`에서(아래) 추가한다.

```sql
CREATE TABLE installed_models (
  id INTEGER PRIMARY KEY,
  model_id TEXT,                         -- 기준 데이터 미매칭 시 NULL
  model_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ollama', 'hf')),
  ollama_tag TEXT,
  file_path TEXT,
  quantization TEXT,
  revision_sha TEXT,
  digest TEXT,                           -- Ollama 로컬 다이제스트 (F4-3 비교용)
  size_bytes INTEGER NOT NULL,
  installed_at TEXT NOT NULL,
  removed_at TEXT,
  CHECK (
    (source = 'ollama' AND ollama_tag IS NOT NULL AND file_path IS NULL) OR
    (source = 'hf' AND file_path IS NOT NULL AND ollama_tag IS NULL)
  )
);
-- F4-1 upsert 키: 현재 설치된 Ollama 태그는 하나뿐
CREATE UNIQUE INDEX installed_models_active_tag
  ON installed_models (ollama_tag) WHERE removed_at IS NULL AND source = 'ollama';
-- F4-2 수동 등록 upsert 키: 파일 하나에 활성 hf 행 하나 (0004-hf-active-file)
CREATE UNIQUE INDEX installed_models_active_file
  ON installed_models (file_path) WHERE removed_at IS NULL AND source = 'hf';
```

- hf 행의 `file_path`는 링크와 `..`을 푼 실제 경로다. 대소문자는 접지 않는다. 같은 파일을 다시 등록하면 그 행의 `model_id`·`model_name`·`quantization`·`revision_sha`·`hf_repo_id`·`size_bytes`를 덮고 `id`·`installed_at`과 해시 캐시는 둔다(명세 F4-2).
- upsert의 `ON CONFLICT … WHERE`는 인덱스의 `WHERE`와 같은 식이어야 한다. 공백은 달라도 되지만 항 순서만 바꿔도 SQLite가 인덱스를 찾지 못한다.
- `0004-hf-active-file`은 인덱스를 만들기 전에 같은 `file_path`의 활성 hf 행 중 id가 가장 큰 것만 남기고 나머지에 `removed_at`을 찍는다. 이전 앱이 재등록 때마다 새 행을 만들었기 때문이다. 기존 경로 문자열은 SQL로 실제 경로를 풀 수 없어 그대로 둔다.

`0005-hf-update-check`(명세 F4-2 `hfRepoId`, F4-3):

```sql
ALTER TABLE installed_models ADD COLUMN hf_repo_id TEXT;                 -- 수동 등록 때 넣은 저장소 owner/repo. 없거나 ollama 행이면 NULL
ALTER TABLE installed_models ADD COLUMN file_sha256 TEXT;                -- 로컬 파일 sha256(소문자 hex) 캐시
ALTER TABLE installed_models ADD COLUMN file_sha256_size_bytes INTEGER;  -- 해시를 계산한 때의 파일 크기
ALTER TABLE installed_models ADD COLUMN file_sha256_mtime_ms REAL;       -- 해시를 계산한 때의 수정 시각(stat mtimeMs, 소수부 포함)
```

- 해시 캐시 세 컬럼은 한 묶음이다. 지금 파일의 크기와 수정 시각이 둘 다 같을 때만 `file_sha256`을 다시 쓰고, 하나라도 NULL이면 캐시가 없는 것으로 본다. 해시를 계산하는 동안 파일이 바뀌면 저장하지 않는다.
- 기존 행은 모두 NULL로 남는다(기존 행을 바꾸지 않는다).

### 6.7 Gemini 추천·최종 결정 (마이그레이션 `0002-gemini`, F1-3·F1-8)

추천을 Gemini로 바꾸면서(기능명세 5장 "Gemini 연동") 추가한다. `0001-init`은 이미 개발 PC에 적용됐으므로 고치지 않고 새 마이그레이션으로 더한다.

```sql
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
```

- Gemini 키는 새 테이블 없이 `settings`의 `geminiApiKey` 키에 `safeStorage` 암호문(base64 문자열)으로 둔다. 원문은 DB에도 남기지 않는다.

### 6.8 챗봇·테스트 방식 (마이그레이션 `0003-chat`, F5·F1-6·F4-4·F4-5)

챗봇(기능명세 8장), 맞춤·기본 테스트(F1-6), 비교 후 삭제(F4-5)를 위해 추가한다. `0001`·`0002`는 고치지 않는다.

**`chat_sessions`** (F5-1~F5-4): 한 문제 = 한 세션.

```sql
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
```

- `intake_json`은 F5-2 구조화 출력의 `intake`(`ready`, `title`, `purpose`, `language`, `contextLength`, `problemSummary`)를 그대로 둔다. 조회 조건에 쓰지 않으므로 JSON이다(4장). `ready`가 true일 때만 갱신한다.
- `problem_summary`는 `intake.problemSummary`와 같은 값이지만, F1-6 맞춤 출제와 F5-4 시스템 지시문이 읽으므로 컬럼으로 뺀다.
- `recommendation_id`·`run_id`·`decision_id`는 가장 최근 값이다. 다시 추천하면 덮어쓰고, 이전 추천은 카드 메시지(`chat_messages.content`)가 가리킨다.
- `updated_at`은 메시지 추가·단계 변경 때 갱신한다(`chat:listSessions` 최근 수정 순).

**`chat_messages`** (F5-2·F5-5, F6-3 통계 원본)

```sql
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
  error TEXT,                            -- 허용 값은 아래 목록, CHECK 없음
  created_at TEXT NOT NULL
);
CREATE INDEX chat_messages_session ON chat_messages (session_id, id);
-- F6-3: 기간으로 자르고 provider·model로 묶는다. 사용자 메시지·앱 카드는 provider가 NULL이라 뺀다.
CREATE INDEX chat_messages_usage
  ON chat_messages (created_at, provider, model) WHERE provider IS NOT NULL;
```

- 대화 순서는 `id` 순이다(`chat:getSession`의 시간순). 같은 밀리초에 생긴 메시지도 순서가 섞이지 않는다.
- `provider`·`model`은 Gemini나 Ollama가 답한 메시지에만 채운다. 사용자 메시지와 앱이 만든 카드·구분선은 NULL이므로 F6-3 요청 수에 들어가지 않는다.
- **카드 메시지의 `content`**: 가리키는 id만 JSON으로 둔다. 데이터는 원래 테이블에 이미 있으므로 복사하지 않는다. `chat:getSession`이 추천·결정 카드에 내용(`recommendation`·`decision`)을 채워 내려주고, 비교 카드는 화면이 `test:getResult`로 불러온다.

| `kind`           | `content`                  |
| ---------------- | -------------------------- |
| `text`           | 메시지 본문                |
| `recommendation` | `{"recommendationId": 12}` |
| `compare`        | `{"runId": 5}`             |
| `decision`       | `{"decisionId": 3}`        |
| `handoff`        | 구분선 문구(본문 그대로)   |

- 생성 중인 어시스턴트 메시지는 `content`를 빈 문자열, `finish_reason`을 NULL로 먼저 만들고 끝나면 채운다. 취소하면 받은 데까지 저장하고 `finish_reason = 'cancelled'`.
- `error` 허용 값: Gemini 상담(F5-2)은 5장 `fallbackReason` 값(`NO_KEY`·`OFFLINE`·`KEY_INVALID`·`RATE_LIMITED`·`TIMEOUT`·`BAD_RESPONSE`), 해결 대화(F5-4)는 `OLLAMA_TIMEOUT`·`OLLAMA_UNAVAILABLE`. CHECK로 고정하지 않는다. SQLite는 CHECK를 바꾸려면 테이블을 다시 만들어야 해서, 값이 늘 때마다 마이그레이션이 생기기 때문이다. 대신 `db/` 계층에서 zod로 검증한다.
- 세션을 지우면(F5-1) 메시지도 같이 지워지므로 F6-3 통계에서도 빠진다.

**`test_runs` 컬럼 추가** (F1-6)

```sql
-- 기존 실행은 모두 기본 테스트였다.
ALTER TABLE test_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'benchmark'
  CHECK (mode IN ('custom', 'benchmark'));
ALTER TABLE test_runs ADD COLUMN fallback_reason TEXT
  CHECK (fallback_reason IS NULL OR fallback_reason IN
    ('NO_KEY', 'OFFLINE', 'KEY_INVALID', 'RATE_LIMITED', 'TIMEOUT', 'BAD_RESPONSE'));
-- 세션을 지워도 테스트 기록은 남긴다(F1-7 지난 실행, F6-3 통계)
ALTER TABLE test_runs ADD COLUMN session_id INTEGER
  REFERENCES chat_sessions(id) ON DELETE SET NULL;
```

- `mode`는 실제로 쓴 방식이다. `auto`는 저장하지 않는다. 맞춤 출제가 실패해 기본 테스트로 바뀌면 `mode = 'benchmark'`로 고치고 `fallback_reason`을 채운다.
- 맞춤 테스트는 실행을 만든 뒤 출제가 끝나야 문항이 정해지므로, `item_ids_json`은 `[]`로 만들고 출제 뒤 `["custom-1", …]`로 갱신한다.

**`test_results` 다시 만들기** (F1-6, F1-7)

맞춤 테스트는 `is_correct`가 NULL이어야 하는데(F1-7), `0001`에서 `NOT NULL`로 만들었고 SQLite는 `ALTER`로 이를 풀 수 없다. 그래서 새 테이블을 만들어 옮긴다. `test_results`를 참조하는 테이블이 없으므로 외래 키를 끄지 않아도 되고, 마이그레이션 트랜잭션 하나 안에서 끝난다.

```sql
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
```

- `score` 규칙(새 행도 같음): 기본 테스트는 정답 10·오답 0, 타임아웃은 NULL. 맞춤 테스트는 Gemini 점수(0~10), 채점을 받지 못하면 NULL. NULL은 `avgScore` 평균에서 빠진다.
- `question`은 두 방식 모두 새 행부터 저장한다. 0003 이전 행(기본 테스트)이 NULL이면 `db/` 계층이 `test-items.json`에서 `item_id`로 채운다.
- 맞춤 테스트의 채점 기준(`rubric`)은 0003에서는 저장하지 않았지만, 문항 세트 저장(F1-12)과 다시 채점에 필요해 2차 추가분에서 `test_results.rubric`으로 저장한다(6.9).

**`installed_models` 컬럼 추가** (F4-4·F4-5)

```sql
-- 비교 단계에서 새로 받은 모델 표시. 세션을 지워도 설치 기록은 남긴다.
ALTER TABLE installed_models ADD COLUMN added_by_session_id INTEGER
  REFERENCES chat_sessions(id) ON DELETE SET NULL;
```

- F4-4가 `sessionId`와 함께 새로 받은 모델만 채운다. 이미 있던 태그는 NULL로 둔다(F4-5 삭제 대상에서 빠짐).
- F4-1 동기화의 upsert는 이 컬럼을 덮어쓰지 않는다.
- F4-5 안전장치: `sessionId`를 받으면 `added_by_session_id = sessionId`이고 그 세션의 `chosen_ollama_tag`가 아닌 행만 지운다.

### 6.9 2차 추가분 (기능별 마이그레이션, F1-6·F1-7·F1-12·F4-6·F5-6)

항목별 채점(F1-6·F1-7), 테스트 문항 세트(F1-12), 모델 실행 설정(F4-6)을 위해 추가한다. 병합된 마이그레이션은 고치지 않는다.

한 마이그레이션으로 묶지 않는다. 아래 세 묶음마다 그 기능의 PR이 스키마·코드·테스트를 함께 넣고, 병합 순서대로 다음 번호를 쓴다(7장). 구현 전에 굳힌 CHECK나 컬럼이 틀리면 테이블을 다시 만들어야 하기 때문이다.

- `test_results` 컬럼 3개(F1-6·F1-7·F5-6)
- `test_sets`·`test_set_items`·`test_runs.test_set_id`(F1-12)
- `model_settings`(F4-6)

**`test_results` 컬럼 추가** (F1-6·F1-7·F1-12·F5-6)

```sql
-- 항목별 채점 (F1-6·F1-7). { accuracy, completeness, instruction, fluency }, 각 0~10
ALTER TABLE test_results ADD COLUMN criteria_json TEXT
  CHECK (criteria_json IS NULL OR json_valid(criteria_json));
-- 맞춤 테스트 채점 기준. 세트 저장(F1-12)과 다시 채점에 쓴다
ALTER TABLE test_results ADD COLUMN rubric TEXT;
-- 응답 잘림 (F5-6). 이 마이그레이션 이전 행은 NULL(알 수 없음)
ALTER TABLE test_results ADD COLUMN finish_reason TEXT
  CHECK (finish_reason IS NULL OR finish_reason IN ('stop', 'length', 'error'));
```

- `criteria_json`은 맞춤 테스트에서 채점을 받은 행만 채운다. 기본 테스트이거나 채점을 받지 못하면 NULL이다(F1-7). 항목 키와 0~10 범위는 조회 조건에 쓰지 않으므로 JSON으로 두고(4장) `db/` 계층에서 zod로 검증한다. `score`는 네 항목 평균(소수 첫째 자리)이다.
- `rubric`은 맞춤 테스트 행만 채운다. 모델이 2개면 같은 문항의 rubric이 행마다 들어가지만 문항이 10개 안팎이라 따로 테이블을 두지 않는다(`question`과 같은 방식).
- `finish_reason`은 Ollama `done_reason`이다. 타임아웃 문항은 `error`. 테스트 결과 화면의 "잘린 응답 n개"(F5-6)와 F6-3의 잘린 응답 수(`truncated`)를 셀 때 `'length'`를 센다. 채팅은 0003의 `chat_messages.finish_reason`을 쓴다.
- 구현: `0006-test-finish-reason`(2026-12-13). 0006 이전 행은 끝난 이유를 몰라 NULL이고(잘림으로 세지 않는다), `error`가 남은 타임아웃 행만 `'error'`로 채운다.

**`test_sets`, `test_set_items`** (F1-12)

```sql
CREATE TABLE test_sets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL,
  problem_summary TEXT,                  -- 원본 세션이 없거나 요약이 없으면 NULL
  baseline_ollama_tag TEXT,              -- 원본 실행의 F1-8 최종 선택, 결정이 없으면 NULL
  source_run_id INTEGER NOT NULL REFERENCES test_runs(id),  -- 세트가 있는 동안 원본 실행은 지울 수 없다
  created_at TEXT NOT NULL,
  last_run_at TEXT                       -- 이 세트로 마지막으로 실행한 시각, 없으면 NULL
);

CREATE TABLE test_set_items (
  id INTEGER PRIMARY KEY,
  test_set_id INTEGER NOT NULL REFERENCES test_sets(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1), -- 1부터. 실행 때 item_id는 custom-{seq}
  question TEXT NOT NULL,
  rubric TEXT NOT NULL,
  UNIQUE (test_set_id, seq)
);

-- 세트를 지워도 그 세트로 돌린 실행 기록은 남긴다
ALTER TABLE test_runs ADD COLUMN test_set_id INTEGER
  REFERENCES test_sets(id) ON DELETE SET NULL;
```

- `testSets:save`는 원본 실행의 `test_results`에서 `item_id`별로 `question`·`rubric`을 한 번씩 골라 `seq` 순서로 복사한다. 원본 실행을 다시 읽지 않아도 세트만으로 돌릴 수 있게 하기 위해서다. `name` 1~50자는 IPC에서 검증한다.
- `problem_summary`는 저장할 때 원본 실행의 세션(`test_runs.session_id` → `chat_sessions.problem_summary`)에서 복사한다. 나중에 세션을 고치거나 지워도 세트는 바뀌지 않는다.
- `baseline_ollama_tag`는 저장할 때 원본 실행의 가장 최근 `recommendation_decisions.chosen_ollama_tag`를 복사한다.
- `source_run_id`는 `ON DELETE` 동작 없이 참조한다. 앱은 테스트 실행을 지우지 않으므로(12장) 실제로 막히는 일은 없고, 나중에 실행 삭제 기능이 생기면 세트가 있는 실행은 외래 키 오류로 막힌다.
- `testSets:list`의 `itemCount`는 `test_set_items` 개수로 계산한다. `last_run_at`은 `test:run`이 `testSetId`로 시작할 때 갱신한다.
- `test_runs.test_set_id`가 있는 실행은 `mode = 'custom'`이고 `item_ids_json`은 `["custom-1", …]`이다. 키가 없거나 오프라인이라 채점하지 못하면 `score`·`criteria_json`은 NULL로 두고, 나중에 다시 채점할 때 같은 행의 `rubric`을 쓴다.

**`model_settings`** (F4-6)

```sql
-- NULL은 기본값을 쓴다는 뜻
CREATE TABLE model_settings (
  ollama_tag TEXT PRIMARY KEY,
  num_ctx INTEGER CHECK (num_ctx IS NULL OR num_ctx >= 1024),
  updated_at TEXT NOT NULL
);
```

- 구현: `0007-model-settings`(2026-12-14). 문맥 길이만 만들었다. 생성 길이·온도·GPU 레이어 수·메모리 유지 시간 열은 명세 F4-6 "지금 범위"대로 미래 확장 때 `ALTER TABLE ADD COLUMN`으로 더한다.
- **제약은 기존 관례를 따른다**: 고정된 범위·목록(`score` 0~10, 상태 값 등)은 CHECK로 두고, 모델마다 달라지는 상한은 앱에서 검증한다. 그래서 `num_ctx`의 상한(모델 `maxContext`)은 CHECK에 넣지 않고 `modelSettings:set`이 기준 데이터를 보고 `VALIDATION_ERROR`로 막는다. 기준 데이터에 없는 모델이면 Ollama `POST /api/show` 값을 쓴다.
- `ollama_tag`는 처음 저장한 표기다. Ollama는 태그 대소문자와 `:latest` 생략을 같은 모델로 보므로, 저장소가 행을 읽은 뒤 정규화해 비교하고 같은 모델이면 그 행을 고친다(`installed_models`의 태그 비교와 같음).
- `modelSettings:set`은 부분 업데이트다. 값이 null인 키는 NULL로 바꾸고, 모든 키가 NULL이 되어도 행은 남긴다(`updated_at`은 저장할 때마다 바꾼다).
- 기본값 적용 순서(모델 설정 → 세션 값 → 8,192)는 `db/`가 아니라 서비스에서 정한다. 테이블에는 사용자가 정한 값만 둔다.

## 7. 마이그레이션

- 파일: `src/main/db/migrations/NNNN-설명.ts`가 `export const up = \`...SQL...\``을 내보내고, `migrations/index.ts`가 순서대로 배열로 모은다. `.sql` 파일 대신 TS 문자열로 두어 Vite 번들·타입 검사를 그대로 탄다.
- 버전: `PRAGMA user_version`. 앱 시작 시 현재 버전보다 큰 마이그레이션만 순서대로 실행한다.
- 마이그레이션 하나는 트랜잭션 하나(`BEGIN` … `PRAGMA user_version = N` … `COMMIT`). 실패하면 롤백하고 앱은 `INTERNAL_ERROR`로 안내한다.
- 이미 배포한 마이그레이션 파일은 고치지 않는다(코딩 규칙 7장). 바꿀 것이 생기면 새 마이그레이션을 더한다.
- 앱이 아는 버전보다 `user_version`이 크면(구버전 앱으로 되돌린 경우) 열지 않고 오류로 안내한다.

| 버전 | 파일                         | 내용                                                                                                   | 문서    |
| ---: | ---------------------------- | ------------------------------------------------------------------------------------------------------ | ------- |
|    1 | `0001-init.ts`               | 6.1~6.6 테이블 9개                                                                                     | 6.1~6.6 |
|    2 | `0002-gemini.ts`             | `recommendations`·`recommendation_candidates` 컬럼 추가, `recommendation_decisions`                    | 6.7     |
|    3 | `0003-chat.ts`               | `chat_sessions`, `chat_messages`, `test_runs`·`installed_models` 컬럼 추가, `test_results` 다시 만들기 | 6.8     |
|    4 | `0004-hf-active-file.ts`     | 같은 `file_path`의 활성 hf 행 정리, `installed_models_active_file`                                     | 6.6     |
|    5 | `0005-hf-update-check.ts`    | `installed_models`에 `hf_repo_id`와 파일 sha256 캐시 컬럼 추가                                         | 6.6     |
|    6 | `0006-test-finish-reason.ts` | `test_results.finish_reason` 추가, 타임아웃이 남은 예전 행은 `error`로 채움                            | 6.9     |
|    7 | `0007-model-settings.ts`     | `model_settings`(문맥 길이만)                                                                          | 6.9     |

- `0003-chat`은 `test_results`를 다시 만드므로 `migrate.test.ts`에서 0002까지 적용한 DB에 기존 행(정답·오답·타임아웃)을 넣고 0003 뒤 `score`·`is_correct`·`id`가 맞게 옮겨졌는지, `PRAGMA foreign_key_check`가 비어 있는지 확인한다.
- 5번부터는 6.9의 묶음과 이후 기능이 병합 순서대로 쓴다. 같은 번호를 쓴 두 PR은 `index.ts` 충돌로 드러나므로 둘째로 병합하는 PR이 번호를 바꾼다.
- 실행기는 번호만 기록한다. 다른 브랜치에서 같은 번호의 다른 마이그레이션을 이미 적용한 개발 DB는 그 번호를 건너뛰므로 지운다.
- `0004-hf-active-file`은 기존 행을 바꾸므로 0003까지 적용한 DB에 같은 경로의 활성 hf 행 여럿을 넣고, 가장 큰 id만 남는지와 이미 뺀 행·다른 경로·ollama 행이 그대로인지 확인한다.
- 6.9의 마이그레이션은 `ALTER TABLE ADD COLUMN`과 새 테이블만 있어 기존 행을 바꾸지 않는다. 예외로 `0006-test-finish-reason`은 타임아웃 행의 `finish_reason`을 `'error'`로 채우므로, 0005까지 적용한 DB에 정상·타임아웃 행을 넣고 0006 뒤 NULL·`error`인지 확인한다. 테스트에서는 기존 행의 새 컬럼이 NULL인지, 세트를 지우면 `test_set_items`는 지워지고 `test_runs.test_set_id`는 NULL이 되는지, `model_settings`의 CHECK가 범위 밖 값을 막는지 확인한다.

## 8. 코드 구조

```
src/main/seed/
  models.json, gpus.json, test-items.json
  seed.ts              # JSON import + 타입, 조회 함수 (Electron 무관)
  seed.test.ts         # 5.4 검증
src/main/db/
  connection.ts        # openUserDb(filePath): DatabaseSync, PRAGMA 설정, 마이그레이션 실행
  migrations/0001-init.ts, 0002-gemini.ts, 0003-chat.ts, 0004-hf-active-file.ts, index.ts
  migrate.test.ts      # ':memory:' DB로 마이그레이션·제약 검사
  test-run-store.ts    # TestRunStore 구현 (#8)
  leaderboard-repository.ts  # LeaderboardRepository 구현 (#6)
  ...도메인별 저장소
```

- `connection.ts`는 경로를 인자로 받고 `electron`을 import하지 않는다. `app.getPath('userData')`는 `main.ts`에서 넘긴다(코딩 규칙 1장).
- 저장소 테스트는 `':memory:'` DB로 실제 SQL을 실행해 검증한다.
- `node:sqlite`는 동기 API다. 한 번의 쿼리는 짧지만, 스냅샷 저장처럼 행이 많은 쓰기는 트랜잭션 하나로 묶어 Main 프로세스 점유 시간을 줄인다.

## 9. 기능별 사용 위치

| 기능                        | 읽기                                                                                                                                                        | 쓰기                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| F1-1·F1-2 모델              | `models.json`, `installed_models`                                                                                                                           | —                                                                                                   |
| F1-3·F1-4 추천              | `models.json`, `hardware_profile`, `leaderboard_entries`, `test_results`                                                                                    | `recommendations`, `recommendation_candidates`                                                      |
| F1-6·F1-7 테스트            | `test-items.json`, `test_runs`, `test_results`, `chat_sessions`(맞춤 출제용 `problem_summary`), `test_set_items`(세트로 실행할 때)                          | `test_runs`, `test_results`, `test_sets`(`last_run_at`)                                             |
| F1-10 비교 플레이그라운드   | `model_settings`                                                                                                                                            | 없음(결과를 저장하지 않음)                                                                          |
| F1-11 모델 카드             | `models.json`                                                                                                                                               | 테이블 없음. `userData/cache/model-cards/` 파일 캐시(7일)                                           |
| F1-12 문항 세트             | `test_sets`, `test_set_items`, `test_runs`, `test_results`, `recommendation_decisions`, `chat_sessions`, `leaderboard_*`(새 모델 제안)                      | `test_sets`, `test_set_items`                                                                       |
| F2-1~F2-3 리더보드          | `leaderboard_*`, `models.json`(매칭)                                                                                                                        | `leaderboard_snapshots`, `leaderboard_entries`                                                      |
| F3-1~F3-4 하드웨어          | `gpus.json`, `hardware_profile`                                                                                                                             | `hardware_profile`                                                                                  |
| F4-1~F4-4 설치 모델         | `installed_models`, `models.json`                                                                                                                           | `installed_models`(F4-2는 hf 행 upsert와 등록 해제 `removed_at`, F4-4는 `added_by_session_id` 포함) |
| F4-5 모델 삭제              | `installed_models`, `chat_sessions`(`chosen_ollama_tag`)                                                                                                    | `installed_models`(ollama 행 `removed_at`)                                                          |
| F4-6 모델 실행 설정         | `model_settings`, `models.json`(`maxContext` 상한, 없는 모델은 Ollama `/api/show`)                                                                          | `model_settings`                                                                                    |
| F5-1~F5-5 챗봇              | `chat_sessions`, `chat_messages`, `model_settings`(F5-4 실행 옵션), 카드가 가리키는 `recommendations`·`test_runs`·`test_results`·`recommendation_decisions` | `chat_sessions`, `chat_messages`(추천·테스트·결정·설치는 F1-3·F1-6·F1-8·F4-4를 거쳐 각 테이블에)    |
| F5-6 답 잘림 안내           | `chat_messages.finish_reason`(0003), `test_results.finish_reason`(6.9)                                                                                      | 새 테이블 없음. 위 두 컬럼에 `'length'`를 기록                                                      |
| F6-1·F6-2 자원·실행 중 모델 | 없음(Main 메모리, Ollama `/api/ps`)                                                                                                                         | 없음(12장)                                                                                          |
| F6-3 사용량 통계, 요약 카드 | `chat_messages`, `test_results`, `chat_sessions`, `test_runs`, `installed_models`                                                                           | —                                                                                                   |
| F6-4 Ollama 로그            | 없음(OS별 로그 파일·`journalctl`을 읽기만 함)                                                                                                               | 없음                                                                                                |
| 설정                        | `settings`                                                                                                                                                  | `settings`                                                                                          |

## 10. 다른 기능 담당자에게 확인할 것

- **F3**: `gpus.json`에 `aliases`(감지 이름 매칭용)가 필요한지, `hardware_profile` 한 행 + 보정 컬럼 방식이 F3-3 흐름에 맞는지
- **F4**: `digest` 컬럼으로 F4-3 비교가 충분한지, 활성 Ollama 태그 유일 인덱스가 upsert 방식에 맞는지
- **F1-3**: "품질이 가장 높은 양자화"를 고르려면 양자화 품질 순서가 필요하다. 데이터(`variants`에 순위)로 둘지 코드 상수로 둘지

## 11. 미결 사항 (이 문서 기준)

- [x] 기준 데이터 JSON 전환 팀 합의 (#9)
- [x] ID 규칙(3장) 합의 → 명세 11장 "엔티티 ID 타입 통일" 해결
- [ ] 허용 `purpose`·`language` 값 목록 확정
- [x] 추천 설명(F1-4) 결과 캐시 → Gemini 요약만 `recommendations.summary`에 저장한다(6.7, 0002). Ollama 설명은 저장하지 않는다
- [x] 세트 저장·다시 채점(F1-12)에 필요한 채점 기준 → `test_results.rubric`에 저장(6.9)
- [x] 테스트 응답 잘림(F5-6) 기록 → `test_results.finish_reason`에 저장(6.9)
- [x] F4-5로 모델을 지울 때 `model_settings` 행은 지우지 않는다(2026-12-03 결정). 같은 태그를 다시 받으면 예전 설정이 그대로 쓰인다. 명세 F4-5에 반영

## 12. 하지 않는 것

- ORM·쿼리 빌더 도입 (테이블이 적고 `node:sqlite`로 충분)
- 기준 데이터를 SQLite로 복사해 조인하기 (JSON은 메모리에서 조회)
- 사용자 기록 자동 삭제·보존 기간 (필요해지면 마이그레이션으로 추가)
- 대시보드 자원 샘플(F6-1) 저장. 최근 30분을 Main 메모리에만 두고 앱을 끄면 사라진다(기능명세 9장). 5초 간격이면 하루 17,280행이 쌓이는데 지난 기록 조회는 명세 범위 밖이라 테이블을 만들지 않는다. 실행 중인 모델(F6-2)도 샘플과 함께 메모리에만 둔다
- 모델 카드(F1-11)를 `user.db`에 저장하기. README가 최대 200KB이고 7일마다 다시 받는 캐시라 `userData/cache/model-cards/` 파일로 둔다. 지워져도 다시 받으면 되므로 마이그레이션 대상이 아니다
- Ollama 로그(F6-4)를 복사해 저장하기. 원본 로그 파일을 그때그때 읽기만 한다

## 13. 합의 후 고친 문서 (완료)

- `docs/feature-spec.md`
  - 2장 아키텍처 그림·폴더 구조: `seed.db` → `src/main/seed/*.json`
  - 9장 DB 표: `seed.db` 행을 JSON 파일로, `model_variants` 제거(모델 안 `variants`), 상세는 이 문서 링크
  - 11장: ID 타입 항목 해결 표시
- `docs/agent-coding-rules.md` 7장: `seed.db` 읽기 전용 규칙 → "기준 데이터는 `src/main/seed/` JSON, 앱에서 수정하지 않음", 마이그레이션 파일 위치·`user_version` 규칙 추가
- `AGENTS.md` 기술 스택: 변경 없음(`node:sqlite` 유지)
