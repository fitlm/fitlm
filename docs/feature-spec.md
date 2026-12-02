# FitLLM 기능명세서 (데스크탑 앱)

> 기능 개발 시 기준 문서입니다. 브랜치 이름·커밋·PR에는 이 문서의 기능 ID(`F1-3` 등)를 씁니다.
> 이 문서와 코드가 다르거나 문서에 없는 채널·에러 코드·테이블이 필요하면, 구현 전에 사람에게 알리고 이 문서를 먼저 고칩니다.
> 기준일: 2026-12-02

## 1. 개요

FitLLM은 사용자 PC 사양을 직접 읽어 실행 가능한 로컬 LLM을 추천하고, 추천 모델을 내 PC에서 직접 테스트하고, 설치한 모델을 관리하는 Electron 데스크탑 앱이다. 별도 백엔드 서버 없이 Main 프로세스가 백엔드 역할을 맡는다.

추천과 최종 선택은 **Gemini API**가 맡는다(2026-12-03 결정). 사용자 PC 정보와 실행 가능한 후보를 Gemini에 보내 추천받고, 추천 모델을 내 PC에서 테스트한 뒤 결과를 다시 보내 어떤 모델을 쓸지 정한다. Gemini 키는 사용자가 직접 입력하며, 키가 없거나 오프라인이면 앱 안의 규칙으로 대체한다(5장 "Gemini 연동").

**데스크탑으로 바꾸는 이유**

- 브라우저는 GPU를 WebGL 문자열로 추측하고 RAM을 최대 8GB까지만 알려 준다. 데스크탑은 GPU·VRAM·RAM·CPU를 정확히 조회할 수 있다.
- Ollama(`localhost:11434`)에 직접 접근해 모델 설치 감지, 설치, 테스트 실행까지 앱 안에서 할 수 있다.
- 기능이 모두 개인 PC 단위라 중앙 서버·로그인이 필요 없다.

**범위**

| 구분        | 내용                                                                               |
| ----------- | ---------------------------------------------------------------------------------- |
| 필수        | 기능 1 모델 추천(모델 테스트 포함), 기능 2 리더보드 변경 관리, 기능 3 PC 사양 분석 |
| 선택        | 기능 4 설치 모델 관리                                                              |
| 제외        | 로그인, 기기 간 동기화, 사용자 간 데이터 공유, 코드 서명·자동 업데이트             |
| 대상 OS     | Windows, macOS, Linux                                                              |
| 대상 사용자 | 로컬 LLM으로 에이전트를 만드는 개발자                                              |

## 2. 아키텍처

웹 버전의 `React ↔ FastAPI` 구조가 `React(Renderer) ↔ IPC ↔ Node.js(Main)`으로 바뀐다. FastAPI 엔드포인트 하나가 Main의 IPC 핸들러 하나에 대응한다.

```
┌──────────────────────────────────────────────────────────────┐
│ Renderer · React 19 화면                                       │
│ 추천 마법사 · 모델 테스트 · 리더보드 · 설치 모델 · 설정            │
└──────────────────────────────────────────────────────────────┘
              ↕ window.fitlm.*() 호출 → IpcResult<T> 응답
┌──────────────────────────────────────────────────────────────┐
│ Preload · contextBridge (타입은 src/shared/ipc.ts에서 공유)       │
└──────────────────────────────────────────────────────────────┘
              ↕ ipcRenderer.invoke ↔ ipcMain.handle, 진행률은 이벤트 push
┌──────────────────────────────────────────────────────────────┐
│ Main 프로세스 · Node.js (백엔드 역할)                            │
│ hardware(F3) · recommend·test(F1) · leaderboard(F2) · installed(F4) │
└──────────────────────────────────────────────────────────────┘
              ↓ 로컬 자원과 네트워크는 Main만 접근
 seed/*.json  user.db       Ollama            OS 사양              외부 API
 (기준 데이터, (userData,    (localhost:11434)  (systeminformation,  (Hugging Face Hub,
  번들·읽기)   기록·결과)                       nvidia-smi)          LMArena 리더보드,
                                                                     Gemini API)
```

**폴더 구조**

| 경로                     | 역할                                                                        |
| ------------------------ | --------------------------------------------------------------------------- |
| `src/shared/ipc.ts`      | 채널 이름, 요청·응답 타입, `IpcResult<T>`                                   |
| `src/preload/preload.ts` | `contextBridge`로 `window.fitlm` 노출                                       |
| `src/main/ipc/`          | 도메인별 `ipcMain.handle` 등록 (입력 검증 → 서비스 호출 → `IpcResult` 변환) |
| `src/main/services/`     | hardware, recommend, test, leaderboard, installed 비즈니스 로직             |
| `src/main/adapters/`     | Ollama·HF Hub 클라이언트, 리더보드 출처 어댑터, 사양 조회                   |
| `src/main/db/`           | `user.db`(SQLite) 연결·마이그레이션·저장소                                  |
| `src/main/seed/`         | 기준 데이터 JSON(`models.json`·`test-items.json`)과 로더·검증               |
| `src/renderer/`          | React 화면, `window.fitlm` 호출 훅                                          |

서비스 계층은 Electron API를 모르게 두어 IPC 없이 단위 테스트할 수 있게 한다.

## 3. 기능 목록

기능은 4개, 세부 기능은 20개다. 개발 순서는 의존 관계에 따라 F3 → F1 → F2 → F4를 권장한다(F1이 F3의 하드웨어 정보를 입력으로 쓴다). 취소(`:cancel`)와 푸시 이벤트 채널은 8장 표에 함께 정리한다.

| ID   | 세부 기능                             | 우선순위 | IPC 채널                                                     | 웹 버전 대응                             |
| ---- | ------------------------------------- | -------- | ------------------------------------------------------------ | ---------------------------------------- |
| F3-1 | PC 사양 자동 감지                     | 필수     | `hardware:detect`                                            | `POST /hardware/resolve` (대체)          |
| F3-2 | GPU 직접 선택 (감지 실패·보정용)      | 필수     | `gpus:list`                                                  | `GET /gpus`                              |
| F3-3 | 하드웨어 수동 보정 저장               | 필수     | `hardware:saveOverride`                                      | 신규                                     |
| F3-4 | 양자화·문맥 길이별 실행 가능 판정     | 필수     | `compat:estimate`                                            | `POST /compatibility`                    |
| F1-1 | 모델 목록 조회·필터                   | 필수     | `models:list`                                                | `GET /models`                            |
| F1-2 | 모델 상세·양자화 목록                 | 필수     | `models:get`                                                 | `GET /models/{id}`                       |
| F1-3 | Gemini 후보 추천 (규칙 기반 대체)     | 필수     | `recommend:create`                                           | `POST /recommendations`                  |
| F1-4 | 추천 이유 (Gemini 요약·Ollama 대체)   | 필수     | `recommend:explain`, `settings:get`, `settings:set`          | `POST /recommendations/{id}/explanation` |
| F1-5 | Ollama 연결 상태 확인                 | 필수     | `ollama:status`, `ollama:openDownload`                       | 신규                                     |
| F1-6 | 벤치마크 문항으로 모델 테스트 실행    | 필수     | `test:run`                                                   | 신규                                     |
| F1-7 | 테스트 결과 조회·모델 간 비교         | 필수     | `test:getResult`, `test:listRuns`                            | 신규                                     |
| F1-8 | 테스트 결과로 최종 모델 결정 (Gemini) | 필수     | `recommend:decide`                                           | 신규                                     |
| F1-9 | Gemini API 키 설정                    | 필수     | `gemini:status`, `gemini:setKey`, `gemini:clearKey`          | 신규                                     |
| F2-1 | 리더보드 스냅샷 수집                  | 필수     | `leaderboard:fetch`                                          | 신규 (웹은 서버 배치)                    |
| F2-2 | 스냅샷 목록                           | 필수     | `leaderboard:listSnapshots`                                  | `GET /leaderboards/snapshots`            |
| F2-3 | 두 스냅샷 비교                        | 필수     | `leaderboard:diff`                                           | `GET /leaderboards/diff`                 |
| F4-1 | 설치 모델 자동 감지                   | 선택     | `installed:scan`                                             | 신규 (웹은 수동 등록)                    |
| F4-2 | 설치 기록 목록·수동 등록              | 선택     | `installed:list`, `installed:selectFile`, `installed:create` | `GET`·`POST /installed-models`           |
| F4-3 | 새 버전 확인                          | 선택     | `installed:checkUpdate`                                      | `GET /installed-models/{id}/updates`     |
| F4-4 | 모델 설치 (`ollama pull`, 진행률)     | 선택     | `installed:pull`                                             | 신규                                     |

## 4. 기능 3 · PC 사양 분석

앱을 처음 켜면 Main 프로세스가 사양을 직접 읽어 "모델이 쓸 수 있는 메모리(`availableBytes`)"를 정한다. 이 값이 추천(F1)과 실행 판정(F3-4)의 기준이다.

### F3-1 PC 사양 자동 감지

- **트리거**: 앱 최초 실행, 설정 화면의 "다시 감지" 버튼
- **처리**: `systeminformation` 패키지로 GPU(`graphics()`), RAM(`mem()`), CPU(`cpu()`)를 조회한다. NVIDIA는 `nvidia-smi`가 있으면 VRAM을 보조로 확인한다.
- **memoryType 판정**
  - `unified`: Apple Silicon(arm64 macOS)
  - `dedicated`: VRAM이 확인된 외장 GPU가 있음
  - `cpu_only`: 외장 GPU가 없거나 VRAM을 확인하지 못함
- **availableBytes 계산** (정수 바이트 내림, 비율은 가정이며 팀 확정 필요)
  - `dedicated`: 가장 큰 GPU의 VRAM
  - `unified`: 전체 RAM × 0.75
  - `cpu_only`: 전체 RAM × 0.7
- **결과 저장**: `user.db`의 `hardware_profile`에 저장하고, 다음 실행부터는 캐시를 먼저 보여 준다.
- **confidence**: `detected`(정확 조회) / `partial`(`unified`가 아니면서 외장 GPU는 감지되었으나 유효한 VRAM을 확인하지 못한 경우) / `manual`(사용자 보정)

| 출력 필드 (`HardwareProfile`) | 타입                                 | 설명                                                                                        |
| ----------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `gpus`                        | GpuInfo[]                            | 감지된 GPU 전체 (다중 GPU 포함)                                                             |
| `memoryType`                  | `dedicated` / `unified` / `cpu_only` |                                                                                             |
| `availableBytes`              | integer                              | 모델이 쓸 수 있는 메모리 (바이트)                                                           |
| `bandwidthBytesPerSec`        | integer (null 가능)                  | 기준 GPU(최대 VRAM 외장 GPU 또는 `unified` SoC) 메모리 대역폭 (바이트/초, 번들 GPU DB 조회) |
| `ramBytes`                    | integer                              | 실제 RAM (바이트)                                                                           |
| `cpuCores`                    | integer                              | 물리 코어 수                                                                                |
| `cpuModel`                    | string                               |                                                                                             |
| `os`                          | `win32` / `darwin` / `linux`         |                                                                                             |
| `confidence`                  | `detected` / `partial` / `manual`    |                                                                                             |

`GpuInfo`: `id`(번들 DB 미매칭 시 null), `name`, `vendor`, `vramBytes`(통합 메모리면 null), `bandwidthBytesPerSec`(null 가능), `memoryType`

### F3-2 GPU 직접 선택

- 감지 결과가 `partial`이거나 다른 PC 기준으로 보고 싶을 때 쓴다.
- 번들 DB의 GPU 목록을 이름으로 검색한다(입력 `q`, 부분 일치). 출력은 `{ items: GpuInfo[] }`.

### F3-3 하드웨어 수동 보정

- GPU 선택(`gpuId`)이나 `availableBytes` 직접 입력을 저장한다. 수동 입력은 화면에서 `GiB` 단위로 입력받아 `1024³` 바이트로 변환해 전달한다. 저장하면 `confidence`가 `manual`이 되고 자동 감지 값보다 우선한다.
- `gpuId`와 `availableBytes` 중 하나 이상은 필수이며 빈 객체(`{}`)는 `VALIDATION_ERROR`다. 둘 다 전달하면 `availableBytes`를 우선 적용한다.
- 선택한 GPU의 `vramBytes`가 `null`(`unified`)이면 `availableBytes`를 함께 전달해야 하며(누락 시 `VALIDATION_ERROR`), 번들 DB에 없는 `gpuId`는 `GPU_NOT_FOUND`다.
- 자동 감지 실패 직후처럼 저장된 프로필이 없을 때 보정하면 OS·CPU·RAM은 가능한 범위에서 기본 조회값으로 채운다.
- "자동 감지로 되돌리기"(`null` 전달)는 수동 보정을 지우고 `hardware:detect`를 다시 실행해 최신 프로필을 돌려준다.

### F3-4 실행 가능 판정

- **입력**: `modelId`, `quantizations[]`, `contextLengths[]`, `hardware`(생략하면 저장된 프로필)
- **필요 메모리 (`requiredBytes`)**: `fileSizeBytes + kvCacheBytes + overheadBytes` (정수 바이트)
- **KV 캐시 (`kvCacheBytes`)**: `2 × 레이어 수 × 문맥 길이 × KV 헤드 수 × 헤드 차원 × 2` 바이트(FP16, 단일 요청 `parallel=1`, 표준 어텐션 기준). 모델 메타데이터에 세 값이 필요하다(9장).
- **런타임 오버헤드 (`overheadBytes`)**: `512 MiB (536,870,912바이트) + ⌈fileSizeBytes × 0.05⌉` (밀집 모델 기준 런타임 고정 컨텍스트 + 연산 버퍼 근사, MoE·MLA는 오차 가능)
- **판정**: 반올림 전 원시 사용률(`requiredBytes / availableBytes × 100`) 기준 85% 이하 `ok`, 85~100% `tight`, 100% 초과 `no`. 출력 `usagePct`는 소수 첫째 자리까지 반올림한다.
- **예상 속도**: `bandwidthBytesPerSec ÷ fileSizeBytes` (토큰/초, 밀집 모델 단일 요청 이론 상한 근사, 소수 첫째 자리 반올림). 대역폭을 모르면 `null`
- **출력**: `CompatibilityResponse` — `modelId`, `model`, `availableBytes`, `estimates[]`(`quantization`, `contextLength`, `requiredBytes`, `usagePct`, `status`, `estTokensPerSec`)

**화면**: 첫 실행 온보딩(감지 결과 카드 + "맞아요 / 고칠게요"), 설정 > 내 PC, 모델 상세의 양자화×문맥 길이 판정 표. 용량은 렌더러에서 `GiB(1024³)` 기준으로 변환해 표시하며, `tight` 구간은 OS·런타임 점유로 일부 레이어가 CPU로 넘어갈 수 있음을, 예상 속도는 이론 상한임을 함께 안내한다.

**예외**: 감지 중 오류가 나도 앱은 멈추지 않는다. `HARDWARE_DETECT_FAILED`를 돌려주고 F3-2 직접 선택 화면으로 보낸다.

## 5. 기능 1 · 모델 추천

내 PC에서 실행 가능한 후보를 앱이 먼저 추리고, **Gemini가 그중에서 추천**한다(F1-3). 추천 모델을 내 PC에서 직접 테스트하고(F1-6·F1-7), **테스트 결과를 Gemini에 다시 보내 어떤 모델을 쓸지 정한다**(F1-8). Gemini를 쓸 수 없으면 같은 자리에서 앱 안의 규칙으로 대체해 흐름이 끊기지 않게 한다.

```
목적·언어·문맥 길이 + 내 PC 사양
  → [앱] F3-4로 실행 가능한 후보 추림 (models.json 안에서만)
  → [Gemini] 후보 중 추천 순위·이유          … 실패 시 규칙: LMArena 점수 순
  → [앱] 추천 모델 로컬 테스트 (F1-6)
  → [Gemini] 테스트 결과로 최종 모델 결정     … 실패 시 규칙: 정답률 → 속도 순
```

### Gemini 연동 (F1-3·F1-4·F1-8·F1-9 공통)

- **API 키**: 사용자가 설정 화면에서 직접 입력한다(F1-9). 앱에 키를 내장하지 않고 팀 중계 서버도 두지 않는다. Main이 Electron `safeStorage`로 암호화해 `user.db`의 `settings`에 보관하고, 키 원문은 렌더러로 돌려주지 않으며 로그에 남기지 않는다. OS 보안 저장소를 쓸 수 없으면(Linux에서 `safeStorage` 백엔드가 `basic_text`인 경우 등) 저장하지 않고 `SECURE_STORAGE_UNAVAILABLE`.
- **호출**: Main이 Gemini **Interactions API**(`POST /v1beta/interactions`)를 직접 호출한다. `generateContent`는 2026-12 기준 레거시 API라 쓰지 않는다. 키는 URL 쿼리가 아니라 `x-goog-api-key` 헤더로 보낸다. 응답은 `response_format`(`type: text`, `mime_type: application/json`, `schema`)으로 구조화 출력을 받고, `steps[]`의 `model_output` 텍스트를 읽는다. 타임아웃 30초(스트리밍 아님). 기본 모델은 `gemini-3.8-flash`(2026-12 최신 안정 Flash, 코드 상수 `GEMINI_DEFAULT_MODEL`).
- **서버 저장 끄기**: Interactions API는 기본으로 요청·응답을 Google 서버에 저장한다(무료 1일, 유료 55일). PC 사양을 보내므로 **항상 `store: false`**로 보낸다.
- **보내는 정보** (이 목록 밖의 정보는 보내지 않는다)
  - 요청: `purpose`, `language`, `contextLength`
  - 내 PC 요약: `availableBytes`, `memoryType`, `ramBytes`, GPU 이름, `os`. CPU 모델명·사용자 경로·기기 식별자는 보내지 않는다
  - 후보: `modelId`, 모델 이름, `paramsB`, 양자화, `requiredBytes`, `usagePct`, 판정(`ok`/`tight`), LMArena 점수(있을 때)
  - F1-8에서만 테스트 요약: 모델별 `correct`·`total`·`accuracyPct`·`avgLatencyMs`·`avgTokensPerSec`. 문항 원문과 모델 응답 원문은 보내지 않는다
- **동의**: 키를 저장하는 것을 Gemini 사용 동의로 본다. 설정 화면은 키 입력란 옆에 "보내는 정보"를 보여 준다. 키를 지우면(F1-9) 즉시 규칙 기반으로 돌아간다.
- **응답 검증**: Gemini가 고른 `modelId`·`ollamaTag`가 보낸 후보 안에 있는지 확인한다. 후보에 없는 항목은 버리고, 쓸 수 있는 항목이 하나도 없으면 규칙으로 대체한다(`BAD_RESPONSE`).
- **대체(fallback)**: Gemini를 쓰지 못해도 오류로 끝내지 않고 규칙 결과를 돌려준다. 응답의 `source`는 `rule`, `fallbackReason`에 이유를 담아 화면이 안내할 수 있게 한다.

| `fallbackReason` | 상황                                       | 화면 처리                                           |
| ---------------- | ------------------------------------------ | --------------------------------------------------- |
| `NO_KEY`         | 키가 저장되어 있지 않음                    | "Gemini 키를 넣으면 더 정확한 추천" 안내, 설정 이동 |
| `OFFLINE`        | 연결 실패                                  | "오프라인이라 기본 규칙으로 추천"                   |
| `KEY_INVALID`    | Gemini가 키를 거부(HTTP 400·401·403)       | 키 다시 입력 안내                                   |
| `RATE_LIMITED`   | 요청 한도·요금 한도 초과(HTTP 429)         | 잠시 후 재시도 안내                                 |
| `TIMEOUT`        | 30초 무응답                                | 재시도 안내                                         |
| `BAD_RESPONSE`   | 응답 형식이 다르거나 후보 밖의 모델만 고름 | 기본 규칙 결과임을 표시                             |

### F1-1 모델 목록 / F1-2 모델 상세

- 번들 DB의 모델을 `purpose`, `language`로 거른다. 두 조건은 정확히 일치하는 값만 남기고, 생략하면 거르지 않는다. 목록은 `paramsB` 작은 순, 같으면 이름순이다(F1-1).
- 목록 항목(`ModelSummary`): `id`, `name`, `paramsB`, `languages`, `purposes`, `maxContext`, `license`
- 상세(`ModelDetail`)는 여기에 `hfRepoId`와 `variants[]`(`quantization`, `fileSizeBytes`, `ollamaTag`)를 더한다. 화면에는 F3-4 판정 표를 함께 보여 준다. `variants`는 기준 데이터에 적힌 순서 그대로이고, `ollamaTag`는 Ollama 태그가 없는 양자화면 null이다. 판정 표는 화면이 `compat:estimate`(F3-4)로 따로 조회하므로 `models:get`은 F3-4에 의존하지 않는다. 없는 `modelId`면 `MODEL_NOT_FOUND`(F1-2).
- 설치된 모델은 "설치됨" 배지를 붙인다(F4-1 결과 참조). `ModelSummary`에 설치 여부 필드가 없고 F4-1이 아직 없어, 필드 추가(`installed` 등)는 F4-1 구현 때 정한다.

### F1-3 Gemini 후보 추천 (규칙 기반 대체)

- **입력**: `purpose`(필수), `language`, `contextLength`(기본 4096, 최대 1,048,576), `limit`(기본 5, 1~20), `hardware`(생략하면 저장된 프로필). `hardware`는 `availableBytes`·`bandwidthBytesPerSec`(판정용)와 `memoryType`·`ramBytes`·`os`·`gpus[].name`(Gemini 근거용)만 받는다.
- **저장된 프로필이 없을 때**: `hardware`를 생략했는데 F3-1이 저장한 프로필이 없으면 `VALIDATION_ERROR`("hardware를 함께 보내야 합니다"). 수동 보정(F3-3)이 있으면 `availableBytes`는 보정 값을 쓴다.
- **처리 순서**
  1. [앱] 기준 데이터(`models.json`)에서 `purpose`·`language`가 맞고 `maxContext`가 요청 `contextLength` 이상인 모델만 남긴다. Gemini가 기준 데이터 밖의 모델을 고르지 못하게 하기 위해서다(Ollama 태그·메모리 판정이 없는 모델 차단).
  2. [앱] 모델별로 양자화마다 F3-4 판정을 돌리고, `ok`·`tight` 중 파일이 가장 큰(품질이 가장 높은) 양자화 하나를 고른다. `ok`가 있으면 `ok`를 우선한다. `no`뿐인 모델은 뺀다.
  3. [Gemini] 남은 후보 전체와 내 PC 요약을 보내 `limit`개 이하의 추천 순위와 후보별 이유, 전체 요약을 받는다.
  4. [대체] Gemini를 쓰지 못하면 규칙으로 정렬해 `limit`개를 고른다.
- **대체 규칙**: `ok`가 `tight`보다 먼저, 같은 판정 안에서는 최신 LMArena 스냅샷 점수(F2, `modelId`로 매칭) 높은 순, 점수가 없는 모델은 그 뒤에 `paramsB` 큰 순. `score`는 LMArena 점수(없으면 null)다.
- **기록**: 요청·후보·`source`·`fallbackReason`·Gemini 요약을 `user.db`의 `recommendations`·`recommendation_candidates`에 저장하고 `recommendationId`를 돌려준다.
- **출력**: `RecommendationResponse` — `recommendationId`, `source`(`gemini`/`rule`), `fallbackReason`(null 가능), `summary`(Gemini 요약, 규칙이면 null), `candidates[]`(`modelId`, `model`, `quantization`, `requiredBytes`, `usagePct`, `status`, `languages`, `score`, `ollamaTag`, `reason`(Gemini가 준 이유, 규칙이면 null))
- **후보 0개**: Gemini를 부르지 않고 빈 배열과 함께 "문맥 길이를 줄이거나 더 작은 양자화를 고려하세요" 안내. 오류가 아니다.

### F1-4 추천 이유

- 추천이 Gemini로 만들어졌으면(`source: gemini`) 저장된 Gemini 요약을 바로 돌려준다(`source: "gemini"`, 스트리밍 없음).
- 규칙으로 만들어졌으면 아래처럼 로컬 Ollama로 설명을 생성한다. Gemini를 쓸 수 없는 상황(키 없음·오프라인)에서도 설명이 나오게 하기 위해서다.
- Main이 `http://localhost:11434/api/generate`를 `stream: true`로 호출하고, 토큰을 이벤트 `recommend:explain:chunk`로 렌더러에 흘려보낸다. 끝나면 전체 텍스트를 `recommend:explain` 응답(`ExplanationResponse`: `recommendationId`, `source`(`gemini`/`ollama`/`template`), `explanation`)으로 돌려준다.
- F1-6 테스트 결과가 있으면 프롬프트에 근거로 넣는다. 후보의 Ollama 태그마다 그 태그를 포함한 가장 최근 완료(`done`) 실행의 요약을 쓴다.
- 설명용 모델은 설정 키 `explainModel`(8장 "설정 채널")에서 고른다. 값이 없으면(null) 설치된 모델 중 가장 작은 것을 쓴다(`/api/tags`의 `size` 기준).
- Ollama가 꺼져 있거나 30초 안에 응답이 없으면 템플릿 문장으로 대체하고 `source: "template"`을 돌려준다. 스트리밍이므로 30초는 토큰 사이 무응답 기준이다(전체 생성 시간 제한 없음). 취소는 `recommend:explain:cancel`.
- 템플릿으로 대체하는 경우: Ollama 꺼짐, 30초 무응답(도중 포함), 취소, 빈 응답, 쓸 모델 없음, 후보 0개. 이미 조각을 보낸 뒤 대체되면 렌더러는 스트리밍으로 받은 글을 응답의 `explanation`으로 바꿔 보여 준다.
- 같은 `recommendationId`로 다시 요청하면 이전 생성은 멈추고(템플릿으로 끝남) 새 요청만 이어간다.
- `recommend:explain:cancel`은 생성 중이 아니어도 추천이 있으면 성공(`null`), 없는 `recommendationId`면 `RECOMMENDATION_NOT_FOUND`다.

### F1-5 Ollama 연결 상태

- `GET /api/version`으로 실행 여부와 버전을 확인하고, 상단 상태 표시줄에 "연결됨 / 꺼짐 / 미설치"를 보여 준다.
- **설치 여부(`installed`)**: 응답이 오면 설치된 것으로 본다. 응답이 없으면 PATH와 OS별 기본 설치 위치에서 실행 파일을 찾는다.
  - `win32`: `%LOCALAPPDATA%\Programs\Ollama\ollama.exe`
  - `darwin`: `/Applications/Ollama.app`, `~/Applications/Ollama.app`, `/usr/local/bin/ollama`, `/opt/homebrew/bin/ollama`
  - `linux`: `/usr/local/bin/ollama`, `/usr/bin/ollama`, `/snap/bin/ollama`
- 연결 실패·30초 무응답은 오류가 아니라 `running: false`로 돌려준다.
- 미설치면 `ollama:openDownload`로 Ollama 다운로드 페이지(`https://ollama.com/download`)를 기본 브라우저로 연다(`shell.openExternal`). 렌더러는 URL을 넘기지 않는다.

### F1-6 모델 테스트 실행

리더보드 점수는 다른 환경에서 잰 값이라, 내 PC에서 같은 종류의 문항 약 10개를 직접 돌려 정답률과 속도를 확인한다.

- **테스트 문항**: 공개 벤치마크에서 목적별로 10개 안팎을 골라 기준 데이터 `src/main/seed/test-items.json`에 묶어 배포한다(출처는 11장 미결 사항). LMArena는 투표 기반이라 문항이 없다. 자동 채점이 되도록 객관식이나 정답 문자열이 정해진 문항만 쓴다.
- **입력**: `modelTags[]`(설치된 Ollama 모델, 1~2개 권장), `purpose`, `itemCount`(기본 10)
- **처리 순서**
  1. 모델별로 문항을 하나씩 Ollama `POST /api/generate`에 보낸다(`stream: false`, `temperature: 0`으로 결과 고정).
  2. 응답에서 선택지·정답 문자열을 뽑아 정답과 비교한다.
  3. Ollama 응답의 `eval_count`, `eval_duration`으로 토큰/초를, 요청 시작~끝 시간으로 응답 시간을 잰다.
  4. 문항마다 결과를 `user.db`의 `test_results`에 저장하고 진행률 이벤트 `test:run:progress`를 보낸다.
- **출력**: `{ runId }`를 바로 돌려주고 실행은 백그라운드로 이어진다. 취소는 `test:run:cancel`.
- **실행 전 확인**: 모델이 설치되어 있지 않으면 `TEST_MODEL_NOT_INSTALLED`. F3-4 판정이 `no`인 모델은 경고를 띄운다.

### F1-7 테스트 결과 조회·비교

- 실행 단위(`runId`)로 모델별 정답률, 평균 응답 시간, 평균 토큰/초를 돌려준다. 문항별 정답 여부와 모델 응답 원문도 함께 본다.
- 같은 실행에 모델이 2개면 나란히 비교한다. 지난 실행은 `test:listRuns`로 최신순 조회한다.

| 출력 필드 (`TestRunResult`) | 타입                                        | 설명                                                                                                      |
| --------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `runId`                     | integer                                     |                                                                                                           |
| `purpose`                   | string                                      |                                                                                                           |
| `status`                    | `running` / `done` / `cancelled` / `failed` |                                                                                                           |
| `models`                    | TestModelSummary[]                          | 모델별 `ollamaTag`, `correct`, `total`, `accuracyPct`, `avgLatencyMs`, `avgTokensPerSec`                  |
| `items`                     | TestItemResult[]                            | 문항별 `itemId`, `ollamaTag`, `isCorrect`, `answer`, `latencyMs`, `tokensPerSec`, `responseText`, `error` |
| `startedAt`, `finishedAt`   | string (`finishedAt`은 실행 중이면 null)    |                                                                                                           |

- `models`는 실행 순서대로 문항 결과에서 계산한다. 실행 중이면 지금까지의 결과로 계산한다. `avgLatencyMs`·`avgTokensPerSec`는 응답을 하나도 받지 못하면 null이다. 타임아웃 문항은 오답으로 `total`에 넣되 평균에서는 뺀다.
- `TestItemResult.answer`는 응답에서 뽑은 답(객관식은 선택지 문자)이고 뽑지 못하면 null이다. `responseText`는 모델 응답 원문, `error`는 타임아웃이면 `OLLAMA_TIMEOUT`, 아니면 null이다. 타임아웃 문항은 `latencyMs`·`tokensPerSec`·`responseText`가 null이다.
- `test:run:progress`의 `done`/`total`은 해당 `ollamaTag` 모델의 진행 문항 수다.
- `test:run:cancel`은 이미 끝난 실행이면 그대로 성공(`null`)을 돌려주고, 없는 `runId`면 `TEST_RUN_NOT_FOUND`다.
- 앱이 실행 중 종료돼 `running`으로 남은 실행은 다음 시작 때 `failed`로 바꾼다.

### F1-8 테스트 결과로 최종 모델 결정

- **입력**: `recommendationId`, `runId`(이 추천의 후보로 돌린 테스트 실행)
- **전제**: 실행이 `done`이어야 한다(`running`이면 `TEST_RUN_IN_PROGRESS`, 그 외 상태면 `VALIDATION_ERROR`). 없는 id면 `RECOMMENDATION_NOT_FOUND`·`TEST_RUN_NOT_FOUND`.
- **처리**: [Gemini] 추천 요청·내 PC 요약·후보와 함께 F1-7 모델별 테스트 요약을 보내 쓸 모델 하나와 이유, 테스트한 모델들의 순위를 받는다. 고른 모델은 이번 실행에서 테스트한 `ollamaTag` 안에 있어야 한다.
- **대체 규칙**: 정답률 높은 순 → 평균 토큰/초 높은 순 → 평균 응답 시간 짧은 순. 응답을 하나도 받지 못한 모델(`total`이 0이거나 모든 문항 실패)은 마지막.
- **기록**: 결과를 `user.db`의 `recommendation_decisions`에 저장한다. 같은 추천·실행으로 다시 요청하면 새로 결정해 새 행을 만든다(최신 결정이 유효).
- **출력**: `DecisionResponse` — `recommendationId`, `runId`, `source`(`gemini`/`rule`), `fallbackReason`(null 가능), `chosen`(`ollamaTag`, `modelId`(기준 데이터 미매칭 시 null)), `reason`, `ranking[]`(`ollamaTag`, `reason`(규칙이면 null))
- 규칙으로 대체된 경우 `reason`은 "정답률 80%로 가장 높고 평균 42.1 토큰/초" 같은 고정 문장이다.

### F1-9 Gemini API 키 설정

- `gemini:setKey`: `{ apiKey }`를 받아 Gemini에 가벼운 요청(모델 목록 조회)을 보내 키가 유효한지 확인한 뒤 암호화해 저장한다. 키가 거부되면 저장하지 않고 `GEMINI_KEY_INVALID`, 연결 실패면 `NETWORK_UNAVAILABLE`, 보안 저장소를 쓸 수 없으면 `SECURE_STORAGE_UNAVAILABLE`.
- `gemini:status`: `{ configured, encryptionAvailable }`. 키 원문이나 일부도 돌려주지 않는다.
- `gemini:clearKey`: 저장된 키를 지운다. 없어도 성공(`null`).

**화면**: 추천 마법사(목적 → 언어 → 문맥 길이) → 후보 카드 목록(사용률 막대, `ok`/`tight` 배지, Gemini 이유, Ollama 태그 복사, 규칙 대체 시 `fallbackReason` 안내) → 추천 이유 패널(Gemini 요약 또는 Ollama 스트리밍) → "직접 테스트" 버튼 → 진행률 → 모델별 결과 비교 표 → "최종 결정" 버튼(F1-8) → 선택된 모델과 이유. 설정 화면에 Gemini 키 입력란과 "보내는 정보" 안내(F1-9)

## 6. 기능 2 · 리더보드 변경 관리

앱이 외부 리더보드를 직접 받아 로컬 DB에 스냅샷으로 쌓고, 두 시점을 비교한다.

**데이터 출처: LMArena** (2026-12-03 결정)

- Hugging Face 데이터셋 [`lmarena-ai/leaderboard-dataset`](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset)의 `text` 설정, `latest` 분할, `category = 'overall'` 행. 점수는 사용자 투표 기반 Elo(`rating`)다.
- Hugging Face datasets-server의 공식 JSON API(`/filter`)로 100행씩 받는다(현재 약 430행, 5회 요청). HTML 파싱을 하지 않는다.
- 로컬에서 실행할 수 없는 독점 모델(`license`가 `Proprietary`)과 라이선스가 없는 행은 저장하지 않는다.
- 라이선스는 CC-BY-4.0이므로 리더보드 화면에 출처(LMArena, 데이터셋 링크)를 표시한다.
- 검토했지만 쓰지 않은 출처: Open LLM Leaderboard(2025-03 이후 갱신 중단), Ollama 라이브러리(벤치마크 점수 없이 다운로드 수만 있고 공개 API 없음).

### F2-1 스냅샷 수집

- **트리거**: 리더보드 화면의 "새로 받기" 버튼. 앱 시작 시 마지막 스냅샷이 24시간보다 오래되었으면 백그라운드로 한 번 수집한다(제안).
- **처리**: 출처별 어댑터(`LeaderboardSource` 인터페이스)로 받아 `{ 모델명, hfRepoId, 점수 }` 배열로 정규화한다. 출처를 바꿔도 어댑터만 교체하면 된다. 받는 데 수십 초가 걸릴 수 있으므로 화면은 진행 중 상태를 보여 준다.
- **모델 매칭**: `hfRepoId`가 있으면 그것으로, 없으면 기준 데이터 모델의 `arenaNames`(리더보드 표시 이름, 대소문자·공백 무시)로 연결한다. LMArena는 `hfRepoId`를 주지 않으므로 이름 매칭을 쓴다. 매칭되지 않는 항목은 `modelId: null`로 이름만 저장한다.
- **중복 방지**: 받은 데이터의 해시(순서와 무관한 SHA-256)가 같은 출처의 직전 스냅샷과 같으면 새로 만들지 않고 `{ created: false }`를 돌려준다.
- **빈 응답**: 출처가 빈 목록을 주면 "모든 모델이 사라짐"으로 기록되지 않도록 저장하지 않고 `INTERNAL_ERROR`로 끝낸다.
- **동시 요청**: 수집 중에 다시 요청하면 새로 받지 않고 진행 중인 결과를 함께 돌려준다.
- **오류**: 연결 실패·타임아웃(페이지당 30초)·HTTP 오류는 `NETWORK_UNAVAILABLE`, HTTP 429는 `UPSTREAM_RATE_LIMITED`, 응답 형식이 바뀌면 일부만 저장하지 않고 `INTERNAL_ERROR`.
- **출력**: 생성된 `Snapshot`(`id`, `source`, `fetchedAt`, `modelCount`) 또는 `{ created: false }`

### F2-2 스냅샷 목록

- 최신순 `{ items: Snapshot[] }`을 돌려준다.

### F2-3 두 스냅샷 비교

- **입력**: `from`, `to`(스냅샷 id). 생략하면 최신 두 개를 비교한다.
- **처리**: 모델 단위로 `added`(새로 등장), `removed`(사라짐), `changed`(점수 변동)를 구한다. 비교 키는 `hfRepoId`, 없으면 모델명이다.
- **출력**: `LeaderboardDiffResponse` — `from`·`to`(`id`, `fetchedAt`), `added[]`·`removed[]`(`modelId`, `model`, `score`), `changed[]`(`modelId`, `model`, `before`, `after`, `delta`). `modelId`는 null을 허용한다.
- 없는 id면 `SNAPSHOT_NOT_FOUND`.

**화면**: 리더보드 탭. 상단에 스냅샷 두 개를 고르는 드롭다운, 아래에 신규·삭제·변동 3개 목록. 내 PC에서 실행 가능한 모델만 보는 필터를 둔다.

## 7. 기능 4 · 설치 모델 관리 (선택)

Ollama에서 설치 모델을 자동으로 가져오고, 앱 안에서 설치와 업데이트 확인까지 한다. 설치 출처는 `ollama`(Ollama로 받은 모델)와 `hf`(Hugging Face에서 받은 GGUF 파일)로 나눈다.

### F4-1 설치 모델 자동 감지

- Ollama `GET /api/tags`로 설치 모델의 이름·크기·다이제스트·양자화를 읽는다.
- `ollamaTag`로 번들 DB 모델과 매칭해 `user.db`의 `installed_models`에 upsert하며, 번들 DB에 없는 로컬 Ollama 모델은 `modelId: null`로 저장한다. Ollama에서 사라진 모델은 `removedAt`을 찍는다.
- **트리거**: 앱 시작, 설치 모델 탭 진입, F4-4 완료 직후

### F4-2 설치 기록 목록·수동 등록

- `installed:list`는 현재 설치된 항목(`removedAt`이 null인 항목)만 반환한다.
- 목록 항목(`InstalledModel`): `id`, `modelId`(번들 DB 미매칭 시 null), `model`, `ollamaTag`(`source: 'ollama'`일 때 값, `'hf'`는 null), `quantization`, `revisionSha`(null 가능), `installedAt`, `source`, `sizeBytes`, `filePath`(`source: 'hf'`일 때 값, `'ollama'`는 null), `removedAt`(설치 중이면 null)
- 수동 등록은 Ollama 밖에서 받은 GGUF 파일(`source: 'hf'`)용이다. `installed:selectFile`로 단일 `.gguf` 파일 선택 대화상자(`dialog.showOpenDialog`)를 열어 경로를 고르고, `installed:create`가 Main에서 파일 크기를 읽어 `sizeBytes`를 채운 뒤 `modelId`(필수, 없으면 `MODEL_NOT_FOUND`), `quantization`, `revisionSha`(선택)와 함께 저장한다. 파일이 없거나 읽을 수 없으면 `FILE_NOT_FOUND`다.

### F4-3 새 버전 확인

- `hf`: `modelId`로 연결된 저장소(`hfRepoId`)의 최신 커밋 sha와 파일 목록을 Hugging Face Hub API로 조회해 설치 당시 `revisionSha`와 비교한다. 설치한 양자화 파일이 바뀐 경우만 변경으로 보며, `revisionSha`가 없으면 `installedRevision: null`, `hasUpdate: false`를 돌려준다.
- `ollama`: `ollamaTag`로 Ollama 레지스트리의 태그 manifest와 로컬 다이제스트를 비교한다(로컬 커스텀 모델 등 레지스트리에 없는 태그는 오류로 처리하지 않고 `hasUpdate: false`, 동작 방식 검증 필요).
- 없는 `installedId`이거나 이미 삭제된 항목(`removedAt`이 null이 아님)은 확인 대상에서 제외하고 `INSTALLED_NOT_FOUND`를 돌려준다.
- **출력**: `UpdateCheckResponse` — `installedRevision`(null 가능), `latestRevision`(null 가능), `hasUpdate`, `changedFiles[]`(`fileName`, `sizeBytes`), `downloadSizeBytes`
- 네트워크가 없으면 `NETWORK_UNAVAILABLE`, 요청 한도에 걸리면 `UPSTREAM_RATE_LIMITED`.

### F4-4 모델 설치

- 추천 카드, 모델 상세, 테스트 화면의 "설치" 버튼에서 Ollama `POST /api/pull`을 호출한다.
- 진행률은 이벤트 `installed:pull:progress`로 보낸다. 창을 닫아도 받기는 계속되고, 완료하면 OS 알림을 띄운다. 취소는 `installed:pull:cancel`.
- 설치 전 F3-4로 다시 판정해 `no`면 경고를 띄운다. 디스크 여유 공간이 파일 크기보다 작으면 `DISK_SPACE_INSUFFICIENT`로 막는다.

**화면**: 설치 모델 탭. 모델별 크기·설치일·업데이트 배지, "업데이트 확인" 버튼, 받는 중인 모델의 진행률 막대

## 8. IPC 채널 명세

렌더러는 HTTP를 쓰지 않고 preload가 노출한 `window.fitlm` API만 호출한다. 채널은 요청-응답 31개, 푸시 이벤트 3개다.

**규칙**

- 채널 이름: `도메인:동작` (예: `models:list`). 푸시 이벤트는 `도메인:동작:이벤트` (예: `test:run:progress`)
- 요청-응답은 `ipcRenderer.invoke` / `ipcMain.handle`, 푸시는 `webContents.send`
- 모든 응답은 `IpcResult<T>`다. 성공은 `{ ok: true, data }`, 실패는 `{ ok: false, code, message }`. 핸들러는 예외를 던지지 않는다.
- 필드는 camelCase. 채널 이름과 타입은 `src/shared/ipc.ts` 한 곳에 정의하고 Main·preload·렌더러가 같이 import한다.
- Main은 들어온 값을 런타임 검증(예: zod)하고, 실패하면 `VALIDATION_ERROR`.
- 용량 필드는 정수 바이트(`*Bytes`), 메모리 대역폭은 정수 바이트/초(`bandwidthBytesPerSec`, 십진 `GB/s × 10⁹`)로 주고받으며, 화면 표시와 수동 입력 변환은 용량 `GiB(1024³)`·대역폭 `GB/s(10⁹)` 기준으로 렌더러에서 처리한다.

| 채널                        | 방식   | 요청                                                        | 응답 `data`                                                  |
| --------------------------- | ------ | ----------------------------------------------------------- | ------------------------------------------------------------ |
| `hardware:detect`           | invoke | `{ force?: boolean }`                                       | HardwareProfile                                              |
| `hardware:saveOverride`     | invoke | `{ gpuId?, availableBytes? }` 또는 `null`(해제)             | HardwareProfile                                              |
| `gpus:list`                 | invoke | `{ q?: string }`                                            | `{ items: GpuInfo[] }`                                       |
| `compat:estimate`           | invoke | `{ modelId, quantizations, contextLengths, hardware? }`     | CompatibilityResponse                                        |
| `models:list`               | invoke | `{ purpose?, language? }`                                   | `{ items: ModelSummary[] }`                                  |
| `models:get`                | invoke | `{ modelId }`                                               | ModelDetail                                                  |
| `recommend:create`          | invoke | `{ purpose, language?, contextLength?, limit?, hardware? }` | RecommendationResponse                                       |
| `recommend:explain`         | invoke | `{ recommendationId }`                                      | ExplanationResponse                                          |
| `recommend:explain:chunk`   | event  | —                                                           | `{ recommendationId, text }`                                 |
| `recommend:explain:cancel`  | invoke | `{ recommendationId }`                                      | `null`                                                       |
| `recommend:decide`          | invoke | `{ recommendationId, runId }`                               | DecisionResponse                                             |
| `gemini:status`             | invoke | —                                                           | `{ configured, encryptionAvailable }`                        |
| `gemini:setKey`             | invoke | `{ apiKey }`                                                | `null`                                                       |
| `gemini:clearKey`           | invoke | —                                                           | `null`                                                       |
| `settings:get`              | invoke | `{ key }`                                                   | `{ key, value }` (없으면 `value: null`)                      |
| `settings:set`              | invoke | `{ key, value }` (`value: null`이면 기본값으로 되돌림)      | `null`                                                       |
| `ollama:status`             | invoke | —                                                           | `{ installed, running, version? }`                           |
| `ollama:openDownload`       | invoke | —                                                           | `null`                                                       |
| `test:run`                  | invoke | `{ modelTags, purpose, itemCount? }`                        | `{ runId }`                                                  |
| `test:run:progress`         | event  | —                                                           | `{ runId, ollamaTag, done, total }`                          |
| `test:run:cancel`           | invoke | `{ runId }`                                                 | `null`                                                       |
| `test:getResult`            | invoke | `{ runId }`                                                 | TestRunResult                                                |
| `test:listRuns`             | invoke | —                                                           | `{ items: TestRunResult[] }`                                 |
| `leaderboard:fetch`         | invoke | —                                                           | `Snapshot` 또는 `{ created: false }`                         |
| `leaderboard:listSnapshots` | invoke | —                                                           | `{ items: Snapshot[] }`                                      |
| `leaderboard:diff`          | invoke | `{ from?, to? }`                                            | LeaderboardDiffResponse                                      |
| `installed:scan`            | invoke | —                                                           | `{ items: InstalledModel[] }`                                |
| `installed:list`            | invoke | —                                                           | `{ items: InstalledModel[] }`                                |
| `installed:selectFile`      | invoke | —                                                           | `{ filePath }` 또는 `null`(취소)                             |
| `installed:create`          | invoke | `{ modelId, quantization, revisionSha?, filePath }`         | InstalledModel                                               |
| `installed:checkUpdate`     | invoke | `{ installedId }`                                           | UpdateCheckResponse                                          |
| `installed:pull`            | invoke | `{ ollamaTag }`                                             | `{ jobId }`                                                  |
| `installed:pull:progress`   | event  | —                                                           | `{ jobId, ollamaTag, completedBytes?, totalBytes?, status }` |
| `installed:pull:cancel`     | invoke | `{ jobId }`                                                 | `null`                                                       |

**설정 채널** (`settings:get`·`settings:set`)

- 앱 설정을 `user.db`의 `settings`에 읽고 쓴다. **허용 목록에 있는 키만** 받고, 값은 키마다 정한 형식으로 검증한다. 목록에 없는 키·형식이 다른 값은 `VALIDATION_ERROR`.
- 비밀 값은 이 채널로 다루지 않는다. Gemini 키(`geminiApiKey`)는 허용 목록에 없으며 `gemini:*`(F1-9)로만 다룬다.
- 설정을 추가할 때는 아래 표에 먼저 적는다.

| 키             | 값 형식                               | 기본값(null일 때)           | 쓰는 기능 |
| -------------- | ------------------------------------- | --------------------------- | --------- |
| `explainModel` | Ollama 태그 문자열(1~200자) 또는 null | 설치된 모델 중 가장 작은 것 | F1-4      |

**렌더러에서 부르는 모양** (preload가 `contextBridge.exposeInMainWorld('fitlm', …)`로 노출)

```ts
const res = await window.fitlm.test.run({
  modelTags: ['qwen2.5:7b', 'llama3.1:8b'],
  purpose: 'coding',
});
if (!res.ok) return showError(res.code);
const off = window.fitlm.test.onRunProgress((p) => setProgress(p));
```

## 9. 데이터 모델과 에러 코드

저장소는 두 가지로 나눈다. 팀이 관리하는 **기준 데이터는 JSON 파일**로 앱에 묶어 읽기 전용으로 배포하고, **사용자 데이터는 SQLite(`user.db`)**로 각자 PC에만 저장한다. 기준 데이터는 앱 업데이트 때 새 값으로 바뀐다. 이렇게 나눈 이유와 테이블 DDL·마이그레이션 규칙은 [`docs/db-schema.md`](db-schema.md)에 있다.

| DB                           | 위치                                             | 테이블                                                                                                                                                                                                      | 갱신 방법                                                                 |
| ---------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 기준 데이터 JSON (읽기 전용) | `src/main/seed/*.json` (Vite가 Main 번들에 포함) | `models.json`(양자화 목록 `variants` 포함), `test-items.json`, `gpus.json`(F3에서 추가)                                                                                                                     | 팀이 PR로 수정(`models.json`은 `npm run seed:models`로 생성) 후 앱 재배포 |
| `user.db`                    | `app.getPath('userData')`                        | `hardware_profile`, `recommendations`, `recommendation_candidates`, `recommendation_decisions`, `test_runs`, `test_results`, `leaderboard_snapshots`, `leaderboard_entries`, `installed_models`, `settings` | 앱이 실행 중 기록                                                         |

**웹 버전 대비 추가·변경**

| 엔티티                    | 필드                                                          | 변경      | 이유                                           |
| ------------------------- | ------------------------------------------------------------- | --------- | ---------------------------------------------- |
| models                    | `numLayers`, `numKvHeads`, `headDim`                          | 추가      | KV 캐시 계산(F3-4)                             |
| test_items                | `id`, `purpose`, `benchmark`, `question`, `choices`, `answer` | 신규      | 모델 테스트(F1-6)                              |
| test_runs, test_results   | 실행 단위·문항 단위 결과                                      | 신규      | 테스트 결과 조회(F1-7)                         |
| HardwareProfile           | `gpus[]`, `cpuModel`, `os`                                    | 추가      | 정확한 사양 조회                               |
| HardwareProfile           | `ramIsLowerBound`                                             | 삭제      | 브라우저 8GB 제한이 없음                       |
| HardwareProfile           | `confidence`                                                  | 값 변경   | `detected` / `partial` / `manual`              |
| InstalledModel            | `ollamaTag`, `source`, `sizeBytes`, `filePath`, `removedAt`   | 추가      | 자동 감지(F4-1)                                |
| InstalledModel            | `modelId`                                                     | null 허용 | 번들 DB에 없는 로컬 설치 모델                  |
| GpuInfo                   | `id`                                                          | null 허용 | 번들 DB에 없는 감지 GPU                        |
| 용량·대역폭 필드          | `*Bytes`, `bandwidthBytesPerSec`                              | 단위 변경 | 정수 바이트 통일(표시는 렌더러 처리)           |
| ScoreEntry, ScoreChange   | `modelId`                                                     | null 허용 | 번들 DB에 없는 리더보드 모델                   |
| recommendations           | `source`, `fallbackReason`, `summary`                         | 추가      | Gemini 추천·대체 기록(F1-3, 마이그레이션 0002) |
| recommendation_candidates | `reason`                                                      | 추가      | Gemini가 준 후보별 이유(F1-3)                  |
| recommendation_decisions  | 추천·실행별 최종 결정                                         | 신규      | 테스트 결과로 최종 결정(F1-8)                  |
| settings                  | `geminiApiKey`(safeStorage 암호문)                            | 추가      | 사용자 Gemini 키(F1-9)                         |

**에러 코드** (`IpcResult.code`)

| 코드                         | 상황                                           | 화면 처리                                            |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------------------- |
| `VALIDATION_ERROR`           | 요청 값 형식 오류                              | 개발 중에만 보이는 오류                              |
| `MODEL_NOT_FOUND`            | 없는 `modelId`                                 | 목록으로 돌아감                                      |
| `GPU_NOT_FOUND`              | 없는 `gpuId`                                   | GPU 목록 새로고침 후 다시 선택                       |
| `RECOMMENDATION_NOT_FOUND`   | 없는 `recommendationId`                        | 다시 추천                                            |
| `TEST_MODEL_NOT_INSTALLED`   | 테스트할 모델이 Ollama에 없음                  | 설치(F4-4) 버튼 표시                                 |
| `TEST_RUN_NOT_FOUND`         | 없는 `runId`                                   | 실행 목록 새로고침                                   |
| `TEST_RUN_IN_PROGRESS`       | 다른 테스트가 이미 실행 중                     | 실행 중인 테스트로 이동하거나 취소 후 재시도         |
| `GEMINI_KEY_INVALID`         | Gemini가 입력한 키를 거부                      | 키 다시 입력 안내                                    |
| `SECURE_STORAGE_UNAVAILABLE` | OS 보안 저장소를 쓸 수 없어 키를 저장하지 못함 | 키 저장 불가 안내(규칙 기반 추천은 계속 사용)        |
| `SNAPSHOT_NOT_FOUND`         | 없는 스냅샷 id                                 | 스냅샷 다시 선택                                     |
| `INSTALLED_NOT_FOUND`        | 없거나 삭제된 `installedId`                    | 목록 새로고침                                        |
| `FILE_NOT_FOUND`             | 없는 파일 경로·접근 불가                       | 파일 경로 다시 선택 안내                             |
| `HARDWARE_DETECT_FAILED`     | 사양 조회 실패                                 | GPU 직접 선택 화면                                   |
| `OLLAMA_UNAVAILABLE`         | Ollama 미실행·미설치                           | 설치·실행 안내                                       |
| `OLLAMA_TIMEOUT`             | Ollama 30초 무응답                             | 설명은 템플릿으로 대체, 테스트는 해당 문항 실패 처리 |
| `NETWORK_UNAVAILABLE`        | 외부 요청 실패                                 | "오프라인" 표시, 재시도 버튼                         |
| `UPSTREAM_RATE_LIMITED`      | 외부 API 한도 초과                             | 잠시 후 재시도 안내                                  |
| `DISK_SPACE_INSUFFICIENT`    | 디스크 부족                                    | 필요 용량 표시                                       |
| `INTERNAL_ERROR`             | 그 외                                          | 로그 파일 경로 안내                                  |

## 10. 비기능 요구사항

| 항목          | 요구사항                                                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 보안          | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. 렌더러는 `window.fitlm` 외에 Node API를 쓰지 않는다. 외부 URL은 `shell.openExternal`로만 연다                    |
| 개발 도구     | 현재 `main.ts`는 DevTools를 항상 연다. 패키징 빌드(`app.isPackaged`)에서는 열지 않도록 바꾼다                                                                                         |
| 오프라인      | F1-1~F1-8, F3 전체는 네트워크 없이 동작한다(테스트 문항도 번들). F1-3·F1-8은 오프라인이면 Gemini 대신 규칙으로 대체한다. 네트워크가 꼭 필요한 기능은 F1-9 키 확인, F2-1, F4-3, F4-4다 |
| 개인정보      | Gemini에는 5장 "보내는 정보" 목록만 보낸다. 키 저장을 동의로 보고, 설정 화면에 보내는 정보를 표시한다. 키를 지우면 즉시 보내지 않는다                                                 |
| 비밀 값       | Gemini 키는 앱·저장소에 넣지 않는다. 사용자 키는 `safeStorage`로 암호화해 보관하고 렌더러·로그로 내보내지 않는다                                                                      |
| 응답성        | 네트워크·Ollama 호출은 모두 비동기로 처리해 Main 프로세스를 막지 않는다. 긴 작업(사양 감지, 테스트, 모델 받기)은 진행률을 보여 준다                                                   |
| 동시 실행     | 테스트는 한 번에 하나만 돌린다. 두 모델을 동시에 올리면 메모리가 부족하고 속도 측정도 섞이므로 모델은 순서대로 실행한다                                                               |
| SQLite        | Node 내장 `node:sqlite`를 사용한다                                                                                                                                                    |
| 크로스 플랫폼 | `nvidia-smi`는 NVIDIA에서만 동작한다. AMD·Intel·Apple Silicon은 `systeminformation` 값만 쓰고, 3개 OS에서 각각 감지 결과를 확인한다                                                   |
| 로그          | Main 프로세스 오류는 `userData/logs`에 파일로 남긴다                                                                                                                                  |
| 배포          | Electron Forge `make`로 Windows(Squirrel), macOS(ZIP), Linux(deb, rpm)를 만든다                                                                                                       |

## 11. 미결 사항

구현 중 아래 항목에 걸리면 임의로 정하지 말고 사람에게 묻는다.

- [x] 리더보드 데이터 출처 결정 → LMArena (6장). LMArena는 투표 기반이라 벤치마크 문항이 없으므로 F1-6 테스트 문항 출처는 아래 항목에서 따로 정한다
- [ ] 모델 테스트 문항 10개를 어느 벤치마크에서, 어떤 기준으로 고를지
- [ ] availableBytes 계산 비율 확정 (unified 0.75, cpu_only 0.7은 가정)
- [x] 추천 점수(`score`) 규칙 확정 → 추천 순위는 Gemini가 정한다(F1-3). 대체 규칙은 판정 → LMArena 점수 → `paramsB` 순
- [x] Gemini 기본 모델 → `gemini-3.8-flash`(5장). 요금·요청 한도는 사용자 키 기준이라 앱에서 관리하지 않고, 한도 초과는 `RATE_LIMITED`로 규칙 대체
- [ ] 설정 화면의 "보내는 정보" 안내 문구 (프론트엔드)
- [ ] Ollama 설치 모델의 업데이트 확인 방식 검증 (레지스트리 manifest 비교)
- [ ] 작업 유형별 모델 자동 전환을 이번 범위에 넣을지
- [ ] 웹 버전 FastAPI 코드 처리: TS로 옮길지, 앱에서 Python 프로세스로 함께 띄울지
- [x] 주요 엔티티 ID 타입 통일 → 기준 데이터(modelId, gpuId, 문항 id)는 문자열 slug, 사용자 기록(recommendationId, runId, snapshotId, installedId)은 정수 자동 증가([`docs/db-schema.md`](db-schema.md) 3장)
