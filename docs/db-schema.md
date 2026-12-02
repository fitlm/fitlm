# 데이터 저장 설계

> 상태: **확정** (#9 머지, 2026-12-03). 기능명세서 9장과 `docs/agent-coding-rules.md` 7장이 이 문서를 따른다.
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

## 3. ID 규칙 (명세 11장 미결 사항 해결 제안)

| 엔티티                                                   | 타입                         | 예                    | 이유                                                                                    |
| -------------------------------------------------------- | ---------------------------- | --------------------- | --------------------------------------------------------------------------------------- |
| `modelId`, `gpuId`, 테스트 문항 `itemId`                 | **string** (kebab-case slug) | `qwen2.5-7b-instruct` | 앱 버전이 바뀌어도 같은 대상을 가리켜야 사용자 기록이 깨지지 않는다. JSON에서 읽기 쉽다 |
| `recommendationId`, `runId`, `snapshotId`, `installedId` | **integer** (자동 증가)      | `42`                  | 한 PC 안에서만 쓰는 기록 번호. 명세의 `runId: integer`와 일치                           |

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
    "vramBytes": 25757220864,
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
   - GGUF 저장소 파일 목록: 양자화별 파일 크기. 분할 파일(`-00001-of-0000N`)은 합친다
3. `npm test`로 결과를 검사하고, 바뀐 `models.json`과 소스를 함께 커밋한다.

- 승인이 필요한 저장소(Gemma, Llama 등)는 토큰 없이 `config.json`이 401이다. `HF_TOKEN` 환경 변수를 쓰거나 소스에 `architecture`를 적는다. 토큰은 커밋하지 않는다.
- 하나라도 실패하면 `models.json`을 덮어쓰지 않는다.
- `ollamaTag`는 자동으로 확인하지 않으므로 Ollama 라이브러리에서 직접 확인해 적는다.

## 6. 사용자 데이터 (SQLite `user.db`) 테이블

명세 9장의 테이블 9개를 그대로 쓴다. 새 테이블은 없다.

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

예: `explainModel`(F1-4 설명용 Ollama 태그), `leaderboardAutoFetch`(F2-1).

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

#8 `TestRunStore`(`createRun`, `saveItemResult`, `finishRun`)와 1:1로 맞춘다.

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

### 6.6 `installed_models` (F4-1~F4-4)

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
```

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

## 7. 마이그레이션

- 파일: `src/main/db/migrations/NNNN-설명.ts`가 `export const up = \`...SQL...\``을 내보내고, `migrations/index.ts`가 순서대로 배열로 모은다. `.sql` 파일 대신 TS 문자열로 두어 Vite 번들·타입 검사를 그대로 탄다.
- 버전: `PRAGMA user_version`. 앱 시작 시 현재 버전보다 큰 마이그레이션만 순서대로 실행한다.
- 마이그레이션 하나는 트랜잭션 하나(`BEGIN` … `PRAGMA user_version = N` … `COMMIT`). 실패하면 롤백하고 앱은 `INTERNAL_ERROR`로 안내한다.
- 이미 배포한 마이그레이션 파일은 고치지 않는다(코딩 규칙 7장). 첫 마이그레이션 `0001-init.ts`가 6장의 테이블을 모두 만든다.
- 앱이 아는 버전보다 `user_version`이 크면(구버전 앱으로 되돌린 경우) 열지 않고 오류로 안내한다.

## 8. 코드 구조

```
src/main/seed/
  models.json, gpus.json, test-items.json
  seed.ts              # JSON import + 타입, 조회 함수 (Electron 무관)
  seed.test.ts         # 5.4 검증
src/main/db/
  connection.ts        # openUserDb(filePath): DatabaseSync, PRAGMA 설정, 마이그레이션 실행
  migrations/0001-init.ts, index.ts
  migrate.test.ts      # ':memory:' DB로 마이그레이션·제약 검사
  test-run-store.ts    # TestRunStore 구현 (#8)
  leaderboard-repository.ts  # LeaderboardRepository 구현 (#6)
  ...도메인별 저장소
```

- `connection.ts`는 경로를 인자로 받고 `electron`을 import하지 않는다. `app.getPath('userData')`는 `main.ts`에서 넘긴다(코딩 규칙 1장).
- 저장소 테스트는 `':memory:'` DB로 실제 SQL을 실행해 검증한다.
- `node:sqlite`는 동기 API다. 한 번의 쿼리는 짧지만, 스냅샷 저장처럼 행이 많은 쓰기는 트랜잭션 하나로 묶어 Main 프로세스 점유 시간을 줄인다.

## 9. 기능별 사용 위치

| 기능                | 읽기                                                                     | 쓰기                                           |
| ------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| F1-1·F1-2 모델      | `models.json`, `installed_models`                                        | —                                              |
| F1-3·F1-4 추천      | `models.json`, `hardware_profile`, `leaderboard_entries`, `test_results` | `recommendations`, `recommendation_candidates` |
| F1-6·F1-7 테스트    | `test-items.json`, `test_runs`, `test_results`                           | `test_runs`, `test_results`                    |
| F2-1~F2-3 리더보드  | `leaderboard_*`, `models.json`(매칭)                                     | `leaderboard_snapshots`, `leaderboard_entries` |
| F3-1~F3-4 하드웨어  | `gpus.json`, `hardware_profile`                                          | `hardware_profile`                             |
| F4-1~F4-4 설치 모델 | `installed_models`, `models.json`                                        | `installed_models`                             |
| 설정                | `settings`                                                               | `settings`                                     |

## 10. 다른 기능 담당자에게 확인할 것

- **F3**: `gpus.json`에 `aliases`(감지 이름 매칭용)가 필요한지, `hardware_profile` 한 행 + 보정 컬럼 방식이 F3-3 흐름에 맞는지
- **F4**: `digest` 컬럼으로 F4-3 비교가 충분한지, 활성 Ollama 태그 유일 인덱스가 upsert 방식에 맞는지
- **F1-3**: "품질이 가장 높은 양자화"를 고르려면 양자화 품질 순서가 필요하다. 데이터(`variants`에 순위)로 둘지 코드 상수로 둘지

## 11. 미결 사항 (이 문서 기준)

- [x] 기준 데이터 JSON 전환 팀 합의 (#9)
- [x] ID 규칙(3장) 합의 → 명세 11장 "엔티티 ID 타입 통일" 해결
- [ ] 허용 `purpose`·`language` 값 목록 확정
- [x] 추천 설명(F1-4) 결과 캐시 → Gemini 요약만 `recommendations.summary`에 저장한다(6.7, 0002). Ollama 설명은 저장하지 않는다

## 12. 하지 않는 것

- ORM·쿼리 빌더 도입 (테이블이 적고 `node:sqlite`로 충분)
- 기준 데이터를 SQLite로 복사해 조인하기 (JSON은 메모리에서 조회)
- 사용자 기록 자동 삭제·보존 기간 (필요해지면 마이그레이션으로 추가)

## 13. 합의 후 고친 문서 (완료)

- `docs/feature-spec.md`
  - 2장 아키텍처 그림·폴더 구조: `seed.db` → `src/main/seed/*.json`
  - 9장 DB 표: `seed.db` 행을 JSON 파일로, `model_variants` 제거(모델 안 `variants`), 상세는 이 문서 링크
  - 11장: ID 타입 항목 해결 표시
- `docs/agent-coding-rules.md` 7장: `seed.db` 읽기 전용 규칙 → "기준 데이터는 `src/main/seed/` JSON, 앱에서 수정하지 않음", 마이그레이션 파일 위치·`user_version` 규칙 추가
- `AGENTS.md` 기술 스택: 변경 없음(`node:sqlite` 유지)
