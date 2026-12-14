# FitLLM 기능명세서 (데스크탑 앱)

> 기능 개발 시 기준 문서입니다. 브랜치 이름·커밋·PR에는 이 문서의 기능 ID(`F1-3` 등)를 씁니다.
> 이 문서와 코드가 다르거나 문서에 없는 채널·에러 코드·테이블이 필요하면, 구현 전에 사람에게 알리고 이 문서를 먼저 고칩니다.
> 기준일: 2026-12-03 (챗봇 흐름·대시보드 반영)

## 1. 개요

FitLLM은 사용자가 풀고 싶은 문제를 **Gemini와 상담하는 챗봇**으로 시작해, 내 PC에서 실행 가능한 로컬 LLM을 추천받고, 후보 2개를 설치해 직접 비교한 뒤 더 나은 모델 하나로 그 문제를 해결하게 돕는 Electron 데스크탑 앱이다. 로컬 모델이 내 PC 자원을 얼마나 쓰는지는 대시보드로 확인한다. 별도 백엔드 서버 없이 Main 프로세스가 백엔드 역할을 맡는다.

**한 문제를 푸는 흐름** (2026-12-03 결정, 8장 F5 챗봇이 이 흐름을 묶는다)

```
① 상담   사용자 ↔ Gemini 대화로 문제·목적·언어·문맥 길이 파악           (F5-2)
② 추천   앱이 내 PC에서 돌아가는 후보를 추리고 Gemini가 순위·이유 제시    (F1-3)
③ 비교   후보 2개 설치 → 같은 테스트로 비교 → 하나 결정 → 나머지 삭제     (F4-4, F1-6~F1-8, F4-5)
④ 해결   고른 로컬 모델과 같은 대화에서 이어서 문제 해결                   (F5-4)
```

추천과 최종 선택은 **Gemini API**가 맡는다(2026-12-03 결정). Gemini 키는 사용자가 직접 입력하며, 키가 없거나 오프라인이면 ① 상담 대신 추천 마법사(목적 → 언어 → 문맥 길이 선택)로 시작하고 ②·③은 앱 안의 규칙으로 대체한다(5장 "Gemini 연동"). ④ 해결은 로컬 모델만 쓰므로 키 없이도 동작한다.

**참고한 서비스**: DidimLLMOps(서버형 LLMOps 플랫폼)의 통합 대시보드, 모델 비교 플레이그라운드, A/B 평가 화면, 추론 기록(trace), 모델 허브(모델 카드), 배포 설정(실행 옵션), 배포 로그(Ollama 로그), 평가 지표(항목별 채점·레이더 차트), 데이터셋 관리(테스트 문항 세트)를 개인 PC 한 대 규모로 줄여 가져온다. 파인튜닝·학습 데이터 관리·서버 배포·다중 서버 관리는 가져오지 않는다(범위 표 참고).

**데스크탑으로 바꾸는 이유**

- 브라우저는 GPU를 WebGL 문자열로 추측하고 RAM을 최대 8GB까지만 알려 준다. 데스크탑은 GPU·VRAM·RAM·CPU를 정확히 조회할 수 있다.
- Ollama(`localhost:11434`)에 직접 접근해 모델 설치 감지, 설치, 테스트 실행까지 앱 안에서 할 수 있다.
- 기능이 모두 개인 PC 단위라 중앙 서버·로그인이 필요 없다.

**범위**

| 구분        | 내용                                                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 필수        | 기능 5 챗봇, 기능 1 모델 추천(모델 테스트 포함), 기능 3 PC 사양 분석, 기능 6 대시보드, 기능 4 중 모델 설치·삭제(F4-4·F4-5), 기능 2 리더보드 변경 관리 |
| 선택        | 기능 4 나머지(자동 감지·수동 등록·새 버전 확인), 비교 플레이그라운드(F1-10)                                                                           |
| 1차 제외    | 작업 유형별 모델 자동 전환(여러 모델을 설치해 두고 작업마다 바꿔 쓰기). 1차는 "비교 후 하나 선택"만 한다                                              |
| 제외        | 로그인, 기기 간 동기화, 사용자 간 데이터 공유, 코드 서명·자동 업데이트, 파인튜닝, 학습 데이터 관리, 서버 배포·배포 로그, 다중 서버 관리               |
| 대상 OS     | Windows, macOS, Linux                                                                                                                                 |
| 대상 사용자 | 로컬 LLM으로 에이전트를 만드는 개발자                                                                                                                 |

**설치 개수 제한 (MVP)**: 비교 단계에서 한 번에 설치하는 후보는 **최대 2개**다. 설치 없이 내 PC에서 테스트하는 방법은 없다(모델 파일을 받아야 실행할 수 있다). 클라우드에서 대신 돌리면 내 PC의 속도·메모리를 잴 수 없으므로 쓰지 않는다.

## 2. 아키텍처

웹 버전의 `React ↔ FastAPI` 구조가 `React(Renderer) ↔ IPC ↔ Node.js(Main)`으로 바뀐다. FastAPI 엔드포인트 하나가 Main의 IPC 핸들러 하나에 대응한다.

```
┌──────────────────────────────────────────────────────────────┐
│ Renderer · React 19 화면                                       │
│ 챗봇(상담·비교·해결) · 대시보드 · 추천 마법사(키 없을 때)          │
│ 리더보드 · 설치 모델 · 설정                                     │
└──────────────────────────────────────────────────────────────┘
              ↕ window.fitlm.*() 호출 → IpcResult<T> 응답
┌──────────────────────────────────────────────────────────────┐
│ Preload · contextBridge (타입은 src/shared/ipc.ts에서 공유)       │
└──────────────────────────────────────────────────────────────┘
              ↕ ipcRenderer.invoke ↔ ipcMain.handle, 진행률은 이벤트 push
┌──────────────────────────────────────────────────────────────┐
│ Main 프로세스 · Node.js (백엔드 역할)                            │
│ hardware(F3) · recommend·test(F1) · leaderboard(F2) · installed(F4) │
│ chat(F5) · dashboard(F6)                                        │
└──────────────────────────────────────────────────────────────┘
              ↓ 로컬 자원과 네트워크는 Main만 접근
 seed/*.json  user.db       Ollama            OS 사양              외부 API
 (기준 데이터, (userData,    (localhost:11434)  (systeminformation,  (Hugging Face Hub,
  번들·읽기)   기록·결과)                       nvidia-smi)          LMArena 리더보드,
                                                                     Gemini API)
```

**폴더 구조**

| 경로                     | 역할                                                                             |
| ------------------------ | -------------------------------------------------------------------------------- |
| `src/shared/ipc.ts`      | 채널 이름, 요청·응답 타입, `IpcResult<T>`                                        |
| `src/preload/preload.ts` | `contextBridge`로 `window.fitlm` 노출                                            |
| `src/main/ipc/`          | 도메인별 `ipcMain.handle` 등록 (입력 검증 → 서비스 호출 → `IpcResult` 변환)      |
| `src/main/services/`     | hardware, recommend, test, leaderboard, installed, chat, dashboard 비즈니스 로직 |
| `src/main/adapters/`     | Ollama·HF Hub 클라이언트, 리더보드 출처 어댑터, 사양 조회                        |
| `src/main/db/`           | `user.db`(SQLite) 연결·마이그레이션·저장소                                       |
| `src/main/seed/`         | 기준 데이터 JSON(`models.json`·`test-items.json`)과 로더·검증                    |
| `src/renderer/`          | React 화면, `window.fitlm` 호출 훅                                               |

서비스 계층은 Electron API를 모르게 두어 IPC 없이 단위 테스트할 수 있게 한다.

## 3. 기능 목록

기능은 6개, 세부 기능은 35개다. 개발 순서는 의존 관계에 따라 F3 → F1 → F4-4·F4-5 → F5 → F6 → F2 → F4 나머지를 권장한다(F1이 F3의 하드웨어 정보를, F5가 F1·F4의 결과를 입력으로 쓴다). 취소(`:cancel`)와 푸시 이벤트 채널은 10장 표에 함께 정리한다.

2026-12-03 추가(2차): DidimLLMOps 화면을 참고해 F1-11 모델 카드, F1-12 테스트 문항 세트, F4-6 모델 실행 설정, F5-6 답 잘림 안내, F6-4 Ollama 로그 보기를 더하고, F1-6 맞춤 테스트 채점을 항목별 점수로 바꿨다.

2026-12-03 변경: F5 챗봇·F6 대시보드·F1-10 비교 플레이그라운드·F4-5 모델 삭제를 추가하고, F4-4를 필수로 올렸다. F1-6 테스트는 "맞춤 테스트(Gemini 출제·채점)"와 "기본 테스트(벤치마크 문항)" 두 방식을 앱이 자동으로 고른다. 이미 구현 중인 기능의 ID·채널은 바꾸지 않고, 필드와 채널을 더하는 방식으로 고쳤다.

**발표(2026-12-08) 일정**: 시연 흐름 "상담 → 비교 → 해결"에 필요한 기능만 발표 전에 만들고, 이 흐름이 의존하지 않는 기능은 발표 뒤로 미룬다. 우선순위(필수·선택)는 바꾸지 않고 만드는 시점만 정한다.

- `발표 전`: 시연 흐름에 꼭 필요하다. 화면(챗봇·추천 카드·진행률·A/B 비교 표)도 여기에 포함된다.
- `여유 시`: 시연 흐름과 독립이라 다른 작업을 막지 않는다. 발표 전 작업이 끝나면 대시보드 게이지(F6-1·F6-2) → 모델 삭제(F4-5) → 리더보드 탭(F2-2·F2-3) 순으로 붙인다.
- `발표 후`: 다른 기능이 의존하지 않아 빼도 흐름이 끊기지 않는다. 2차 추가분 스키마([`docs/db-schema.md`](db-schema.md) 6.9)도 발표 후에 기능마다 자기 마이그레이션으로 추가한다.
- 기능 안에서도 일부는 발표 후로 미룬다: F1-6은 기본 테스트(문항 10개, 목적 1~2개)를 먼저 하고 맞춤 테스트는 그다음, 항목별 채점(`criteria`)과 F1-7 레이더 차트는 발표 후. 키가 없을 때의 추천 마법사 화면(5장)도 발표 후(규칙 대체 백엔드는 이미 있다). F1-3의 "후보 넓히기"(Hugging Face에서 후보 추가)도 발표 후이고, 발표는 `models.json` 후보로 한다.
- F1-11·F4-6·F5-6·F6-3·F6-4는 우선순위가 필수지만 발표 후로 표시했다. 팀 합의가 필요하다.

| ID    | 세부 기능                                                   | 우선순위 | 발표(12/8) | IPC 채널                                                                             | 웹 버전 대응                             |
| ----- | ----------------------------------------------------------- | -------- | ---------- | ------------------------------------------------------------------------------------ | ---------------------------------------- |
| F3-1  | PC 사양 자동 감지                                           | 필수     | 발표 전    | `hardware:detect`                                                                    | `POST /hardware/resolve` (대체)          |
| F3-2  | GPU 직접 선택 (감지 실패·보정용)                            | 필수     | 발표 전    | `gpus:list`                                                                          | `GET /gpus`                              |
| F3-3  | 하드웨어 수동 보정 저장                                     | 필수     | 발표 전    | `hardware:saveOverride`                                                              | 신규                                     |
| F3-4  | 양자화·문맥 길이별 실행 가능 판정                           | 필수     | 발표 전    | `compat:estimate`                                                                    | `POST /compatibility`                    |
| F1-1  | 모델 목록 조회·필터                                         | 필수     | 발표 전    | `models:list`                                                                        | `GET /models`                            |
| F1-2  | 모델 상세·양자화 목록                                       | 필수     | 발표 전    | `models:get`                                                                         | `GET /models/{id}`                       |
| F1-3  | Gemini 후보 추천 (규칙 기반 대체)                           | 필수     | 발표 전    | `recommend:create`                                                                   | `POST /recommendations`                  |
| F1-4  | 추천 이유 (Gemini 요약·Ollama 대체)                         | 필수     | 발표 전    | `recommend:explain`, `settings:get`, `settings:set`                                  | `POST /recommendations/{id}/explanation` |
| F1-5  | Ollama 연결 상태 확인                                       | 필수     | 발표 전    | `ollama:status`, `ollama:openDownload`                                               | 신규                                     |
| F1-6  | 모델 테스트 실행 (맞춤·기본 자동 선택)                      | 필수     | 발표 전    | `test:run`                                                                           | 신규                                     |
| F1-7  | 테스트 결과 조회·모델 간 비교                               | 필수     | 발표 전    | `test:getResult`, `test:listRuns`                                                    | 신규                                     |
| F1-8  | 테스트 결과로 최종 모델 결정 (Gemini)                       | 필수     | 발표 전    | `recommend:decide`                                                                   | 신규                                     |
| F1-9  | Gemini API 키 설정                                          | 필수     | 발표 전    | `gemini:status`, `gemini:setKey`, `gemini:clearKey`                                  | 신규                                     |
| F1-10 | 비교 플레이그라운드 (같은 질문을 두 모델에)                 | 선택     | 발표 후    | `compare:send`, `compare:send:cancel`                                                | 신규                                     |
| F1-11 | 모델 카드 (README·구성 정보)                                | 필수     | 발표 후    | `models:getCard`                                                                     | 신규                                     |
| F1-12 | 테스트 문항 세트 저장·재사용 (리더보드 새 모델과 다시 비교) | 선택     | 미래 확장  | `testSets:save`, `testSets:list`, `testSets:delete`, `testSets:suggest`              | 신규                                     |
| F2-1  | 리더보드 스냅샷 수집                                        | 필수     | 발표 전    | `leaderboard:fetch`                                                                  | 신규 (웹은 서버 배치)                    |
| F2-2  | 스냅샷 목록                                                 | 필수     | 여유 시    | `leaderboard:listSnapshots`                                                          | `GET /leaderboards/snapshots`            |
| F2-3  | 두 스냅샷 비교                                              | 필수     | 여유 시    | `leaderboard:diff`                                                                   | `GET /leaderboards/diff`                 |
| F4-1  | 설치 모델 자동 감지                                         | 선택     | 발표 전    | `installed:scan`                                                                     | 신규 (웹은 수동 등록)                    |
| F4-2  | 설치 기록 목록·수동 등록                                    | 선택     | 발표 후    | `installed:list`, `installed:selectFile`, `installed:create`, `installed:unregister` | `GET`·`POST /installed-models`           |
| F4-3  | 새 버전 확인                                                | 선택     | 발표 후    | `installed:checkUpdate`                                                              | `GET /installed-models/{id}/updates`     |
| F4-4  | 모델 설치 (`ollama pull`, 진행률)                           | **필수** | 발표 전    | `installed:pull`                                                                     | 신규                                     |
| F4-5  | 모델 삭제 (비교 후 남은 후보 정리)                          | 필수     | 여유 시    | `installed:remove`                                                                   | 신규                                     |
| F4-6  | 모델 실행 설정 (문맥 길이)                                  | 필수     | 발표 후    | `modelSettings:get`, `modelSettings:set`                                             | 신규                                     |
| F5-1  | 대화 세션 만들기·목록·삭제                                  | 필수     | 발표 전    | `chat:createSession`, `chat:listSessions`, `chat:getSession`, `chat:deleteSession`   | 신규                                     |
| F5-2  | Gemini 상담 대화                                            | 필수     | 발표 전    | `chat:send`                                                                          | 신규                                     |
| F5-3  | 상담 내용으로 추천 받기·비교                                | 필수     | 발표 전    | `chat:recommend`, `chat:startCompare`                                                | 신규                                     |
| F5-4  | 고른 로컬 모델로 이어서 해결 대화                           | 필수     | 발표 전    | `chat:startSolve`, `chat:send`                                                       | 신규                                     |
| F5-5  | 메시지별 추론 기록 (토큰·지연 시간)                         | 필수     | 발표 전    | `chat:getSession`                                                                    | 신규                                     |
| F5-6  | 답 잘림 안내 (길이 제한으로 끊긴 답)                        | 필수     | 발표 후    | `chat:send` (화면 안내)                                                              | 신규                                     |
| F6-1  | 실시간 자원 모니터링 (CPU·RAM·GPU)                          | 필수     | 여유 시    | `dashboard:start`, `dashboard:stop`                                                  | 신규                                     |
| F6-2  | 실행 중인 모델과 GPU/CPU 분배                               | 필수     | 여유 시    | `dashboard:start`(같은 이벤트), `ollama:unload`                                      | 신규                                     |
| F6-3  | 추론 사용량 통계                                            | 필수     | 발표 후    | `dashboard:usage`                                                                    | 신규                                     |
| F6-4  | Ollama 로그 보기                                            | 필수     | 발표 후    | `ollama:logs`                                                                        | 신규                                     |

## 4. 기능 3 · PC 사양 분석

앱을 켜면 Main 프로세스가 사양을 직접 읽어 "모델이 쓸 수 있는 메모리(`availableBytes`)"를 정한다. 이 값이 추천(F1)과 실행 판정(F3-4)의 기준이다.

### F3-1 PC 사양 자동 감지

- **트리거**: 앱 시작(매번, 백그라운드), 설정 화면의 "다시 감지" 버튼. 둘 다 하드웨어 정보 수집에 동의했을 때만 감지한다.
- **수집 동의**: 감지 전에 동의서(수집 항목·수집 방법·이용 목적·보관·외부 전송·거부 시 동작)를 보여 주고 동의를 받는다. 동의 여부는 `settings`의 `hardwareConsent`(boolean, 없으면 아직 묻지 않음)에 두고 `hardware:getConsent`·`hardware:setConsent`로만 읽고 쓴다.
  - 묻는 곳: 첫 실행 온보딩 1단계. 이미 온보딩을 마쳤는데 답하지 않은 사용자(이전 버전)에게는 본 화면 전에 동의 화면을 한 번 띄운다.
  - 동의하지 않으면 자동 감지(시스템 정보·`nvidia-smi`·Metal 조회)를 하지 않는다. 새 감지가 필요한 `hardware:detect`와 `hardware:saveOverride(null)`은 `HARDWARE_CONSENT_REQUIRED`다. 수동 보정(F3-3)은 그대로 쓸 수 있고, 저장된 프로필이 없으면 OS·CPU·RAM을 OS 기본 조회값으로 채운다.
  - 철회(설정 > 내 PC)하면 `hardware_profile` 행(감지·보정 값 모두)을 지우고 기다리던 백그라운드 재감지를 버린다. 진행 중이던 감지 결과도 저장하지 않는다.
- **처리**: `systeminformation` 패키지로 GPU(`graphics()`), RAM(`mem()`), CPU(`cpu()`)를 조회한다. NVIDIA는 `nvidia-smi`가 있으면 VRAM을 보조로 확인한다. Apple Silicon은 macOS 내장 `osascript`(JXA)로 Metal 기본 장치의 권장 작업 메모리 상한(`recommendedMaxWorkingSetSize`)을, `sysctl`로 `iogpu.wired_limit_mb`를 읽는다.
- **memoryType 판정**
  - `unified`: Apple Silicon(arm64 macOS)
  - `dedicated`: VRAM이 확인된 외장 GPU가 있음
  - `cpu_only`: 외장 GPU가 없거나 VRAM을 확인하지 못함
- **availableBytes 계산** (정수 바이트 내림). 지금 비어 있는 메모리가 아니라 이 PC에서 쓸 수 있는 정적인 총량이다. 적재 때의 여유는 Ollama가 따로 본다.
  - `dedicated`: 가장 큰 GPU의 VRAM
  - `unified`: Metal 권장 상한. 못 읽으면 `iogpu.wired_limit_mb`(0이 아닐 때), 둘 다 없으면 전체 RAM × 0.75. 어느 값이든 RAM을 넘지 않는다. Metal 상한은 Ollama가 Apple Silicon에서 GPU 총량으로 쓰는 값이고, RAM 대비 비율이 기기와 macOS 버전에 따라 달라 고정 비율보다 정확하다.
  - `cpu_only`: 전체 RAM × 0.7
- **결과 저장**: `user.db`의 `hardware_profile`에 저장한다. 다음 실행부터는 저장본을 먼저 쓰고, 시작 때 백그라운드로 다시 감지한다.
  - 결과가 저장본과 같으면 그대로 둔다. 다르면 바로 저장하지 않고 60초 뒤 한 번 더 감지해, 두 결과가 같을 때만 저장한다. 일시적인 조회 실패(GPU를 못 읽음, `nvidia-smi` 실패로 VRAM 출처가 바뀜)는 두 번 똑같이 나오지 않기 때문이다. 다르면 저장본을 두고 경고 로그만 남긴다.
  - 조회가 실패하거나 시간 안에 끝나지 않으면 저장본을 둔다. 수동 보정(F3-3)은 어느 경우에도 유지한다.
  - "다시 감지" 버튼과 보정 해제는 한 번 감지해 바로 저장한다. 그때 기다리던 백그라운드 확인은 버린다.
  - 감지가 끝났다는 화면 이벤트는 없다. 화면은 다시 열 때 새 값을 받는다.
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
- **KV 캐시 (`kvCacheBytes`)**: `2 × 레이어 수 × 문맥 길이 × KV 헤드 수 × 헤드 차원 × 2` 바이트(FP16, 단일 요청 `parallel=1`, 표준 어텐션 기준). 모델 메타데이터에 세 값이 필요하다(11장).
- **런타임 오버헤드 (`overheadBytes`)**: `512 MiB (536,870,912바이트) + ⌈fileSizeBytes × 0.05⌉` (밀집 모델 기준 런타임 고정 컨텍스트 + 연산 버퍼 근사, MoE·MLA는 오차 가능)
- **판정**: 반올림 전 원시 사용률(`requiredBytes / availableBytes × 100`) 기준 85% 이하 `ok`, 85~100% `tight`, 100% 초과 `no`. 출력 `usagePct`는 소수 첫째 자리까지 반올림한다.
- **예상 속도**: `bandwidthBytesPerSec ÷ fileSizeBytes` (토큰/초, 밀집 모델 단일 요청 이론 상한 근사, 소수 첫째 자리 반올림). 대역폭을 모르면 `null`
- **출력**: `CompatibilityResponse` — `modelId`, `model`, `availableBytes`, `estimates[]`(`quantization`, `contextLength`, `requiredBytes`, `usagePct`, `status`, `estTokensPerSec`)

**화면**: 첫 실행 온보딩(감지 결과 카드 + "맞아요 / 고칠게요"), 설정 > 내 PC, 모델 상세의 양자화×문맥 길이 판정 표. 용량은 렌더러에서 `GiB(1024³)` 기준으로 변환해 표시하며, `tight` 구간은 OS·런타임 점유로 일부 레이어가 CPU로 넘어갈 수 있음을, 예상 속도는 이론 상한임을 함께 안내한다.

**예외**: 감지 중 오류가 나도 앱은 멈추지 않는다. `HARDWARE_DETECT_FAILED`를 돌려주고 F3-2 직접 선택 화면으로 보낸다.

## 5. 기능 1 · 모델 추천

내 PC에서 실행 가능한 후보를 앱이 먼저 추리고, **Gemini가 그중에서 추천**한다(F1-3). 추천 모델을 내 PC에서 직접 테스트하고(F1-6·F1-7), **테스트 결과를 Gemini에 다시 보내 어떤 모델을 쓸지 정한다**(F1-8). Gemini를 쓸 수 없으면 같은 자리에서 앱 안의 규칙으로 대체해 흐름이 끊기지 않게 한다.

```
목적·언어·문맥 길이 + 내 PC 사양      … 챗봇 상담(F5-3)이 채우고, 키가 없으면 추천 마법사가 채운다
  → [앱] F3-4로 실행 가능한 후보 추림 (models.json. Hugging Face 후보 넓히기(F1-3)는 미래 확장으로 꺼 둠)
  → [Gemini] 후보 중 추천 순위·이유          … 실패 시 규칙: LMArena 점수 순
  → [앱] 후보 2개 설치 (F4-4)
  → [앱] 추천 모델 로컬 테스트 (F1-6)        … 키가 있으면 맞춤 테스트, 없으면 기본 테스트
  → [Gemini] 테스트 결과로 최종 모델 결정     … 실패 시 규칙: 점수 → 속도 순
  → [앱] 고르지 않은 후보 삭제 (F4-5, 사용자 확인)
```

이 장의 기능은 챗봇(8장 F5)이 순서대로 호출한다. 키가 없을 때는 같은 기능을 추천 마법사 화면에서 직접 호출한다.

### Gemini 연동 (F1-3·F1-4·F1-6·F1-8·F1-9·F5-2·F5-3 공통)

- **API 키**: 사용자가 설정 화면에서 직접 입력한다(F1-9). 앱에 키를 내장하지 않고 팀 중계 서버도 두지 않는다. Main이 Electron `safeStorage`로 암호화해 `user.db`의 `settings`에 보관하고, 키 원문은 렌더러로 돌려주지 않으며 로그에 남기지 않는다. OS 보안 저장소를 쓸 수 없으면(Linux에서 `safeStorage` 백엔드가 `basic_text`인 경우 등) 저장하지 않고 `SECURE_STORAGE_UNAVAILABLE`.
- **호출**: Main이 Gemini **Interactions API**(`POST /v1beta/interactions`)를 직접 호출한다. `generateContent`는 2026-12 기준 레거시 API라 쓰지 않는다. 키는 URL 쿼리가 아니라 `x-goog-api-key` 헤더로 보낸다. 응답은 `response_format`(`type: text`, `mime_type: application/json`, `schema`)으로 구조화 출력을 받고, `steps[]`의 `model_output` 텍스트를 읽는다. 타임아웃 30초(스트리밍 아님, 상담 대화(F5-2)는 60초). 기본 모델은 `gemini-3.5-flash-lite`(코드 상수 `GEMINI_DEFAULT_MODEL`). 2026-12-06 실측에서 3.5·3.7·3.8 flash는 생성에 20~60초가 걸리거나 30초 안에 답하지 못했고, lite는 1~5초에 답해 상담·추천에 충분했다. HTTP 503(요청 몰림)이면 1초, 2초 뒤 두 번까지 다시 보낸다(429는 다시 보내지 않음). 서버의 Retry-After(30초)는 상담 화면 대기가 길어져 따르지 않는다.
- **서버 저장 끄기**: Interactions API는 기본으로 요청·응답을 Google 서버에 저장한다(무료 1일, 유료 55일). PC 사양과 상담 내용을 보내므로 **항상 `store: false`**로 보낸다. 그래서 서버 쪽 대화 상태(이전 interaction id 이어 붙이기)는 쓰지 않고, 상담 대화(F5-2)는 매 턴 앱이 저장한 대화 기록을 함께 보낸다.
- **보내는 정보** (이 목록 밖의 정보는 보내지 않는다)
  - 요청: `purpose`, `language`, `contextLength`
  - 내 PC 요약: `availableBytes`, `memoryType`, `ramBytes`, GPU 이름, `os`. CPU 모델명·사용자 경로·기기 식별자는 보내지 않는다
  - 후보: `modelId`, 모델 이름, `paramsB`, 지원 언어(`languages`, 빈 배열이면 모름), 양자화, `requiredBytes`, `usagePct`, 판정(`ok`/`tight`), LMArena 점수(있을 때). Hugging Face에서 넓힌 후보(F1-3)도 같은 항목만 보낸다
  - F1-8에서만 테스트 요약: 모델별 `correct`·`total`·`accuracyPct`·`avgScore`·`avgLatencyMs`·`avgTokensPerSec`. 문항 원문과 모델 응답 원문은 보내지 않는다
  - **상담 대화(F5-2·F5-3)**: 상담 단계에서 사용자가 쓴 메시지와 Gemini의 답 전체. 사용자가 상담 창에 직접 쓴 내용이므로 그대로 보낸다
  - **맞춤 테스트(F1-6, `mode: custom`)**: 출제 때는 상담에서 만든 문제 요약(`problemSummary`), 채점 때는 Gemini가 낸 문항과 그 문항에 대한 로컬 모델의 응답 원문
  - **보내지 않는 것**: 해결 단계(F5-4)의 대화. 로컬 모델로 넘어간 뒤의 대화는 내 PC 밖으로 나가지 않는다
- **동의**: 키를 저장하는 것을 Gemini 사용 동의로 본다. 설정 화면은 키 입력란 옆에 "보내는 정보"를 보여 주고, 상담 화면 입력창 위에는 "이 단계의 대화는 Gemini로 전송됩니다"를, 해결 단계에서는 "이 대화는 내 PC에서만 처리됩니다"를 표시한다. 키를 지우면(F1-9) 즉시 규칙 기반으로 돌아간다.
- **응답 검증**: Gemini가 고른 `modelId`·`ollamaTag`가 보낸 후보 안에 있는지 확인한다. 후보에 없는 항목은 버리고, 쓸 수 있는 항목이 하나도 없으면 규칙으로 대체한다(`BAD_RESPONSE`).
- **대체(fallback)**: Gemini를 쓰지 못해도 오류로 끝내지 않고 규칙 결과를 돌려준다. 응답의 `source`는 `rule`, `fallbackReason`에 이유를 담아 화면이 안내할 수 있게 한다.

| `fallbackReason` | 상황                                                                            | 화면 처리                                           |
| ---------------- | ------------------------------------------------------------------------------- | --------------------------------------------------- |
| `NO_KEY`         | 키가 저장되어 있지 않음                                                         | "Gemini 키를 넣으면 더 정확한 추천" 안내, 설정 이동 |
| `OFFLINE`        | 연결 실패                                                                       | "오프라인이라 기본 규칙으로 추천"                   |
| `KEY_INVALID`    | Gemini가 키를 거부(HTTP 400·401·403)                                            | 키 다시 입력 안내                                   |
| `RATE_LIMITED`   | 요청 한도·요금 한도 초과(HTTP 429), 요청 몰림(HTTP 503, 두 번 다시 보낸 뒤에도) | 잠시 후 재시도 안내                                 |
| `TIMEOUT`        | 30초 무응답                                                                     | 재시도 안내                                         |
| `BAD_RESPONSE`   | 응답 형식이 다르거나 후보 밖의 모델만 고름                                      | 기본 규칙 결과임을 표시                             |

### F1-1 모델 목록 / F1-2 모델 상세

- 번들 DB의 모델을 `purpose`, `language`로 거른다. 두 조건은 정확히 일치하는 값만 남기고, 생략하면 거르지 않는다. 목록은 `paramsB` 작은 순, 같으면 이름순이다(F1-1).
- 목록 항목(`ModelSummary`): `id`, `name`, `paramsB`, `languages`, `purposes`, `maxContext`, `license`
- 상세(`ModelDetail`)는 여기에 `hfRepoId`와 `variants[]`(`quantization`, `fileSizeBytes`, `ollamaTag`)를 더한다. 화면에는 F3-4 판정 표를 함께 보여 준다. `variants`는 기준 데이터에 적힌 순서 그대로이고, `ollamaTag`는 Ollama 태그가 없는 양자화면 null이다. 판정 표는 화면이 `compat:estimate`(F3-4)로 따로 조회하므로 `models:get`은 F3-4에 의존하지 않는다. 없는 `modelId`면 `MODEL_NOT_FOUND`(F1-2).
- 설치된 모델은 "설치됨" 배지를 붙인다(F4-1 결과 참조). `ModelSummary`에 설치 여부 필드가 없고 F4-1이 아직 없어, 필드 추가(`installed` 등)는 F4-1 구현 때 정한다.
- 상세 화면의 "모델 카드" 탭은 F1-11로 따로 불러온다(네트워크가 필요해 `models:get`과 분리).
- **후보 넓히기 모델(`hf:{저장소}`, F1-3)**: 목록(F1-1)에는 넣지 않는다. 상세(`models:get`)는 기준 데이터에 없고 `hf:` id면 후보 넓히기 캐시(7일)에서, 없거나 지났으면 Hugging Face에서 그 저장소 하나만 다시 받아(모델 정보·파일 목록·원본 `config.json`) 같은 규칙으로 만든다. `hfRepoId`는 원본 모델, `purposes`는 빈 배열(용도는 검색할 때만 안다), `languages`는 빈 배열이면 모름이다. 판정 값을 채울 수 없거나 없는 저장소면 `MODEL_NOT_FOUND`, Hugging Face에 닿지 못했는데 캐시도 없으면 `NETWORK_UNAVAILABLE`(요청 한도면 `UPSTREAM_RATE_LIMITED`). 지난 캐시가 있으면 그것을 쓴다(2026-12-12).

### F1-3 Gemini 후보 추천 (규칙 기반 대체)

- **입력**: `purpose`(필수), `language`, `contextLength`(기본 4096, 최대 1,048,576), `limit`(기본 5, 1~20), `hardware`(생략하면 저장된 프로필), `problemSummary`(선택, F5-3이 상담 요약을 넣어 Gemini 근거로 쓴다. 최대 2,000자), `expandCandidates`(선택, 기본 false. true면 아래 "후보 넓히기"를 한다. 미래 확장으로 두어 지금은 F5-3도 false로 부른다). `hardware`는 `availableBytes`·`bandwidthBytesPerSec`(판정용)와 `memoryType`·`ramBytes`·`os`·`gpus[].name`(Gemini 근거용)만 받는다.
- **저장된 프로필이 없을 때**: `hardware`를 생략했는데 F3-1이 저장한 프로필이 없으면 `VALIDATION_ERROR`("hardware를 함께 보내야 합니다"). 수동 보정(F3-3)이 있으면 `availableBytes`는 보정 값을 쓴다.
- **처리 순서**
  1. [앱] 기준 데이터(`models.json`)에서 `purpose`·`language`가 맞고 `maxContext`가 요청 `contextLength` 이상인 모델만 남긴다. `expandCandidates`이면 아래 "후보 넓히기"로 받은 Hugging Face 후보를 같은 조건으로 더한다. Gemini는 앱이 판정한 후보 밖의 모델을 고르지 못한다(Ollama 태그·메모리 판정이 없는 모델 차단).
  2. [앱] 모델별로 양자화마다 F3-4 판정을 돌리고, `ok`·`tight` 중 파일이 가장 큰(품질이 가장 높은) 양자화 하나를 고른다. `ok`가 있으면 `ok`를 우선한다. 같은 판정 안에 Ollama에 이미 설치된 양자화가 있으면 그중 가장 큰 것을 먼저 고른다(받지 않고 바로 비교할 수 있게, 2026-12-12). 설치본이 `tight`이고 미설치본이 `ok`면 `ok`가 먼저다. Ollama가 꺼져 있으면 설치된 것이 없다고 보고 그대로 진행한다(1.5초 안에 응답이 없으면 포기). `no`뿐인 모델은 뺀다.
  3. [Gemini] 남은 후보 전체와 내 PC 요약을 보내 `limit`개 이하의 추천 순위와 후보별 이유, 전체 요약을 받는다.
  4. [대체] Gemini를 쓰지 못하면 규칙으로 정렬해 `limit`개를 고른다.
- **대체 규칙**: `ok`가 `tight`보다 먼저, 같은 판정 안에서는 최신 LMArena 스냅샷 점수(F2, `modelId`로 매칭) 높은 순, 점수가 없는 모델은 그 뒤에 `paramsB` 큰 순. `score`는 LMArena 점수(없으면 null)다.
- **기록**: 요청·후보·`source`·`fallbackReason`·Gemini 요약을 `user.db`의 `recommendations`·`recommendation_candidates`에 저장하고 `recommendationId`를 돌려준다.
- **출력**: `RecommendationResponse` — `recommendationId`, `source`(`gemini`/`rule`), `fallbackReason`(null 가능), `summary`(Gemini 요약, 규칙이면 null), `candidates[]`(`modelId`, `origin`(`catalog`: `models.json` / `hf`: 후보 넓히기), `model`, `quantization`, `requiredBytes`, `usagePct`, `status`, `languages`, `score`, `ollamaTag`, `reason`(Gemini가 준 이유, 규칙이면 null))
- **후보 0개**: Gemini를 부르지 않고 빈 배열과 함께 "문맥 길이를 줄이거나 더 작은 양자화를 고려하세요" 안내. 오류가 아니다.

**후보 넓히기 (Hugging Face, 미래 확장)** (2026-12-03 결정, 2026-12-12 구현 후 꺼 둠)

> **지금 상태(2026-12-12 결정)**: 백엔드는 구현돼 있고(`expandCandidates`, 모델 상세·카드의 `hf:` 처리 포함) 챗봇 추천은 넓히지 않는다(`CHAT_EXPAND_CANDIDATES = false`). 아래 "다른 기능에서"의 F3-4·F4-1·F4-4 처리가 없어 `hf:` 후보가 상세 판정 표·설치 목록에서 덜 연결됐기 때문이다. 그 셋은 2026-12-13에 구현했고, 켤지는 따로 정한다(상수 하나를 `true`로 바꾸면 켜진다). `recommend:create`에 `expandCandidates: true`를 직접 보내면 지금도 동작한다.

`models.json`(20~30개)은 오프라인·키 없음일 때의 대체 목록으로 두고, 챗봇에서 문제를 넘겨 추천을 받을 때(F5-3)는 Hugging Face에서 후보를 더 받아 Gemini가 고를 폭을 넓힌다. 상담이 이미 Gemini(온라인)를 쓰므로 네트워크를 전제한다.

- **언제** (켰을 때): `expandCandidates: true`이고 Gemini 키가 있을 때만. 키가 없으면(`NO_KEY`) 넓히지 않고 `models.json`만 쓴다. 추천 마법사(키 없음)는 넓히지 않는다.
- **찾기**: Hugging Face Hub 모델 검색 API(`GET /api/models?author=…&filter=gguf&pipeline_tag=text-generation&sort=downloads&direction=-1&limit=10`, `expand[]`로 `gguf`·`cardData`·`gated`·`private`·`downloads`·`tags`)로 **믿을 만한 배포자**(`bartowski`, `unsloth`, `lmstudio-community`, `ggml-org`, 제작사 공식 `Qwen`)의 텍스트 생성 GGUF 저장소만 찾는다. 다운로드 순 전체 검색은 상위가 검열을 푼 병합 모델과 출처를 알 수 없는 파인튜닝으로 채워져 있어 쓰지 않는다(2026-12-12 실측·결정). 검색어는 앱 규칙으로만 만든다: `purpose`가 `coding`이면 `coder`, 그 밖에는 검색어 없이 다운로드 순. 언어로는 검색하지 않는다. 걸러낸 뒤 같은 원본 모델은 다운로드가 가장 많은 저장소 하나만 남기고 다운로드 순으로 최대 20개를 본다.
- **걸러내기**: 승인이 필요한(gated) 저장소, 비공개 저장소, 라이선스가 없는 저장소, 원본 모델(`cardData.base_model`)이 없는 저장소, 이름·태그에 `uncensored`·`abliterated`·`heretic`·`nsfw`·`erotic`이 들어간 저장소, `models.json`에 이미 있는 모델(원본 모델이 `hfRepoId`와 같음)은 뺀다.
- **언어**: Hugging Face 언어 정보는 믿기 어렵다(실측: 한국어를 잘하는 Qwen2.5가 `en`만, Qwen3·gpt-oss 등은 정보 없음). 언어 정보가 있는데 요청 `language`가 없으면 빼고, 정보가 없으면 `languages: []`(모름)로 통과시켜 Gemini가 모델 이름으로 판단하게 한다(2026-12-12 결정). 추천 지시문에 "빈 배열은 모름, 확신이 없으면 뒤에"를 넣는다.
- **판정 값 채우기**: `npm run seed:models`와 같은 방법을 앱 안에서 쓴다([`docs/db-schema.md`](db-schema.md) 5.5). GGUF 파일 목록에서 양자화별 파일 크기(분할 파일은 합침)를, GGUF 저장소의 원본 모델(`cardData.base_model`)의 `config.json`에서 레이어 수·KV 헤드 수·헤드 차원을, 검색 결과의 `gguf.total`에서 파라미터 수를, `gguf.context_length`(없으면 `config.json`의 `max_position_embeddings`)에서 최대 문맥 길이를, `cardData`에서 라이선스·언어를 읽는다. **하나라도 없으면 그 후보는 뺀다**(판정을 할 수 없으면 추천하지 않는다). 원본 모델이 승인이 필요하면(예: `meta-llama`) `config.json`이 401이라 빠진다.
  - 양자화는 `Q3_K_M`·`Q4_K_M`·`Q5_K_M`·`Q6_K`·`Q8_0`만 본다. 같은 양자화 파일 묶음이 여럿이면 그 양자화는 뺀다(Ollama가 어느 것을 받을지 모름).
  - 모델 본체가 아닌 GGUF(추측 디코딩용 초안 모델 `eagle`·`dflash`·`draft`·`mtp`, `imatrix`)가 같은 양자화 이름을 쓰면 그 양자화를 뺀다. 비전 인코더(`mmproj`)는 보지 않는다. 실측: `ggml-org/gpt-oss-120b-GGUF`의 `Q8_0`은 0.85GB 초안 모델뿐이라, 거르지 않으면 120B 모델이 8GB PC에 맞는다고 판정됐다.
  - 크기 확인: 파일 크기 ÷ (파라미터 수 × 양자화별 비트 수 ÷ 8)가 0.6~1.6을 벗어나면 그 양자화를 뺀다(비트 수: Q3_K_M 3.9, Q4_K_M 4.85, Q5_K_M 5.7, Q6_K 6.6, Q8_0 8.5).
- **Ollama 태그**: `hf.co/{GGUF 저장소}:{양자화}`. Ollama가 Hugging Face의 GGUF를 바로 받는 형식이라 F4-4 설치를 그대로 쓴다. 2026-12-12 실기 확인(Ollama 0.40.22): `installed:pull`로 `hf.co/Qwen/Qwen3-0.6B-GGUF:Q8_0`을 받으면 예측한 크기(0.64GB)로 설치되고, 설치 목록(F4-1) 스캔·기본 테스트(F1-6)·삭제(F4-5)가 그대로 동작한다. 채팅 템플릿은 GGUF에 든 것을 써서 생각(thinking)이 `thinking` 필드로 분리된다. 단 `think: false`는 GGUF 템플릿이 지원하지 않아 생각 글이 답에 섞이므로 보내지 않는다(앱은 지금 보내지 않는다).
- **후보 id**: `hf:{GGUF 저장소 id}`(예: `hf:bartowski/Qwen3-8B-GGUF`), `origin: 'hf'`. 기준 데이터 slug와 겹치지 않게 접두사를 붙인다. LMArena 매칭 이름이 없어 `score`는 null이다.
- **이후는 같다**: 받은 후보도 2단계 F3-4 판정을 거쳐 `models.json` 후보와 합친 뒤 Gemini에 보낸다. Gemini를 못 쓰면 합친 목록으로 대체 규칙을 쓴다(점수가 없는 HF 후보는 `paramsB` 순으로 뒤에 온다).
- **시간 제한**: 넓히기 전체 15초. 넘거나 Hugging Face 요청이 실패하면(요청 한도 포함) 그때까지 받은 후보만, 없으면 `models.json`만으로 계속한다. 오류가 아니다.
- **캐시**: `userData/cache/hf-candidates/`에 파일로 둔다. 검색 결과는 1일, 저장소별 판정 값은 7일 보관하고 그 안에는 다시 받지 않는다. 판정 값을 채울 수 없던 저장소도 이유와 함께 7일 캐시한다(다시 받아도 같다). 네트워크 실패는 캐시하지 않는다. 같은 문제로 다시 추천받으면 빠르게 쓴다(실측: 처음 3.4초, 캐시 뒤 1~2.5초, 대부분 Gemini 시간).
- **보내는 정보**: Hugging Face에는 검색어와 저장소 id만 보낸다. PC 사양·상담 내용·문제 요약은 보내지 않는다.
- **기록**: 넓힌 후보도 `recommendation_candidates`에 그대로 저장한다(`model_id`에 `hf:` id). DB 변경은 없다.
- **챗봇 비교(F5-3) 디스크 확인**: 받을 `hf.co` 태그의 파일 크기도 후보 넓히기 캐시(없으면 저장소 하나 조회)에서 찾아 디스크 사전 확인에 넣는다. 찾지 못하면 그 태그만 확인에서 뺀다(2026-12-12).
- **다른 기능에서 (F3·F4, 2026-12-13 구현)**: 설치 목록(F4-1)은 기준 데이터에 없는 `hf.co/{저장소}:{양자화}` 태그를 `modelId: hf:{저장소}`로 매칭한다(`hf.co`는 대소문자 무시). 저장소 이름은 태그에 적힌 그대로 저장하고, `modelId`를 후보와 비교할 때는 대소문자를 무시한다. Hugging Face는 저장소 이름의 대소문자를 구분하지 않는데, Ollama는 처음 받을 때의 대소문자를 설치 목록에 남겨서 같은 저장소가 대소문자만 다른 `hf:` id로 나올 수 있기 때문이다(Ollama 태그를 원문으로 저장하고 소문자로 비교하는 것과 같은 방식). 설치 모델 화면은 `hf:` 모델에 "Hugging Face" 칩을 붙인다(기준 데이터에 없는 모델이라는 표시). 호환 판정(`compat:estimate`, F3-4)은 기준 데이터에 없는 `hf:` id도 F1-2와 같은 방법으로 찾고, Hugging Face에 닿지 못했는데 캐시도 없으면 `NETWORK_UNAVAILABLE`(요청 한도면 `UPSTREAM_RATE_LIMITED`)이다. 설치(F4-4)의 디스크 사전 확인도 `hf.co` 태그 크기를 같은 방법으로 찾고, 모르면 건너뛴다.

### F1-4 추천 이유

- 추천이 Gemini로 만들어졌으면(`source: gemini`) 저장된 Gemini 요약을 바로 돌려준다(`source: "gemini"`, 스트리밍 없음).
- 규칙으로 만들어졌으면 아래처럼 로컬 Ollama로 설명을 생성한다. Gemini를 쓸 수 없는 상황(키 없음·오프라인)에서도 설명이 나오게 하기 위해서다.
- Main이 `http://localhost:11434/api/generate`를 `stream: true`로 호출하고, 토큰을 이벤트 `recommend:explain:chunk`로 렌더러에 흘려보낸다. 끝나면 전체 텍스트를 `recommend:explain` 응답(`ExplanationResponse`: `recommendationId`, `source`(`gemini`/`ollama`/`template`), `explanation`)으로 돌려준다.
- F1-6 테스트 결과가 있으면 프롬프트에 근거로 넣는다. 후보의 Ollama 태그마다 그 태그를 포함한 가장 최근 완료(`done`) 실행의 요약을 쓴다.
- 설명용 모델은 설정 키 `explainModel`(10장 "설정 채널")에서 고른다. 값이 없으면(null) 설치된 모델 중 가장 작은 것을 쓴다(`/api/tags`의 `size` 기준).
- Ollama가 꺼져 있거나 30초 안에 응답이 없으면 템플릿 문장으로 대체하고 `source: "template"`을 돌려준다. 스트리밍이므로 30초는 토큰 사이 무응답 기준이다(전체 생성 시간 제한 없음). 첫 토큰까지는 모델 로딩 시간이 섞이므로 3분(`OLLAMA_LOAD_TIMEOUT_MS`)까지 기다린다. 취소는 `recommend:explain:cancel`.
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

리더보드 점수는 다른 환경에서 잰 값이라, 내 PC에서 문항 약 10개를 직접 돌려 품질과 속도를 확인한다. 테스트 방식은 두 가지이며 **사용자가 고르지 않고 앱이 자동으로 정한다**(2026-12-03 결정).

| 방식               | `mode`      | 언제                                                   | 문항                                                         | 채점                                                |
| ------------------ | ----------- | ------------------------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------- |
| 맞춤 테스트 (기본) | `custom`    | Gemini 키가 있고 온라인이며 `problemSummary`가 있을 때 | Gemini가 상담 요약을 보고 사용자 문제와 비슷한 문항을 만든다 | Gemini가 문항별 채점 기준으로 0~10점 채점(LLM 심사) |
| 기본 테스트 (대체) | `benchmark` | 키 없음·오프라인·맞춤 출제 실패·`problemSummary` 없음  | 기준 데이터 `test-items.json`의 목적별 벤치마크 문항         | 앱이 정답과 비교(정답 0점 또는 10점)                |

- 결과 화면에 "맞춤 테스트 / 기본 테스트" 배지를 붙인다. 맞춤 테스트는 Gemini 판단이라 정답 비교보다 덜 객관적이라는 안내를 함께 둔다.
- **입력**: `modelTags[]`(설치된 Ollama 모델, 1~2개), `purpose`, `itemCount`(기본 10, 맞춤 테스트는 최대 10), `mode`(`auto` 기본 / `custom` / `benchmark`, `auto`가 아니면 개발·디버그용), `sessionId`(선택, 챗봇에서 부를 때. 세션의 `problemSummary`를 쓴다), `testSetId`(선택, F1-12에 저장한 문항 세트로 출제 없이 실행. 주면 `mode`는 `custom`이고 채점만 Gemini가 한다)
- **기본 테스트 문항**: 공개 벤치마크에서 목적별로 10개 안팎을 골라 `src/main/seed/test-items.json`에 묶어 배포한다. LMArena는 투표 기반이라 문항이 없다. 자동 채점이 되도록 객관식이나 정답 문자열이 정해진 문항만 쓴다. MVP는 목적 2~3개만 만든다(목적 목록과 출처 벤치마크는 13장 미결 사항).
- **처리 순서**
  1. (`custom`) [Gemini] `problemSummary`와 `purpose`를 보내 문항 `itemCount`개를 받는다. 문항마다 `question`과 채점 기준 `rubric`이 있다. 출제가 실패하면(`fallbackReason`과 같은 사유) `benchmark`로 바꿔 계속하고 실행에 `fallbackReason`을 남긴다.
  2. 모델별로 문항을 하나씩 Ollama `POST /api/generate`에 보낸다(`stream: false`, `temperature: 0`으로 결과 고정). 두 모델은 동시에 돌리지 않고 순서대로 돌린다(12장 "동시 실행").
  3. Ollama 응답의 `eval_count`, `eval_duration`으로 토큰/초를, 요청 시작~끝 시간으로 응답 시간을 잰다. 모델을 처음 올릴 때의 로딩 시간이 첫 문항에 섞이지 않도록 모델마다 문항 전에 예열 요청(`prompt` 없이 `POST /api/generate`, 3분 제한)을 한 번 보내고 기록하지 않는다. 예열이 시간 초과여도 문항은 그대로 실행하고, 연결 실패면 실행 전체를 실패로 끝낸다.
  4. (`benchmark`) 응답에서 선택지·정답 문자열을 뽑아 정답과 비교한다.
  5. (`custom`) 모델 하나의 응답이 다 모이면 [Gemini]에 문항·채점 기준·응답을 보내 문항별로 **항목 4개의 점수**(각 0~10)와 짧은 채점 이유를 받는다. 항목은 `accuracy`(정확성: 사실·계산·코드가 맞는가), `completeness`(완성도: 요구한 것을 빠짐없이 다뤘는가), `instruction`(지시 준수: 형식·조건을 지켰는가), `fluency`(언어 품질: 요청 언어로 자연스러운가)다. 문항 점수 `score`는 네 항목의 평균(소수 첫째 자리)이다. 두 모델 응답을 한 번에 보내 상대 비교하지 않고 모델별로 따로 채점한다(순서 편향 방지). 채점이 실패하면 그 모델의 점수는 null로 두고 속도 결과는 유지한다.
  6. 문항마다 결과를 `user.db`의 `test_results`에 저장하고 진행률 이벤트 `test:run:progress`를 보낸다.
- **출력**: `{ runId, mode }`를 바로 돌려주고 실행은 백그라운드로 이어진다(`mode`는 실제로 정해진 방식). 출제 중 `benchmark`로 바뀌면 최종 방식은 F1-7 결과의 `mode`로 확인한다. 취소는 `test:run:cancel`.
- **실행 전 확인**: 모델이 설치되어 있지 않으면 `TEST_MODEL_NOT_INSTALLED`. F3-4 판정이 `no`인 모델은 경고를 띄운다. 해결 대화(F5-4)나 비교 플레이그라운드(F1-10)가 로컬 모델로 생성 중이면 `LOCAL_MODEL_BUSY`.

### F1-7 테스트 결과 조회·비교

- 실행 단위(`runId`)로 모델별 점수(맞춤 테스트는 평균 점수, 기본 테스트는 정답률), 평균 응답 시간, 평균 토큰/초를 돌려준다. 문항별 결과와 모델 응답 원문도 함께 본다.
- 같은 실행에 모델이 2개면 나란히 비교한다(A/B 평가 화면). 지난 실행은 `test:listRuns`로 최신순 조회한다.
- **비교 화면** (DidimLLMOps의 A/B 평가 화면 참고): 위쪽에 모델 A·B 카드와 앞선 모델의 "우세" 배지, 가운데에 지표별 막대(점수·토큰/초·응답 시간·필요 메모리), 아래 "문항별" 탭에서 같은 문항에 대한 두 모델의 응답과 점수(맞춤 테스트면 채점 이유)를 나란히 본다. 우세 배지는 F1-8 대체 규칙과 같은 순서로 정한다.
- **항목별 비교** (맞춤 테스트만): 비교 화면에 네 항목(`accuracy`·`completeness`·`instruction`·`fluency`)의 모델별 평균을 **레이더 차트**로 겹쳐 보여 주고, 옆에 항목별 차이 표(A, B, 차이)를 둔다. "A는 정확하지만 B가 더 자연스럽다" 같은 차이를 한눈에 보기 위해서다. 기본 테스트는 항목 점수가 없으므로 레이더 차트 대신 정답률 막대만 보여 준다.

| 출력 필드 (`TestRunResult`) | 타입                                        | 설명                                                                                                                                                                      |
| --------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runId`                     | integer                                     |                                                                                                                                                                           |
| `purpose`                   | string                                      |                                                                                                                                                                           |
| `mode`                      | `custom` / `benchmark`                      | 실제로 쓴 테스트 방식                                                                                                                                                     |
| `fallbackReason`            | string (null 가능)                          | 맞춤 테스트를 못 해 기본 테스트로 바뀐 이유(5장 표의 값)                                                                                                                  |
| `sessionId`                 | integer (null 가능)                         | 챗봇 세션에서 돌렸으면 그 세션                                                                                                                                            |
| `status`                    | `running` / `done` / `cancelled` / `failed` |                                                                                                                                                                           |
| `models`                    | TestModelSummary[]                          | 모델별 `ollamaTag`, `correct`, `total`, `accuracyPct`, `avgScore`, `avgCriteria`, `avgLatencyMs`, `avgTokensPerSec`                                                       |
| `items`                     | TestItemResult[]                            | 문항별 `itemId`, `question`, `ollamaTag`, `isCorrect`, `answer`, `score`, `criteria`, `judgeReason`, `latencyMs`, `tokensPerSec`, `responseText`, `finishReason`, `error` |
| `startedAt`, `finishedAt`   | string (`finishedAt`은 실행 중이면 null)    |                                                                                                                                                                           |

- `models`는 실행 순서대로 문항 결과에서 계산한다. 실행 중이면 지금까지의 결과로 계산한다. `avgLatencyMs`·`avgTokensPerSec`는 응답을 하나도 받지 못하면 null이다. 타임아웃 문항은 오답으로 `total`에 넣되 평균에서는 뺀다.
- `avgScore`는 0~10 평균(소수 첫째 자리)이다. 기본 테스트는 정답 10점·오답 0점으로 계산해 두 방식을 같은 칸에 보여 줄 수 있게 한다. 맞춤 테스트에서 채점을 받지 못한 문항은 평균에서 뺀다. `correct`·`accuracyPct`는 맞춤 테스트에서 7점 이상을 정답으로 센다.
- `criteria`는 문항별 `{ accuracy, completeness, instruction, fluency }`(각 0~10), `avgCriteria`는 모델별 항목 평균이다. 기본 테스트이거나 채점을 받지 못하면 null이다.
- 맞춤 테스트의 `itemId`는 `custom-{순번}`, 기본 테스트는 기준 데이터의 문항 id다. `question`은 두 방식 모두 문항 원문이다. `isCorrect`·`answer`는 기본 테스트에서, `score`는 두 방식 모두, `judgeReason`은 맞춤 테스트에서만 값이 있다. `finishReason`은 `stop` / `length` / `error`(타임아웃 포함)이며 F5-6 "잘림" 표시와 결과 화면의 "잘린 응답 n개"에 쓴다. 구현됨(2026-12-13, 마이그레이션 `0006-test-finish-reason`): `TestItemResult.finishReason`은 0006 이전에 돌린 문항이면 null이고, 모델 요약 `TestModelSummary.truncated`가 `length`인 문항 수다(결과 화면의 "잘린 응답 n개").
- `TestItemResult.answer`는 응답에서 뽑은 답(객관식은 선택지 문자)이고 뽑지 못하면 null이다. `responseText`는 모델 응답 원문, `error`는 타임아웃이면 `OLLAMA_TIMEOUT`, 아니면 null이다. 타임아웃 문항은 `latencyMs`·`tokensPerSec`·`responseText`가 null이다. 타임아웃은 토큰 사이 무응답 30초다(스트리밍으로 받는다). 전체 생성 시간에는 제한이 없어 생각을 길게 하는 모델도 끝까지 받고, 취소는 그대로 된다(2026-12-13).
- `test:run:progress`의 `done`/`total`은 해당 `ollamaTag` 모델의 진행 문항 수다.
- `test:run:cancel`은 이미 끝난 실행이면 그대로 성공(`null`)을 돌려주고, 없는 `runId`면 `TEST_RUN_NOT_FOUND`다.
- 앱이 실행 중 종료돼 `running`으로 남은 실행은 다음 시작 때 `failed`로 바꾼다.

### F1-8 테스트 결과로 최종 모델 결정

- **입력**: `recommendationId`, `runId`(이 추천의 후보로 돌린 테스트 실행)
- **전제**: 실행이 `done`이어야 한다(`running`이면 `TEST_RUN_IN_PROGRESS`, 그 외 상태면 `VALIDATION_ERROR`). 없는 id면 `RECOMMENDATION_NOT_FOUND`·`TEST_RUN_NOT_FOUND`.
- **처리**: [Gemini] 추천 요청·내 PC 요약·후보와 함께 F1-7 모델별 테스트 요약을 보내 쓸 모델 하나와 이유, 테스트한 모델들의 순위를 받는다. 고른 모델은 이번 실행에서 테스트한 `ollamaTag` 안에 있어야 한다.
- **대체 규칙**: 평균 점수(`avgScore`) 높은 순 → 평균 토큰/초 높은 순 → 평균 응답 시간 짧은 순. 응답을 하나도 받지 못한 모델(`total`이 0이거나 모든 문항 실패)과 점수가 null인 모델은 마지막.
- **결정 뒤 정리**: 화면은 결정 직후 "고르지 않은 모델을 삭제할까요?" 확인 창을 띄운다. 삭제 대상은 **이번 비교에서 새로 설치한 모델(F4-4가 `sessionId`와 함께 설치한 모델)만**이며, 비교 전부터 있던 모델은 목록에 넣지 않는다. 확인하면 F4-5를 부른다. 기본값은 "삭제"에 체크, 사용자가 해제할 수 있다. 자동으로 지우지 않는다.
- **기록**: 결과를 `user.db`의 `recommendation_decisions`에 저장한다. 같은 추천·실행으로 다시 요청하면 새로 결정해 새 행을 만든다(최신 결정이 유효).
- **출력**: `DecisionResponse` — `recommendationId`, `runId`, `source`(`gemini`/`rule`), `fallbackReason`(null 가능), `chosen`(`ollamaTag`, `modelId`(기준 데이터 미매칭 시 null)), `reason`, `ranking[]`(`ollamaTag`, `reason`(규칙이면 null))
- 규칙으로 대체된 경우 `reason`은 "평균 8.2점으로 가장 높고 평균 42.1 토큰/초" 같은 고정 문장이다.

### F1-9 Gemini API 키 설정

- `gemini:setKey`: `{ apiKey }`를 받아 Gemini에 가벼운 요청(모델 목록 조회)을 보내 키가 유효한지 확인한 뒤 암호화해 저장한다. 키가 거부되면 저장하지 않고 `GEMINI_KEY_INVALID`, 연결 실패면 `NETWORK_UNAVAILABLE`, 보안 저장소를 쓸 수 없으면 `SECURE_STORAGE_UNAVAILABLE`.
- `gemini:status`: `{ configured, encryptionAvailable }`. 키 원문이나 일부도 돌려주지 않는다.
- `gemini:clearKey`: 저장된 키를 지운다. 없어도 성공(`null`).

### F1-10 비교 플레이그라운드 (선택)

DidimLLMOps의 "모델 비교 플레이그라운드"를 참고한다. 자동 테스트(F1-6)와 별개로, 사용자가 직접 쓴 질문 하나를 두 모델에 보내 답을 나란히 본다.

- **입력**: `modelTags`(설치된 모델 정확히 2개), `prompt`(1~8,000자), `system`(선택, 시스템 지시문)
- **처리**: 두 모델에 순서대로 Ollama `POST /api/chat`(`stream: true`)을 보내고, 조각을 이벤트 `compare:send:chunk`(`compareId`, `ollamaTag`, `text`)로 보낸다. 메모리 때문에 동시에 돌리지 않는다. 화면은 두 번째 모델 칸에 "앞 모델 생성이 끝나면 시작" 상태를 보여 준다.
- **출력**: `{ compareId }`를 바로 돌려준다. 모델별 결과는 끝날 때 `compare:send:chunk`의 마지막 조각(`done: true`)에 토큰 수·TTFT·응답 시간·토큰/초를 담아 보낸다. 결과는 저장하지 않는다(테스트 기록은 F1-6).
- 취소는 `compare:send:cancel`. 테스트(F1-6)나 해결 대화(F5-4)가 로컬 모델로 생성 중이면 `LOCAL_MODEL_BUSY`.
- **구현 세부 (2026-12-13)**:
  - 입력 검증: 두 태그는 서로 달라야 한다(태그 생략은 `:latest`로 보고 비교). `prompt`·`system`은 앞뒤 공백을 지우고, 빈 `system`은 보내지 않는다(`system`도 최대 8,000자). 어기면 `VALIDATION_ERROR`.
  - 설치되지 않은 모델이 있으면 `TEST_MODEL_NOT_INSTALLED`, Ollama가 꺼져 있으면 `OLLAMA_UNAVAILABLE`. 둘 다 시작 전에 확인해 응답으로 돌려준다.
  - 잠금은 시작할 때 두 모델로 잡고 두 모델이 모두 끝나면 푼다. 그동안 두 모델은 메모리에서 내리기(F6-2)·삭제(F4-5)가 막힌다.
  - Ollama `options`는 `num_ctx`만 보낸다. 모델마다 실행 설정(F4-6)의 문맥 길이가 있으면 그 값, 없으면 8,192다(질문이 최대 8,000자라 기본 문맥으로는 잘릴 수 있어서, 해결 대화의 최소 문맥과 같게).
  - 시간 제한은 해결 대화와 같다(첫 토큰까지 3분, 그 뒤 토큰 사이 30초).
  - 모델마다 마지막에 `done: true` 조각이 한 번 오고 `result`(`content`, `finishReason`(`stop`/`length`/`cancelled`/`error`), `error`, `promptTokens`, `completionTokens`, `loadMs`, `ttftMs`, `latencyMs`, `tokensPerSec`)를 담는다. 취소·실패해도 받은 데까지 `content`에 담는다. 한 모델이 실패해도(`OLLAMA_TIMEOUT` 등) 다음 모델은 생성한다. 취소하면 아직 시작하지 않은 모델도 `cancelled`로 `done` 조각을 보낸다.
  - 취소는 끝났거나 없는 `compareId`여도 `ok`다. 입력의 `sessionId`는 지금은 받지 않는다(쓸 곳이 정해지면 더한다).

**화면**: 챗봇 비교 단계(8장)가 기본 진입점이다. 후보 카드 목록(사용률 막대, `ok`/`tight` 배지, Gemini 이유, 규칙 대체 시 `fallbackReason` 안내) → 2개 선택(기본: 1·2순위) → 설치 진행률(F4-4) → 테스트 진행률 → A/B 비교 화면(F1-7) → "최종 결정"(F1-8) → 삭제 확인(F4-5) → 해결 단계로 이동. 비교 화면 옆 탭에 비교 플레이그라운드(F1-10).

**키가 없을 때 화면**: 추천 마법사(목적 → 언어 → 문맥 길이) → 후보 카드 목록(사용률 막대, `ok`/`tight` 배지, Gemini 이유, Ollama 태그 복사, 규칙 대체 시 `fallbackReason` 안내) → 추천 이유 패널(Gemini 요약 또는 Ollama 스트리밍) → "직접 테스트" 버튼 → 진행률 → 모델별 결과 비교 표 → "최종 결정" 버튼(F1-8) → 선택된 모델과 이유 → 삭제 확인 → 새 챗봇 세션의 해결 단계로 이동(`chat:createSession`에 `ollamaTag`를 넣어 바로 해결 단계로 시작). 설정 화면에 Gemini 키 입력란과 "보내는 정보" 안내(F1-9)

### F1-11 모델 카드

DidimLLMOps의 "모델 허브" 화면을 참고한다. 추천 카드와 모델 상세에서 "이 모델이 뭔지"를 바로 볼 수 있게 한다.

- **입력**: `modelId`
- **처리**: 기준 데이터의 `hfRepoId`로 Hugging Face Hub에서 모델 정보(`GET https://huggingface.co/api/models/{hfRepoId}`)와 README 원문(`/{hfRepoId}/raw/main/README.md`)을 받는다. 설치된 모델이면 Ollama `POST /api/show`로 로컬 정보(파라미터 수·양자화·템플릿·기본 옵션)를 더한다.
- **캐시**: 받은 카드는 `userData/cache/model-cards/`에 파일로 7일간 보관하고, 그 안에는 다시 받지 않는다. 오프라인이면 캐시를 쓰고, 캐시도 없으면 기준 데이터 값만 채우고 `readme: null`, `offline: true`로 돌려준다(오류 아님). 캐시에는 Hugging Face에서 받은 부분(`architecture`·`readme`)만 두고, Ollama 정보는 설치 상태가 바뀌므로 매번 새로 읽는다. 기준 데이터의 `hfRepoId`가 바뀌었으면 예전 캐시는 쓰지 않는다. 저장소가 없거나 접근 제한(HTTP 401·403·404)이면 그 값만 null로 두고 오류로 보지 않는다.
- **출력** (`ModelCard`): `modelId`, `hfRepoId`, `hfUrl`(`hfRepoId`가 없으면 null), `readme`(마크다운, null 가능, 최대 200KB, 넘으면 UTF-8 글자 단위로 자름), `config`(`paramsB`, `architecture`(HF `config.architectures[0]`, 없으면 `model_type`, 받지 못하면 null), `numLayers`, `numKvHeads`, `headDim`, `maxContext`, `license`), `ollama`(설치된 경우 `ollamaTag`, `parameterSize`, `quantization`, `template`, `defaultOptions`, 아니면 null), `fetchedAt`(HF에서 받은 시각, 받은 적 없으면 null), `offline`(HF에서 새로 받지 못해 지난 캐시나 기준 데이터만 담았으면 true)
- **Ollama 정보**: 기준 데이터 `variants` 순서에서 처음 설치된 태그를 쓴다(대소문자 무시, 태그 생략은 `:latest`). Ollama가 꺼져 있으면 `ollama: null`이고 오류가 아니다. `defaultOptions`는 `/api/show`의 `parameters` 줄(`이름 값`)을 객체로 바꾼 것이다. 숫자는 number, 따옴표 문자열은 푼 값, 같은 이름이 여러 줄이면(`stop`) 배열이다.
- **README 표시**: 렌더러는 마크다운을 HTML로 바꿀 때 원본 HTML 태그와 스크립트를 지우고(sanitize), 이미지는 Hugging Face 도메인만 불러오며, 링크는 `shell.openExternal`로 연다(12장 "보안").
- 없는 `modelId`면 `MODEL_NOT_FOUND`. HF 요청 한도에 걸리면 캐시를 쓰고, 없으면 `UPSTREAM_RATE_LIMITED`.
- **후보 넓히기 모델(`hf:{저장소}`, F1-3)**: F1-2와 같은 방법으로 모델 값을 찾고, README·구조 이름은 **원본 모델**(`cardData.base_model`) 저장소에서 받는다(GGUF 저장소 README는 양자화 파일 표 위주라서, 2026-12-12 결정). `hfUrl`도 원본 모델이다. Ollama 정보는 설치된 `hf.co/{저장소}:{양자화}` 태그로 읽는다. 카드 캐시 파일 이름은 id를 해시해 만든다(`hf-{sha256 앞 32자}.json`).

### F1-12 테스트 문항 세트 저장·재사용 (선택)

> **지금 상태(2026-12-13 결정)**: 미래 확장으로 미루고 구현하지 않는다. 채널(`testSets:*`)·테이블(`test_sets`·`test_set_items`, `test_runs.test_set_id`, `test_results.rubric`)·`test:run`의 `testSetId`는 아직 없다.
>
> - **미루는 이유**: 핵심인 "새 모델 제안"은 리더보드에 새로 올라온 모델이 기준 데이터(`models.json`)에 있어야 하는데, 새 모델은 대부분 없어 제안이 거의 뜨지 않는다. 이를 메울 Hugging Face 후보 넓히기(F1-3)도 미래 확장으로 꺼 두었다. 선택 기능이고 "상담 → 비교 → 해결" 흐름이 의존하지 않는다.
> - **다시 꺼낼 때**: 후보 넓히기를 켤 때 함께 본다. 그 전에 정할 것: ① 제안 대상을 `added`보다 점수가 오른 `changed` 위주로 할지 ② "점수가 올랐다"의 기준(예: Elo +10 이상) ③ 맞춤 테스트 채점 기준(`rubric`)을 지금은 저장하지 않으므로, 열을 더하기 전 실행을 세트로 저장하려 할 때의 처리 ④ F1-8 결정이 없을 때 비교 기준 모델(예: 원래 실행의 첫 모델) ⑤ 아래 "채점은 키를 넣은 뒤 다시 할 수 있어요"에 필요한 다시 채점 채널이 정의돼 있지 않음 ⑥ 제안 모델의 양자화 선택 규칙(예: 추천과 같은 규칙).

DidimLLMOps의 "학습 데이터 관리"를 테스트 문항용으로 가볍게 줄인 것이다. 맞춤 테스트(F1-6)로 만든 문항을 저장해 두고, **리더보드(F2)에 새 모델이 올라오면 같은 문항으로 지금 쓰는 모델과 다시 비교**한다. 같은 문항으로 재야 결과를 비교할 수 있기 때문이다.

- `testSets:save`: `{ runId, name }`(이름 1~50자). 맞춤 테스트로 끝난(`done`) 실행의 문항·채점 기준과 `purpose`, `problemSummary`, 그 실행에서 최종 선택된 모델(F1-8 결정이 있으면)을 세트로 저장한다. 기본 테스트 실행이면 `VALIDATION_ERROR`(기본 문항은 이미 번들에 있다).
- `testSets:list`: `{ items: TestSet[] }` — `id`, `name`, `purpose`, `itemCount`, `baselineOllamaTag`(비교 기준 모델, null 가능), `sourceRunId`, `createdAt`, `lastRunAt`
- `testSets:delete`: `{ testSetId }`. 지워도 이 세트로 돌린 실행 기록은 남는다.
- **다시 실행**: `test:run`에 `testSetId`를 넣으면 출제 없이 저장된 문항으로 돌리고 채점만 Gemini가 한다. 키가 없거나 오프라인이면 응답과 속도만 기록하고 점수는 null로 두며, 화면에 "채점은 키를 넣은 뒤 다시 할 수 있어요"를 띄운다.
- **새 모델 제안** (`testSets:suggest`): 최신 두 리더보드 스냅샷 비교(F2-3)의 `added`·점수가 오른 `changed` 중, 기준 데이터에 있고(`modelId` 있음) 세트의 `purpose`에 맞으며 내 PC 판정(F3-4)이 `ok`·`tight`인 모델을 세트별로 돌려준다. 출력 `{ items: [{ testSetId, testSetName, modelId, model, ollamaTag, status, scoreDelta }] }`. 화면은 리더보드 탭과 대시보드에 "새 모델 X가 올라왔어요. 내 문항 세트 Y로 지금 모델과 비교해 볼까요?" 카드를 띄우고, 누르면 설치(F4-4) → 기준 모델과 새 모델로 `test:run`(`testSetId`) → 비교 화면(F1-7)으로 이어진다. 이 흐름은 챗봇 세션 없이 돈다(`sessionId` 없음).
- 없는 id면 `TEST_SET_NOT_FOUND`.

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

## 7. 기능 4 · 설치 모델 관리 (F4-4·F4-5 필수, 나머지 선택)

Ollama에서 설치 모델을 자동으로 가져오고, 앱 안에서 설치와 업데이트 확인까지 한다. 설치 출처는 `ollama`(Ollama로 받은 모델)와 `hf`(Hugging Face에서 받은 GGUF 파일)로 나눈다.

### F4-1 설치 모델 자동 감지

- Ollama `GET /api/tags`로 설치 모델의 이름·크기·다이제스트·양자화를 읽는다.
- `ollamaTag`로 번들 DB 모델과 매칭해 `user.db`의 `installed_models`에 upsert하며, 번들 DB에 없는 로컬 Ollama 모델은 `modelId: null`로 저장한다. Ollama에서 사라진 모델은 `removedAt`을 찍는다.
- **트리거**: 앱 시작, 설치 모델 탭 진입, F4-4 완료 직후

### F4-2 설치 기록 목록·수동 등록

- `installed:list`는 현재 설치된 항목(`removedAt`이 null인 항목)만 `user.db`에서 읽어 반환한다. Ollama는 부르지 않는다.
- 목록 항목(`InstalledModel`): `id`, `modelId`(번들 DB 미매칭 시 null), `model`, `ollamaTag`(`source: 'ollama'`일 때 값, `'hf'`는 null), `quantization`, `revisionSha`(null 가능), `hfRepoId`(수동 등록 때 넣은 Hugging Face 저장소 `owner/repo`. 넣지 않았거나 `'ollama'`면 null), `installedAt`, `source`, `sizeBytes`, `filePath`(`source: 'hf'`일 때 값, `'ollama'`는 null), `removedAt`(설치 중이면 null), `fileFound`(저장하지 않고 응답할 때 계산한다. `hf`는 `filePath`가 지금 일반 파일인지, `'ollama'`는 null)
- 수동 등록은 Ollama 밖에서 받은 GGUF 파일(`source: 'hf'`)용이다. `installed:selectFile`로 단일 `.gguf` 파일 선택 대화상자(`dialog.showOpenDialog`)를 열어 경로를 고르고, `installed:create`가 Main에서 파일 크기를 읽어 `sizeBytes`를 채운 뒤 `modelId`(필수, 없으면 `MODEL_NOT_FOUND`), `quantization`, `revisionSha`(선택), `hfRepoId`(선택)와 함께 저장한다. 파일이 없거나 읽을 수 없으면 `FILE_NOT_FOUND`다.
- `hfRepoId`는 파일을 받은 Hugging Face 저장소다. 새 버전 확인(F4-3)이 이 저장소와 비교한다. 주소(`https://huggingface.co/owner/repo`, 뒤에 `/blob/main/...` 같은 경로가 붙거나 기본 포트 `:443`, git 주소의 `.git`이 붙어도 됨)나 `owner/repo`를 받아 Main이 `owner/repo`로 바꿔 저장한다. 이름 규칙은 Hub를 따라 `..`·`--`를 넣거나 `.git`으로 끝낼 수 없다. 형식이 틀리면 `VALIDATION_ERROR`(사용자가 적은 값이므로 화면은 메시지를 입력 칸에 보여 준다), 비우면 null이다.
- 저장하는 `filePath`는 링크와 `..`을 푼 실제 경로다. 같은 파일(실제 경로가 같음)의 활성 hf 행이 이미 있으면 새 행을 만들지 않고 그 행의 `modelId`·`model`·`quantization`·`revisionSha`·`hfRepoId`·`sizeBytes`를 입력으로 덮는다. `id`·`installedAt`은 그대로이고, `revisionSha`·`hfRepoId`를 생략하면 null이 된다. 대소문자는 접지 않는다(대소문자를 구분하는 볼륨에서 다른 두 파일을 한 행으로 합치지 않기 위해).
- `installed:create` **출력**: `{ item: InstalledModel, created }`. `created`는 새 행이면 true, 기존 행을 고쳤으면 false다.
- **등록 해제** `installed:unregister`(`{ installedId }` → `null`): hf 행을 목록에서 뺀다(`removedAt`만 찍음). GGUF 파일은 앱이 받은 것이 아니고 다른 도구가 같이 쓸 수 있어 지우지 않으며, 파일이 없어도 뺄 수 있다. 없거나 이미 뺀 id면 `INSTALLED_NOT_FOUND`, ollama 행이면 `VALIDATION_ERROR`(F4-5로 지운다).
- 파일이 없어도(`fileFound: false`) 자동으로 빼지 않는다. 외장·네트워크 드라이브가 잠시 빠졌을 때 사용자가 넣은 값을 잃지 않기 위해서다. 등록 해제한 뒤 같은 파일을 다시 등록하면 새 행이 된다.
- 파일 상태 확인(`fileFound`, 등록)이 30초 안에 돌아오지 않으면 파일이 없는 것으로 본다(`fileFound: false`, 등록은 `FILE_NOT_FOUND`). 끊긴 네트워크 드라이브처럼 멈춘 경로는 F4-3 1단계와 같이 운영체제 호출이 돌아올 때까지 다시 묻지 않는다.

### F4-3 새 버전 확인

- `hf`: 등록 때 넣은 저장소(`hfRepoId`, F4-2)의 `main` 파일 목록과 로컬 파일 내용을 비교한다. 기준 데이터의 `hfRepoId`는 원본(safetensors) 저장소라 쓰지 않는다. 같은 모델·양자화라도 GGUF 저장소마다 파일이 다르고 같은 저장소 안에서도 파일이 바뀌므로 이름이 아니라 sha256으로 비교한다. `revisionSha`는 비교에 쓰지 않는다(사용자 메모).
  1. 로컬 파일의 sha256을 계산한다. 계산한 때의 크기·수정 시각과 함께 저장해 두고, 둘이 그대로면 다시 계산하지 않는다(수십 GB 파일은 10초 넘게 걸린다). 같은 파일(경로·크기·수정 시각)을 계산하는 중에 다시 확인하면 그 계산을 같이 쓰고, 2~5는 확인마다 그때의 등록 값으로 한다. 파일 상태 확인(stat)이 30초 안에 돌아오지 않거나 읽기가 30초 동안 나아가지 않으면 멈춘 것으로 보고 `FILE_NOT_FOUND`다. 멈춘 호출은 먼저 끝내도 Node 스레드 풀(기본 4개)의 스레드를 계속 잡고 있으므로, 그 경로는 운영체제 호출이 실제로 돌아올 때까지 다시 열지 않고 바로 `FILE_NOT_FOUND`다. 경로마다 따지므로 같은 드라이브의 서로 다른 파일은 각각 스레드를 하나씩 잡을 수 있다.
  2. Hugging Face Hub tree API로 저장소 `main`의 파일 목록을 다음 쪽까지 받는다(최대 10쪽).
  3. LFS sha256이 로컬 sha256과 같은 파일이 있으면 최신이다. 이름은 보지 않는다.
  4. 없으면 후속 파일을 하나 고른다. 로컬 파일과 이름이 같은 파일, 없으면 같은 양자화의 파일이다. 양자화는 이름에서 앞뒤가 다른 글자로 끊긴 것만 같다고 보고(`Q4_0`은 `Q4_0_4_4`와 다르다), `mmproj` 파일은 빼며, 분할 GGUF(`-00001-of-00003`)는 등록한 조각과 번호가 같은 조각만 본다. 없거나 여럿이면 판정하지 않는다. 분할 GGUF는 등록한 조각으로만 판정하므로 다른 조각만 바뀐 업데이트는 찾지 못한다(다시 양자화하면 모든 조각이 바뀌어 찾는다).
  5. Hugging Face LFS batch API로 로컬 sha256이 이 저장소에 올라온 적이 있는지 확인한다. 받을 수 있는 객체이거나 소유자가 지운 객체(객체 오류 410)면 올라온 적이 있다. 있으면 `hasUpdate: true`이고 `changedFiles`·`downloadSizeBytes`는 후속 파일이다. 분할 GGUF면 같은 폴더에서 이름과 조각 수가 같은 조각 전체와 그 합이다. 없거나(404, 다른 저장소에서 받은 파일) 그 밖의 4xx 객체 오류(409·422 등, 다시 물어도 같다)면 판정하지 않는다. 객체 오류가 5xx면 `NETWORK_UNAVAILABLE`이다.
- `hf`의 `installedRevision`·`latestRevision`은 로컬 파일과 최신 파일 sha256의 앞 12자다.
- 판정하지 못하면 오류 대신 `hasUpdate: false`, `latestRevision: null`과 이유 `undeterminedReason`을 돌려준다.
  - `no_source`: 저장소를 넣지 않은 행. 해시를 계산하지 않아 `installedRevision`도 null이다.
  - `source_not_found`: hf는 저장소가, ollama는 아래 1의 태그 HEAD가 401·403·404다. 삭제·비공개·접근 승인 필요를 구분하지 않는다. ollama는 이름에 다른 호스트가 붙은 태그(`hf.co/…`, 개인 레지스트리)도 여기이고, 그 호스트나 공개 레지스트리에 요청하지 않는다.
  - `file_not_matched`: 후속 파일이 없거나 여럿이거나, 로컬 파일이 이 저장소에 올라온 적이 없거나, 파일 목록이 10쪽을 넘어 다 보지 못했다.
- `ollama`: 마지막 스캔(F4-1)이 저장한 digest를 Ollama 레지스트리(`registry.ollama.ai`)의 태그와 비교한다. 태그는 저장한 원문을 보낸다(레지스트리도 대소문자를 무시한다). 로컬 Ollama가 꺼져 있어도 판정한다.
  1. 태그 manifest를 Accept 없이 HEAD로 묻는다. 응답 헤더 `Ollama-Content-Digest`가 설치 digest와 같으면 최신이다. 업데이트가 없으면 이 요청 하나로 끝난다.
  2. 다르면 manifest list Accept(`application/vnd.ollama.manifest.list.v2+json`)로 GET한다. 실행기별 자식 manifest(llamacpp·mlx)를 묶은 list이고 설치 digest가 자식 중 하나면 최신이다. Ollama는 Apple Silicon에서 mlx 자식을 받아 그 digest를 내는데, 1의 HEAD는 llamacpp 자식의 digest이기 때문이다. 1에서 있다고 한 태그를 여기서 받지 못하면(401·403·404) 판정을 보류하지 않고 `NETWORK_UNAVAILABLE`이다. 다시 확인하면 1부터 다시 묻는다.
  3. 그 밖이면 `hasUpdate: true`다. 로컬에서 만든 모델(`ollama create`·`cp`)이 레지스트리 태그와 이름이 같으면 업데이트로 나온다(알려진 한계).
- `ollama`의 `changedFiles`·`downloadSizeBytes`는 받아야 할 레이어다. 일반 태그는 2에서 받은 manifest, list 태그는 Accept 없이 다시 받은 manifest(llamacpp 자식)의 레이어마다 로컬 Ollama에 `HEAD /api/blobs/sha256:<digest>`로 하나씩 묻고 없는 레이어만 넣는다. Ollama pull도 이미 있는 레이어는 받지 않는다. `fileName`은 레이어 종류(`model`, `template` 등)이고 config는 세지 않는다. 업데이트여도 레이어가 모두 로컬에 있으면 0이다. 같은 내용의 다른 태그를 이미 받았거나, 마지막 스캔 뒤 앱 밖에서 `ollama pull`로 새 버전을 받았을 때다(다시 스캔하면 최신으로 나온다). 아래 경우에는 세지 못해 `downloadSizeBytes: null`, `changedFiles: []`다. 업데이트 판정은 그대로다.
  - 로컬 Ollama가 꺼져 있거나, 응답하지 않거나(요청당 30초), 200·404 밖의 답을 준다. 그 뒤의 레이어는 묻지 않는다.
  - 최신이 list 태그이고 앱이 macOS에서 돈다. 어느 자식을 받을지는 Ollama 버전이 정하고 물어볼 API가 없다. 틀린 크기(llamacpp 자식으로 센 값)를 안내하지 않기 위해서다. 일반 태그는 macOS에서도 센다.
  - 최신이 list 태그이고 크기를 셀 manifest를 받지 못한다(401·403·404).
- `ollama`의 `installedRevision`·`latestRevision`은 설치 digest와 1의 digest 앞 12자다. 2에서 최신이면 둘 다 설치 digest다.
- 없는 `installedId`이거나 이미 삭제된 항목(`removedAt`이 null이 아님)은 확인 대상에서 제외하고 `INSTALLED_NOT_FOUND`를 돌려준다.
- **출력**: `UpdateCheckResponse` — `installedRevision`(null 가능), `latestRevision`(null 가능), `hasUpdate`, `changedFiles[]`(`fileName`, `sizeBytes`), `downloadSizeBytes`(업데이트가 없으면 0, 세지 못하면 null), `undeterminedReason`(판정했으면 null)
- 네트워크가 없거나, 응답이 없거나(요청당 30초), 위 `source_not_found`와 429 밖의 HTTP 오류(5xx, ollama 2의 401·403·404 등)이거나, 응답 형식이 다르면 `NETWORK_UNAVAILABLE`, 요청 한도(429)에 걸리면 `UPSTREAM_RATE_LIMITED`. `hf` 행의 파일이 없거나 읽을 수 없으면 `FILE_NOT_FOUND`.

### F4-4 모델 설치

- 추천 카드, 모델 상세, 테스트 화면의 "설치" 버튼에서 Ollama `POST /api/pull`을 호출한다.
- 진행률은 이벤트 `installed:pull:progress`로 보낸다. 창을 닫아도 받기는 계속되고, 완료하면 OS 알림을 띄운다. 취소는 `installed:pull:cancel`.
- 설치 전 F3-4로 다시 판정해 `no`면 경고를 띄운다. 디스크 여유 공간이 파일 크기보다 작으면 `DISK_SPACE_INSUFFICIENT`로 막는다.
- **비교 단계에서 부를 때** (`sessionId`를 함께 보냄)
  - 받기 전에 Ollama `GET /api/tags`로 이미 있는 태그인지 확인한다. 이미 있으면 받지 않고 바로 완료 이벤트를 보내며, 이 모델은 비교 전부터 있던 모델로 기록한다(F4-5 삭제 대상에서 빠짐).
  - 새로 받은 모델은 `installed_models.addedBySessionId`에 세션 id를 남긴다.
  - 후보 2개를 받을 때는 `chat:startCompare`(F5-3)가 두 파일 크기의 합으로 디스크 여유 공간을 먼저 확인한다. 부족하면 둘 다 시작하지 않는다.
  - 두 모델은 순서대로 받는다(동시에 받으면 진행률이 섞이고 디스크 쓰기가 몰린다).

### F4-5 모델 삭제

- 비교 후 고르지 않은 모델을 지우는 데 쓴다(F1-8 "결정 뒤 정리"). 설치 모델 탭의 "삭제" 버튼에서도 쓴다.
- Ollama 모델(`source: 'ollama'`)만 지운다. hf 행은 F4-2 `installed:unregister`로 목록에서 뺀다.
- **입력**: `ollamaTag`, `sessionId`(선택)
- **처리**: Ollama `DELETE /api/delete`(`{ model: ollamaTag }`)를 호출하고 `installed_models`의 해당 행에 `removedAt`을 찍는다. 디스크에서 돌려받은 용량을 응답에 담는다. 모델 실행 설정(F4-6 `model_settings`)은 지우지 않는다. 같은 태그를 다시 받으면(예: F1-12 리더보드 제안) 예전 설정이 그대로 쓰인다(2026-12-03 결정).
- **안전장치**: `sessionId`를 보낸 경우, 그 세션이 새로 설치한 모델(`addedBySessionId`가 같음)이 아니면 지우지 않고 `MODEL_NOT_REMOVABLE`. 세션에서 최종 선택된 모델(`chosenOllamaTag`)도 `MODEL_NOT_REMOVABLE`. 설치 모델 탭에서 사용자가 직접 지울 때는 `sessionId` 없이 부르며 확인 창을 거친다.
- 지금 생성 중인 모델이면 `LOCAL_MODEL_BUSY`. 받는 중(줄 서 있거나 받은 뒤 정리 중 포함)인 모델이면 `MODEL_PULL_IN_PROGRESS`. 다른 기능이 건 받기일 수 있어 몰래 취소하지 않는다. Ollama에 없는 태그면 `INSTALLED_NOT_FOUND`(설치 기록도 정리한다). Ollama가 꺼져 있으면 `OLLAMA_UNAVAILABLE`, 응답이 없으면 `OLLAMA_TIMEOUT`.
- **출력**: `{ ollamaTag, freedBytes }`

**화면**: 설치 모델 탭. 모델별 크기·설치일·업데이트 배지, "업데이트 확인" 버튼, "삭제" 버튼(Ollama 모델), 받는 중인 모델의 진행률 막대. hf 행은 "목록에서 빼기" 버튼, 파일이 없으면 "파일 없음" 배지와 "파일 다시 선택"(`installed:selectFile` → `installed:create` → 옛 id `installed:unregister`)

### F4-6 모델 실행 설정

DidimLLMOps 배포 화면의 "백엔드 파라미터"를 참고한다. 모델별로 Ollama 실행 옵션을 저장해 두고 해결 대화(F5-4)와 비교 플레이그라운드(F1-10)에 적용한다.

> **지금 범위(2026-12-14 결정)**: 문맥 길이(`numCtx`) 하나만 만든다. 생성 길이(`numPredict`)·온도(`temperature`)·GPU 레이어 수(`numGpu`)·메모리 유지 시간(`keepAlive`)은 미래 확장이다(13장).
>
> - **문맥 길이만 만드는 이유**: 앱 안에서 사용자가 이 설정을 찾게 되는 상황은 문맥 길이뿐이다. 답이 문맥 길이에 걸려 끊기면(F5-6) 늘릴 방법이 있어야 하고, 늘릴 때 필요 메모리를 판정(F3-4)으로 미리 보여 줄 수 있다. GPU 레이어는 Ollama가 VRAM에 맞춰 자동으로 나누고, 메모리가 부족할 때는 더 작은 모델·양자화를 쓰라는 안내가 있다(F6-4). 나머지 셋은 필요해지는 상황이 앱 안에 없다.
> - **다시 꺼낼 때**: `model_settings`에 열을 더하는 마이그레이션과 `ModelSettings` 키를 더한다. `numGpu`의 상한이 `/api/show`의 `block_count`인지 출력층을 더한 값인지 실기로 확인해야 하고, `keepAlive`는 Ollama 어댑터의 채팅 요청에 `keep_alive` 자리를 더해야 한다. 생성 길이를 더하면 F5-6의 잘림 원인 구분도 함께 더한다.

| 키 (`ModelSettings`) | Ollama 옵션 | 범위              | 기본값(null일 때)                                                                              | 설명                                      |
| -------------------- | ----------- | ----------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `numCtx`             | `num_ctx`   | 1,024 ~ 모델 상한 | 해결 대화는 세션 `intake.contextLength`(최소 8,192), 없으면 8,192. 비교 플레이그라운드는 8,192 | 문맥 길이. 늘리면 KV 캐시 메모리가 커진다 |

- **모델 상한**: `models.json`에 있는 태그면 그 모델의 `maxContext`, 없는 태그(`hf.co/…`, 사용자가 만든 모델)면 Ollama `POST /api/show`의 `model_info`에 있는 `{general.architecture}.context_length`다. 어느 쪽이든 앱 전체의 문맥 길이 최대인 1,048,576(F1-3 입력, F3-4 판정과 같음)을 넘지 않는다.
- `modelSettings:get`: `{ ollamaTag }` → `{ ollamaTag, settings, numCtxRange: { min, max }, modelId, quantization }`. `settings`에서 저장하지 않은 키는 null이다. `max`는 위 모델 상한이고, 카탈로그 밖 모델인데 Ollama가 꺼져 있거나 그 모델이 없으면 null이다(저장된 값은 그대로 돌려준다). `modelId`·`quantization`은 메모리 미리 보기에 넘길 모델과 양자화다. 카탈로그 모델이면 그 변형이고, `hf.co/{저장소}:{양자화}` 태그면 `hf:{저장소}`(태그에 적힌 그대로)와 후보 넓히기(F1-3)가 쓰는 양자화 이름이다(대소문자를 맞춘다, 2026-12-14). 그 밖의 카탈로그 밖 모델과 후보 넓히기가 다루지 않는 양자화(`IQ4_XS` 등)면 둘 다 null이다.
- `modelSettings:set`: `{ ollamaTag, settings }` → `get`과 같은 응답. 부분 업데이트라 없는 키는 그대로 두고, 값이 null이면 기본값으로 되돌린다. 범위를 벗어나면 `VALIDATION_ERROR`. 카탈로그 밖 모델에 값을 넣을 때 Ollama가 꺼져 있으면 `OLLAMA_UNAVAILABLE`(상한을 모르는 값은 저장하지 않는다), Ollama에 그 모델이 없으면 `INSTALLED_NOT_FOUND`다. Ollama가 상한을 알려 주지 않는 모델은 1,048,576까지 받는다. 기본값으로 되돌리기는 Ollama 없이도 된다.
- **태그 비교**: Ollama는 태그의 대소문자와 `:latest` 생략을 같은 모델로 본다. 설정은 처음 저장한 표기로 한 행만 두고, 대소문자·`:latest`만 다른 태그로 읽거나 고쳐도 그 행을 쓴다(설치 기록과 같은 규칙). `user.db`의 `model_settings`에 저장한다.
- **적용 순서**: 모델 설정 → (없으면) 세션 값 → 8,192. F5-4·F1-10의 `num_ctx` 규칙도 이 순서를 따른다. 설정을 읽지 못하면(`user.db` 오류) 기본값으로 이어 간다.
- **테스트에는 적용하지 않는다**: F1-6은 두 모델을 같은 조건으로 재야 하므로 고정 옵션(`temperature: 0`, 세션 문맥 길이)만 쓴다.
- **메모리 미리 보기**: 설정 화면은 `numCtx`를 바꿀 때마다 `get`의 `modelId`·`quantization`으로 `compat:estimate`(F3-4)를 불러 필요 메모리와 판정을 다시 보여 준다. `no`가 되면 저장은 막지 않고 경고만 한다. `modelId`가 null이면 미리 보기 없이 범위만 보여 준다. `hf:` 모델은 Hugging Face에서 모델 정보를 찾으므로, `compat:estimate`가 실패하면(`NETWORK_UNAVAILABLE`·`UPSTREAM_RATE_LIMITED`, 그 양자화를 찾지 못한 `VALIDATION_ERROR`, `MODEL_NOT_FOUND`) 저장은 막지 않고 범위만 보여 준다.
- **앱에서 바꿀 수 없는 설정**: KV 캐시 양자화(`OLLAMA_KV_CACHE_TYPE`), Flash Attention, 동시 요청 수처럼 Ollama 서버 전체에 걸리는 값은 요청마다 바꿀 수 없다. 설정 화면에 "Ollama 환경 변수로 바꿔야 하는 설정"으로 안내만 하고 앱이 바꾸지 않는다.
- 화면: 설치 모델 탭의 모델별 "실행 설정" 버튼, 해결 대화 상단의 모델 이름 옆 톱니바퀴, 답 잘림 안내(F5-6)의 "길이 제한 늘리기".

## 8. 기능 5 · 챗봇 (상담 → 비교 → 해결)

앱의 메인 화면이다. **한 문제 = 한 세션**이고, 한 세션 안에서 대화를 끊지 않고 단계가 이어진다(2026-12-03 결정).

| 단계 `stage` | 누가 답하나                | 하는 일                                            | 기능                |
| ------------ | -------------------------- | -------------------------------------------------- | ------------------- |
| `consult`    | Gemini                     | 문제·목적·언어·문맥 길이 파악                      | F5-2                |
| `compare`    | 앱 (Gemini 추천·결정 포함) | 후보 추천 → 2개 설치 → 테스트 → 결정 → 나머지 삭제 | F5-3, F1, F4-4·F4-5 |
| `solve`      | 고른 로컬 모델 (Ollama)    | 문제 해결 대화                                     | F5-4                |

**한 대화로 이어가는 이유**: 사용자가 Gemini에게 한 설명을 로컬 모델이 그대로 이어받아 다시 설명할 필요가 없고, "왜 이 모델을 골랐는지"가 같은 화면에 남는다. 새 문제가 생기면 새 세션을 만든다. 세션 목록이 문제 단위가 되고, 세션마다 어떤 모델로 풀었는지 남는다.

**화면**

- 왼쪽: 세션 목록(제목, 단계 배지, 사용한 모델, 마지막 수정 시각), "새 대화" 버튼
- 위쪽: 단계 표시줄 `상담 → 비교 → 해결`, 현재 단계 강조
- 가운데: 대화. 메시지마다 답한 주체 배지(`Gemini` / `qwen2.5:14b · 내 PC`). 비교 단계의 추천 카드·설치 진행률·A/B 비교 화면(F1-7)은 대화 안에 카드로 끼워 넣는다
- 단계가 바뀌는 자리에 구분선: "여기부터 qwen2.5:14b가 답합니다 (내 PC에서만 처리)"
- 입력창 위 안내: 상담 단계는 "이 단계의 대화는 Gemini로 전송됩니다", 해결 단계는 "이 대화는 내 PC에서만 처리됩니다"
- 키가 없으면 "새 대화" 대신 추천 마법사(5장)로 시작하고, 결정 뒤 해결 단계 세션을 만든다

### F5-1 대화 세션 만들기·목록·삭제

- `chat:createSession`: `{ ollamaTag? }`. `ollamaTag`가 없으면 `consult` 단계로 만들고, Gemini 키가 없으면 `GEMINI_NOT_CONFIGURED`. `ollamaTag`가 있으면 바로 `solve` 단계로 만든다(추천 마법사에서 넘어올 때, "이 모델로 새 대화"). 설치되지 않은 태그면 `TEST_MODEL_NOT_INSTALLED`.
- 제목은 처음엔 첫 사용자 메시지 앞 30자, Gemini가 `intake.title`을 주면 그것으로 바꾼다.
- `chat:listSessions`: 최근 수정 순 `{ items: ChatSessionSummary[] }` — `id`, `title`, `stage`, `chosenOllamaTag`(null 가능), `createdAt`, `updatedAt`
- `chat:getSession`: `ChatSessionDetail` — 요약 필드 + `intake`(null 가능), `problemSummary`(null 가능), `recommendationId`·`runId`·`decisionId`(null 가능), `messages[]`(ChatMessage, 시간순). 없는 id면 `SESSION_NOT_FOUND`.
- `chat:deleteSession`: 세션과 메시지를 지운다. 설치한 모델은 지우지 않는다. 생성 중이면 먼저 멈춘다.

### F5-2 Gemini 상담 대화

- `consult` 단계에서 `chat:send`(`{ sessionId, text }`, 1~8,000자)를 부르면 Gemini에 보낸다. 사용자 메시지를 먼저 저장하고 `{ userMessageId, assistantMessageId }`를 바로 돌려준다. Gemini 응답은 스트리밍이 아니므로 완성된 답을 `chat:send:chunk` 한 번(`done: true`)으로 보낸다.
- **보내는 것**: 앱 고정 지시문 + 이 세션의 `consult` 단계 메시지 전체 + 선택지 목록(`models.json`에 있는 `purpose`·`language` 값). 내 PC 요약은 상담에는 보내지 않고 F1-3에서 보낸다. 대화가 길면 첫 사용자 메시지와 최근 40개만 보낸다.
- **지시문 요지**: 사용자의 문제를 파악하는 것이 목표다. 필요한 것(목적, 언어, 다룰 글 길이)만 2~4턴 안에 묻는다. 특정 모델을 추천하지 않는다(추천은 F5-3에서 후보 안에서만 한다).
- **응답 형식** (구조화 출력): `{ reply: string, intake: { ready: boolean, title, purpose, language, contextLength, problemSummary } }`. `purpose`·`language`는 보낸 선택지 안의 값만 허용하고, 밖이면 null로 바꾼다. `contextLength`는 8,192~1,048,576으로 자르고 없으면 8,192. 해결 대화의 `num_ctx`에는 다룰 글뿐 아니라 지시문·문제 요약·이전 대화·답이 함께 들어가는데, Gemini는 글 길이만 어림해 작게 잡는 일이 많아(2026-12-12 실측: A4 두 장 → 3,000) 최소값을 8,192로 둔다. 이보다 작게 저장된 예전 세션도 추천(F5-3)과 해결(F5-4)에서 8,192로 올려 쓴다. `problemSummary`는 최대 2,000자.
- `intake.ready`가 true이고 `purpose`가 있으면 세션의 `intake`·`problemSummary`를 갱신하고, 화면은 답 아래에 "이 내용으로 모델 추천 받기" 버튼을 띄운다. 사용자는 계속 대화해도 되고 최신 `intake`가 쓰인다.
- **실패**: 오류를 IPC 응답이 아니라 어시스턴트 메시지의 `error`에 남긴다(값은 5장 `fallbackReason` 표: `NO_KEY`·`OFFLINE`·`KEY_INVALID`·`RATE_LIMITED`·`TIMEOUT`·`BAD_RESPONSE`). 화면은 "다시 시도"와 "추천 마법사로 계속" 버튼을 보여 준다.
- 한 세션에서 생성 중에 다시 보내면 `CHAT_BUSY`. 취소는 `chat:send:cancel`(Gemini 요청은 응답을 버린다).

### F5-3 상담 내용으로 추천 받기·비교

- `chat:recommend`: `{ sessionId, limit?, hardware? }`. `hardware`를 생략하면 저장된 PC 사양(F3-1)을 쓰고, 둘 다 없으면 `VALIDATION_ERROR`(`recommend:create`와 같다). `intake.ready`가 아니거나 `consult`·`compare` 단계가 아니면 `CHAT_STAGE_INVALID`. 세션 `intake`의 `purpose`·`language`·`contextLength`와 `problemSummary`로 F1-3을 `expandCandidates: true`로 부르고(온라인이면 Hugging Face 후보까지 넓힌다), `recommendationId`를 세션에 저장한 뒤 단계를 `compare`로 바꾼다. 응답은 F1-3의 `RecommendationResponse`이며, 같은 내용을 추천 카드 메시지(`kind: recommendation`)로 대화에 남긴다. 다시 부르면 새 추천으로 바꾼다.
- `chat:startCompare`: `{ sessionId, ollamaTags }`(이번 추천 후보 중 1~2개, 기본은 화면에서 1·2순위). 후보 밖이면 `VALIDATION_ERROR`. 처리 순서:
  1. 설치되지 않은 모델들의 파일 크기 합으로 디스크 여유 공간을 확인한다. 부족하면 `DISK_SPACE_INSUFFICIENT`로 아무것도 시작하지 않는다.
  2. 없는 모델을 순서대로 받는다(F4-4, `sessionId` 포함).
  3. 다 받으면 F1-6을 `mode: auto`, `sessionId`와 함께 실행하고 `runId`를 세션에 저장한다.
  - 바로 `{ jobId }`를 돌려주고, 진행은 기존 이벤트(`installed:pull:progress`, `test:run:progress`)와 단계 이벤트 `chat:compare:progress`(`sessionId`, `jobId`, `step`: `pull`/`test`/`done`/`failed`/`cancelled`, `runId`)로 보낸다. 취소는 `chat:startCompare:cancel`(진행 중인 받기·테스트를 멈춘다. 이미 받은 모델은 남기고 화면이 삭제를 묻는다).
- 테스트가 끝나면 화면은 대화 안에 A/B 비교 화면(F1-7)을 띄우고, "최종 결정"에서 `recommend:decide`(F1-8)를 `sessionId`와 함께 부른다. 결정 id를 세션에 저장하고(`decisionId`), 결정 결과를 대화에 남긴 뒤 삭제 확인(F1-8 "결정 뒤 정리")으로 이어진다.
- 후보가 1개뿐이면 그 모델만 받아 테스트하고, 결정 단계 없이 해결 단계로 넘어갈 수 있다.

### F5-4 고른 로컬 모델로 이어서 해결

- `chat:startSolve`: `{ sessionId, ollamaTag }`. 보통 F1-8이 고른 모델이지만, 이번에 테스트한 다른 모델을 골라도 된다. 설치되지 않았으면 `TEST_MODEL_NOT_INSTALLED`. 단계를 `solve`로 바꾸고 `chosenOllamaTag`를 저장한 뒤 구분선 메시지(`kind: handoff`)를 남긴다. 해결 중에 다시 불러 모델을 바꿀 수 있다(새 구분선).
- **넘겨주는 것**: 상담 대화 전체가 아니라 `problemSummary`만 시스템 지시문에 넣는다. 로컬 모델은 문맥 길이가 짧아 긴 대화를 넣으면 느려지거나 잘리기 때문이다. 화면은 구분선에 "Gemini가 정리한 문제 요약을 넘겼습니다"와 요약 펼쳐 보기를 둔다.
- `solve` 단계의 `chat:send`는 Ollama `POST /api/chat`을 `stream: true`로 부른다. 보내는 메시지는 시스템 지시문 + 이 세션의 해결 단계 메시지. 옵션 `num_ctx`는 고른 모델의 실행 설정(F4-6) 값, 없으면 세션 `intake.contextLength`(없으면 8,192, 최소 8,192)로 지정한다(Ollama 기본 문맥 길이가 작을 수 있다).
- **문맥 넘침**: 직전 응답의 `prompt_eval_count` + 새 메시지 길이로 어림해 `num_ctx`를 넘으면, 시스템 지시문은 두고 오래된 해결 단계 메시지부터 빼고 보낸다. 화면에 "앞 대화 일부를 모델이 보지 못합니다" 표시.
- 조각은 `chat:send:chunk`(`sessionId`, `messageId`, `text`, `done`)로 보낸다. 토큰 사이 30초 무응답이면 멈추고 메시지 `error`를 `OLLAMA_TIMEOUT`으로 남긴다. 첫 토큰까지는 모델 로딩 때문에 3분까지 기다린다. 취소는 `chat:send:cancel`(받은 데까지 저장, `finishReason: cancelled`). Ollama가 꺼져 있으면 `OLLAMA_UNAVAILABLE`. 테스트(F1-6)나 플레이그라운드(F1-10)가 생성 중이면 `LOCAL_MODEL_BUSY`.

### F5-5 메시지별 추론 기록

DidimLLMOps의 "추론 모니터링(trace)"을 참고해, 어시스턴트 메시지마다 아래 값을 저장하고 메시지를 누르면 상세 패널로 보여 준다. 이 기록이 F6-3 사용량 통계의 원본이다.

| 필드 (`ChatMessage`)                 | 설명                                                                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `sessionId`, `role`, `content` | `role`: `user` / `assistant` / `system`                                                                                                                                           |
| `kind`                               | `text` / `recommendation` / `compare` / `decision` / `handoff`                                                                                                                    |
| `stage`                              | 메시지가 생긴 단계                                                                                                                                                                |
| `provider`, `model`                  | `gemini` / `ollama`, 모델 이름(사용자 메시지는 null)                                                                                                                              |
| `promptTokens`, `completionTokens`   | Ollama `prompt_eval_count`·`eval_count`, Gemini 응답 `usage`의 `total_input_tokens`·(`total_output_tokens` + `total_thought_tokens`, 생각 토큰도 출력 요금이라 더함). 없으면 null |
| `ttftMs`, `latencyMs`, `loadMs`      | 첫 토큰까지·전체 시간, Ollama 모델 로딩 시간(`load_duration`, Gemini는 null)                                                                                                      |
| `tokensPerSec`                       | `eval_count ÷ eval_duration` (Gemini는 null)                                                                                                                                      |
| `options`                            | 보낸 옵션(`num_ctx`, `temperature` 등). 문맥 넘침(F5-4)으로 오래된 메시지를 빼고 보냈으면 뺀 개수 `droppedMessages`도 담는다                                                      |
| `finishReason`, `error`              | `stop` / `length` / `cancelled` / `error`, 오류 코드(null 가능)                                                                                                                   |
| `createdAt`                          |                                                                                                                                                                                   |

### F5-6 답 잘림 안내

로컬 모델은 생성 길이 제한이나 문맥 길이에 걸려 답이 중간에 끊기는 일이 잦다. DidimLLMOps 서빙 지표의 "Finish Reason"을 참고해, 끊긴 답을 사용자에게 알린다.

- **판정**: Ollama 응답의 `done_reason`이 `length`면 F5-5 `finishReason`을 `length`로 저장한다. 앱은 생성 길이 한도(`num_predict`)를 보내지 않으므로 원인을 나누지 않고 문맥 길이로 안내한다(F4-6 "지금 범위").
- **화면**: 끊긴 답 아래에 "답이 길이 제한으로 끊겼어요" 안내와 버튼 두 개를 둔다.
  - "이어서 쓰기": 같은 세션에 "이어서 계속 작성해 줘"를 사용자 메시지로 보낸다(`chat:send`).
  - "길이 제한 늘리기": F4-6 실행 설정 화면을 그 모델의 `numCtx` 항목에 맞춰 연다. 늘리면 필요 메모리 미리 보기가 함께 뜬다.
- 비교 플레이그라운드(F1-10)와 테스트(F1-6)의 응답도 같은 기준으로 "잘림" 표시를 붙인다. 테스트에서 잘린 응답이 많으면 결과 화면에 "잘린 응답 n개"를 표시해 점수 해석을 돕는다.
- 대시보드 사용량(F6-3)에 기간별 잘린 응답 수를 함께 센다.

## 9. 기능 6 · 대시보드

로컬 모델이 내 PC 자원을 어떻게 쓰는지 한 화면에서 본다. DidimLLMOps의 "통합 대시보드"와 "GPU 서버별 자원 관리"를 PC 한 대 규모로 줄인 것이다. 서버 목록·배포·파인튜닝 요약은 없다.

**화면**

- 위: 요약 카드 4개 — 설치 모델 수, 지금 메모리에 올라간 모델 수, 진행 중 세션 수(해결 단계), 완료된 테스트 수
- 왼쪽: 게이지(CPU 사용률, RAM 사용량, GPU 사용률, VRAM 사용량)와 최근 30분 꺾은선 그래프
- 오른쪽: 추론 사용량 막대 그래프(F6-3)와 기간 선택(15분 / 1시간 / 24시간 / 7일)
- 아래: 실행 중인 모델 표(F6-2)
- 측정할 수 없는 값은 0이 아니라 "이 PC에서는 측정할 수 없음"으로 표시한다

### F6-1 실시간 자원 모니터링

- Main은 앱이 켜져 있는 동안 5초 간격으로 샘플을 모아 **최근 30분을 메모리에만** 보관한다(`user.db`에 저장하지 않음, 앱을 끄면 사라짐). 대시보드를 열기 전 상황도 볼 수 있게 하기 위해서다.
- `dashboard:start`: `{ intervalMs? }`(1,000~10,000, 기본 2,000). 지금까지의 버퍼(`{ samples: ResourceSample[] }`)를 돌려주고, 이후 `intervalMs` 간격으로 이벤트 `dashboard:metrics`(ResourceSample)를 보낸다. 이미 시작했으면 간격만 바꾼다. `dashboard:stop`이나 창이 최소화되면 push를 멈추고 5초 수집으로 돌아간다.
- **ResourceSample**: `at`, `cpuLoadPct`, `ramUsedBytes`, `ramTotalBytes`, `gpus[]`(`name`, `utilPct`, `vramUsedBytes`, `vramTotalBytes`, `temperatureC`, 모두 null 가능), `ollama`(`cpuPct`, `memBytes`, null 가능), `loadedModels[]`(F6-2), `diskFreeBytes`(Ollama 모델 폴더가 있는 디스크, 60초마다 갱신)
- **출처**: `systeminformation`의 `currentLoad()`, `mem()`, `graphics()`(NVIDIA는 내부적으로 `nvidia-smi` 사용), `processes()`(Ollama 프로세스, 비용이 커서 10초마다), `fsSize()`
- **OS·GPU별 한계**
  - NVIDIA: 사용률·VRAM·온도 모두 가능
  - AMD·Intel: 기기와 드라이버에 따라 일부만 가능, 없으면 null
  - Apple Silicon: GPU 사용률·온도는 관리자 권한(`powermetrics`)이 필요해 **측정하지 않는다**(앱은 관리자 권한을 요구하지 않는다). 통합 메모리라 VRAM 칸 대신 "모델이 쓰는 메모리"(F6-2의 크기 합)를 보여 준다

### F6-2 실행 중인 모델과 GPU/CPU 분배

- 샘플마다 Ollama `GET /api/ps`로 메모리에 올라간 모델을 읽는다: `ollamaTag`, `sizeBytes`, `sizeVramBytes`, `gpuPct`(`sizeVramBytes ÷ sizeBytes`), `expiresAt`(이 시각에 자동으로 내려감)
- `gpuPct`가 100% 미만이면 "일부가 CPU에서 실행되어 느려질 수 있음" 경고를 띄운다(F3-4 `tight` 판정과 같은 상황).
- 표의 "메모리에서 내리기" 버튼은 `ollama:unload`(`{ ollamaTag }`)를 부른다. Main이 `POST /api/generate`에 `keep_alive: 0`으로 보내 내린다. 생성 중인 모델이면 `LOCAL_MODEL_BUSY`.
- Ollama가 꺼져 있으면 `loadedModels`를 빈 배열로 두고 화면에 "Ollama 꺼짐"을 표시한다(오류 아님).

### F6-3 추론 사용량 통계

- `dashboard:usage`: `{ range }`(`15m` / `1h` / `24h` / `7d`). F5-5 메시지 기록과 F1-6 테스트 결과를 시간 구간별로 모아 돌려준다.
- **출력** (`UsageResponse`): `buckets[]`(`at`, `requests`, `promptTokens`, `completionTokens`, `avgTokensPerSec`, `avgTtftMs`, `truncated`(잘린 응답 수, F5-6)), `totals`(같은 필드), `byModel[]`(`provider`, `model`, `requests`, `completionTokens`, `avgTokensPerSec`). 구간 크기는 `15m`=1분, `1h`=5분, `24h`=1시간, `7d`=1일.
- Gemini 요청은 `provider: gemini`로 따로 센다(토큰 수를 모르면 요청 수만).
- **막대**: 내 PC 시간대 기준으로 구간 경계에 맞춘다(1일 막대는 자정부터). 막대 수는 15·12·24·7개이고, 마지막 막대는 지금이 들어 있는 진행 중 구간이다. 빈 구간도 0으로 넣는다. `at`은 구간 시작 시각이다.
- **세는 방법**: `chat_messages`는 `provider`가 있는 행(답한 메시지)만, `test_results`는 문항 한 줄을 요청 하나(`provider: ollama`, `model`은 `ollama_tag`)로 센다. 오류·멈춘 응답도 요청 수에 들어간다. 토큰 수는 아는 값만 더하고, 평균(`avgTokensPerSec`, `avgTtftMs`)은 값이 있는 응답만으로 내며 없으면 null이다(소수 첫째 자리).
- **한계**: 테스트 결과는 토큰 수·첫 토큰 시간을 저장하지 않아 요청 수·생성 속도·잘림(`finish_reason`, 0006부터)만 들어간다. 맞춤 테스트의 Gemini 출제·채점과 추천(F1-3·F1-4·F1-8)의 Gemini 호출은 기록이 없어 세지 않는다.
- `byModel`은 요청 수가 많은 순이다. user.db를 열지 못했으면 `INTERNAL_ERROR`.

### F6-4 Ollama 로그 보기

DidimLLMOps의 "배포 로그 관리"를 참고한다. 모델이 메모리 부족 등으로 뜨지 않을 때 원인은 Ollama 서버 로그에만 남으므로, 앱 안에서 바로 본다.

- `ollama:logs`: `{ fromOffset? }` → `{ source, path, text, nextOffset, reset }`. 처음 부르면 마지막 500줄을, `fromOffset`을 주면 그 뒤에 추가된 내용만 돌려준다. 화면은 로그 탭이 열려 있는 동안 2초마다 부른다(실시간 꼬리 보기).
- **이어 읽기 위치** (2026-12-12 결정): `fromOffset`·`nextOffset`은 화면이 해석하지 않는 문자열이다. 받은 `nextOffset`을 다음 요청의 `fromOffset`으로 그대로 넘긴다. Main은 파일이면 파일 ID와 바이트 위치(`f:{ino}:{pos}`), 저널이면 journald 커서(`j:{cursor}`)를 담는다.
- **`reset`**: 로그가 교체(Ollama는 시작할 때 `server.log`를 `server-1.log`로 돌린다)되거나 줄었거나, 커서가 사라졌거나, 한 번에 1MB보다 많이 밀렸으면 이어 읽지 않고 마지막 500줄을 `reset: true`로 돌려준다. 화면은 보여 주던 내용을 비우고 `text`로 바꾼다.
- `text`는 끝난 줄만 담는다. 쓰는 중인 마지막 줄은 다음 요청에 나온다.
- **로그 위치** (Main이 OS별로 정하며 렌더러는 경로를 넘기지 않는다)
  - `darwin`: `~/.ollama/logs/server.log`
  - `win32`: `%LOCALAPPDATA%\Ollama\server.log`
  - `linux`: systemd 서비스로 설치했으면 `journalctl -u ollama --no-pager`로 읽고(`source: journal`), 권한이 없거나 서비스가 아니면 `LOG_UNAVAILABLE`과 함께 "터미널에서 `ollama serve`로 실행했다면 그 터미널에 로그가 나옵니다" 안내. 권한이 없을 때(journalctl이 다른 사용자·시스템 메시지를 볼 수 없다고 알릴 때)는 `systemd-journal` 그룹에 추가하는 방법(`sudo usermod -aG systemd-journal $USER` 후 다시 로그인)도 메시지에 함께 담는다. 앱이 sudo나 권한 상승을 하지는 않는다(2026-12-12 결정)
- **화면**: 대시보드의 "Ollama 로그" 탭. `ERROR`·`WARN` 줄 색 구분, 레벨 필터, 검색. 메모리 부족을 뜻하는 문구(`out of memory`, `cudaMalloc failed`, `insufficient memory` 등)가 보이면 위쪽에 "메모리가 부족해 모델을 올리지 못했어요. 실행 설정에서 문맥 길이를 줄여 보세요"(F4-6 링크)를 띄운다.
- 읽기만 한다. 로그를 지우거나 고치지 않고, 앱 밖으로 보내지 않는다.

## 10. IPC 채널 명세

렌더러는 HTTP를 쓰지 않고 preload가 노출한 `window.fitlm` API만 호출한다. 채널은 요청-응답 56개, 푸시 이벤트 7개다(2026-12-03에 요청-응답 25개, 이벤트 4개 추가).

**규칙**

- 채널 이름: `도메인:동작` (예: `models:list`). 푸시 이벤트는 `도메인:동작:이벤트` (예: `test:run:progress`)
- 요청-응답은 `ipcRenderer.invoke` / `ipcMain.handle`, 푸시는 `webContents.send`
- 모든 응답은 `IpcResult<T>`다. 성공은 `{ ok: true, data }`, 실패는 `{ ok: false, code, message }`. 핸들러는 예외를 던지지 않는다.
- 필드는 camelCase. 채널 이름과 타입은 `src/shared/ipc.ts` 한 곳에 정의하고 Main·preload·렌더러가 같이 import한다.
- Main은 들어온 값을 런타임 검증(예: zod)하고, 실패하면 `VALIDATION_ERROR`.
- 용량 필드는 정수 바이트(`*Bytes`), 메모리 대역폭은 정수 바이트/초(`bandwidthBytesPerSec`, 십진 `GB/s × 10⁹`)로 주고받으며, 화면 표시와 수동 입력 변환은 용량 `GiB(1024³)`·대역폭 `GB/s(10⁹)` 기준으로 렌더러에서 처리한다.

| 채널                        | 방식   | 요청                                                                                            | 응답 `data`                                                                      |
| --------------------------- | ------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `hardware:detect`           | invoke | `{ force?: boolean }`                                                                           | HardwareProfile                                                                  |
| `hardware:saveOverride`     | invoke | `{ gpuId?, availableBytes? }` 또는 `null`(해제)                                                 | HardwareProfile                                                                  |
| `hardware:getConsent`       | invoke | 없음                                                                                            | `{ granted: boolean \| null }`                                                   |
| `hardware:setConsent`       | invoke | `{ granted: boolean }`                                                                          | `null` (false면 저장된 사양 삭제)                                                |
| `gpus:list`                 | invoke | `{ q?: string }`                                                                                | `{ items: GpuInfo[] }`                                                           |
| `compat:estimate`           | invoke | `{ modelId, quantizations, contextLengths, hardware? }`                                         | CompatibilityResponse                                                            |
| `models:list`               | invoke | `{ purpose?, language? }`                                                                       | `{ items: ModelSummary[] }`                                                      |
| `models:get`                | invoke | `{ modelId }`                                                                                   | ModelDetail                                                                      |
| `recommend:create`          | invoke | `{ purpose, language?, contextLength?, limit?, hardware?, problemSummary?, expandCandidates? }` | RecommendationResponse                                                           |
| `recommend:explain`         | invoke | `{ recommendationId }`                                                                          | ExplanationResponse                                                              |
| `recommend:explain:chunk`   | event  | —                                                                                               | `{ recommendationId, text }`                                                     |
| `recommend:explain:cancel`  | invoke | `{ recommendationId }`                                                                          | `null`                                                                           |
| `recommend:decide`          | invoke | `{ recommendationId, runId, sessionId? }`                                                       | DecisionResponse                                                                 |
| `gemini:status`             | invoke | —                                                                                               | `{ configured, encryptionAvailable }`                                            |
| `gemini:setKey`             | invoke | `{ apiKey }`                                                                                    | `null`                                                                           |
| `gemini:clearKey`           | invoke | —                                                                                               | `null`                                                                           |
| `settings:get`              | invoke | `{ key }`                                                                                       | `{ key, value }` (없으면 `value: null`)                                          |
| `settings:set`              | invoke | `{ key, value }` (`value: null`이면 기본값으로 되돌림)                                          | `null`                                                                           |
| `ollama:status`             | invoke | —                                                                                               | `{ installed, running, version? }`                                               |
| `ollama:openDownload`       | invoke | —                                                                                               | `null`                                                                           |
| `test:run`                  | invoke | `{ modelTags, purpose, itemCount?, mode?, sessionId?, testSetId? }`                             | `{ runId, mode }`                                                                |
| `test:run:progress`         | event  | —                                                                                               | `{ runId, ollamaTag, done, total }`                                              |
| `test:run:cancel`           | invoke | `{ runId }`                                                                                     | `null`                                                                           |
| `test:getResult`            | invoke | `{ runId }`                                                                                     | TestRunResult                                                                    |
| `test:listRuns`             | invoke | —                                                                                               | `{ items: TestRunResult[] }`                                                     |
| `leaderboard:fetch`         | invoke | —                                                                                               | `Snapshot` 또는 `{ created: false }`                                             |
| `leaderboard:listSnapshots` | invoke | —                                                                                               | `{ items: Snapshot[] }`                                                          |
| `leaderboard:diff`          | invoke | `{ from?, to? }`                                                                                | LeaderboardDiffResponse                                                          |
| `installed:scan`            | invoke | —                                                                                               | `{ items: InstalledModel[] }`                                                    |
| `installed:list`            | invoke | —                                                                                               | `{ items: InstalledModel[] }`                                                    |
| `installed:selectFile`      | invoke | —                                                                                               | `{ filePath }` 또는 `null`(취소)                                                 |
| `installed:create`          | invoke | `{ modelId, quantization, revisionSha?, hfRepoId?, filePath }`                                  | `{ item: InstalledModel, created }`                                              |
| `installed:unregister`      | invoke | `{ installedId }`                                                                               | `null`                                                                           |
| `installed:checkUpdate`     | invoke | `{ installedId }`                                                                               | UpdateCheckResponse                                                              |
| `installed:pull`            | invoke | `{ ollamaTag, sessionId? }`                                                                     | `{ jobId }`                                                                      |
| `installed:pull:progress`   | event  | —                                                                                               | `{ jobId, ollamaTag, completedBytes?, totalBytes?, status, code? }`              |
| `installed:pull:cancel`     | invoke | `{ jobId }`                                                                                     | `null`                                                                           |
| `installed:remove`          | invoke | `{ ollamaTag, sessionId? }`                                                                     | `{ ollamaTag, freedBytes }`                                                      |
| `compare:send`              | invoke | `{ modelTags, prompt, system?, sessionId? }`                                                    | `{ compareId }`                                                                  |
| `compare:send:chunk`        | event  | —                                                                                               | `{ compareId, ollamaTag, text, done, stats? }`                                   |
| `compare:send:cancel`       | invoke | `{ compareId }`                                                                                 | `null`                                                                           |
| `chat:createSession`        | invoke | `{ ollamaTag? }`                                                                                | ChatSessionDetail                                                                |
| `chat:listSessions`         | invoke | —                                                                                               | `{ items: ChatSessionSummary[] }`                                                |
| `chat:getSession`           | invoke | `{ sessionId }`                                                                                 | ChatSessionDetail                                                                |
| `chat:deleteSession`        | invoke | `{ sessionId }`                                                                                 | `null`                                                                           |
| `chat:send`                 | invoke | `{ sessionId, text }`                                                                           | `{ userMessageId, assistantMessageId }`                                          |
| `chat:send:chunk`           | event  | —                                                                                               | `{ sessionId, messageId, text, done, message? }` (`done`이면 저장된 ChatMessage) |
| `chat:send:cancel`          | invoke | `{ sessionId }`                                                                                 | `null`                                                                           |
| `chat:recommend`            | invoke | `{ sessionId, limit?, hardware? }`                                                              | RecommendationResponse                                                           |
| `chat:startCompare`         | invoke | `{ sessionId, ollamaTags }`                                                                     | `{ jobId }`                                                                      |
| `chat:compare:progress`     | event  | —                                                                                               | `{ sessionId, jobId, step, runId? }`                                             |
| `chat:startCompare:cancel`  | invoke | `{ jobId }`                                                                                     | `null`                                                                           |
| `chat:startSolve`           | invoke | `{ sessionId, ollamaTag }`                                                                      | ChatSessionDetail                                                                |
| `ollama:unload`             | invoke | `{ ollamaTag }`                                                                                 | `null`                                                                           |
| `dashboard:start`           | invoke | `{ intervalMs? }`                                                                               | `{ samples: ResourceSample[] }`                                                  |
| `dashboard:metrics`         | event  | —                                                                                               | ResourceSample                                                                   |
| `dashboard:stop`            | invoke | —                                                                                               | `null`                                                                           |
| `dashboard:usage`           | invoke | `{ range }`                                                                                     | UsageResponse                                                                    |
| `models:getCard`            | invoke | `{ modelId }`                                                                                   | ModelCard                                                                        |
| `testSets:save`             | invoke | `{ runId, name }`                                                                               | TestSet                                                                          |
| `testSets:list`             | invoke | —                                                                                               | `{ items: TestSet[] }`                                                           |
| `testSets:delete`           | invoke | `{ testSetId }`                                                                                 | `null`                                                                           |
| `testSets:suggest`          | invoke | —                                                                                               | `{ items: TestSetSuggestion[] }`                                                 |
| `modelSettings:get`         | invoke | `{ ollamaTag }`                                                                                 | ModelSettingsResponse                                                            |
| `modelSettings:set`         | invoke | `{ ollamaTag, settings }`                                                                       | ModelSettingsResponse                                                            |
| `ollama:logs`               | invoke | `{ fromOffset? }`                                                                               | `{ source, path, text, nextOffset, reset }`                                      |

**받기 진행 이벤트** (`installed:pull:progress`)

- `status`는 문자열이다. 끝 값은 `success`(성공, Ollama가 보낸 마지막 줄), `cancelled`(취소), `failed`(실패) 셋이고, 취소·실패는 Main이 같은 모양의 이벤트를 한 번 더 보낸다. 실패에는 `code`(11장 에러 코드)가 따라온다.
- 그 밖의 값(`pulling manifest` 등)은 Ollama가 보낸 진행 단계 문구라 화면 판단에 쓰지 않는다.
- 설치 모델 탭(`installed:pull`)과 챗봇 비교(F5-3)가 같은 이벤트를 쓴다.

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

## 11. 데이터 모델과 에러 코드

저장소는 두 가지로 나눈다. 팀이 관리하는 **기준 데이터는 JSON 파일**로 앱에 묶어 읽기 전용으로 배포하고, **사용자 데이터는 SQLite(`user.db`)**로 각자 PC에만 저장한다. 기준 데이터는 앱 업데이트 때 새 값으로 바뀐다. 이렇게 나눈 이유와 테이블 DDL·마이그레이션 규칙은 [`docs/db-schema.md`](db-schema.md)에 있다.

| DB                           | 위치                                             | 테이블                                                                                                                                                                                                                                                                                         | 갱신 방법                                                                 |
| ---------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 기준 데이터 JSON (읽기 전용) | `src/main/seed/*.json` (Vite가 Main 번들에 포함) | `models.json`(양자화 목록 `variants` 포함), `test-items.json`, `gpus.json`(F3에서 추가)                                                                                                                                                                                                        | 팀이 PR로 수정(`models.json`은 `npm run seed:models`로 생성) 후 앱 재배포 |
| `user.db`                    | `app.getPath('userData')`                        | `hardware_profile`, `recommendations`, `recommendation_candidates`, `recommendation_decisions`, `test_runs`, `test_results`, `leaderboard_snapshots`, `leaderboard_entries`, `installed_models`, `settings`, `chat_sessions`, `chat_messages`, `test_sets`, `test_set_items`, `model_settings` | 앱이 실행 중 기록                                                         |

**웹 버전 대비 추가·변경**

| 엔티티                    | 필드                                                                                                                                             | 변경      | 이유                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------------------------------------------- |
| models                    | `numLayers`, `numKvHeads`, `headDim`                                                                                                             | 추가      | KV 캐시 계산(F3-4)                             |
| test_items                | `id`, `purpose`, `benchmark`, `question`, `choices`, `answer`                                                                                    | 신규      | 모델 테스트(F1-6)                              |
| test_runs, test_results   | 실행 단위·문항 단위 결과                                                                                                                         | 신규      | 테스트 결과 조회(F1-7)                         |
| HardwareProfile           | `gpus[]`, `cpuModel`, `os`                                                                                                                       | 추가      | 정확한 사양 조회                               |
| HardwareProfile           | `ramIsLowerBound`                                                                                                                                | 삭제      | 브라우저 8GB 제한이 없음                       |
| HardwareProfile           | `confidence`                                                                                                                                     | 값 변경   | `detected` / `partial` / `manual`              |
| InstalledModel            | `ollamaTag`, `source`, `sizeBytes`, `filePath`, `removedAt`                                                                                      | 추가      | 자동 감지(F4-1)                                |
| InstalledModel            | `modelId`                                                                                                                                        | null 허용 | 번들 DB에 없는 로컬 설치 모델                  |
| InstalledModel            | `fileFound`                                                                                                                                      | 추가      | 수동 등록 파일이 사라졌는지 표시(F4-2)         |
| InstalledModel            | `hfRepoId`                                                                                                                                       | 추가      | 수동 등록 파일의 출처 저장소(F4-2·F4-3)        |
| UpdateCheckResponse       | `undeterminedReason`                                                                                                                             | 추가      | 판정하지 못한 이유(F4-3)                       |
| UpdateCheckResponse       | `downloadSizeBytes`                                                                                                                              | null 허용 | 셀 수 없는 Ollama 받을 크기(F4-3)              |
| GpuInfo                   | `id`                                                                                                                                             | null 허용 | 번들 DB에 없는 감지 GPU                        |
| 용량·대역폭 필드          | `*Bytes`, `bandwidthBytesPerSec`                                                                                                                 | 단위 변경 | 정수 바이트 통일(표시는 렌더러 처리)           |
| ScoreEntry, ScoreChange   | `modelId`                                                                                                                                        | null 허용 | 번들 DB에 없는 리더보드 모델                   |
| recommendations           | `source`, `fallbackReason`, `summary`                                                                                                            | 추가      | Gemini 추천·대체 기록(F1-3, 마이그레이션 0002) |
| recommendation_candidates | `reason`                                                                                                                                         | 추가      | Gemini가 준 후보별 이유(F1-3)                  |
| recommendation_decisions  | 추천·실행별 최종 결정                                                                                                                            | 신규      | 테스트 결과로 최종 결정(F1-8)                  |
| settings                  | `geminiApiKey`(safeStorage 암호문)                                                                                                               | 추가      | 사용자 Gemini 키(F1-9)                         |
| chat_sessions             | `id`, `title`, `stage`, `intake`(JSON), `problemSummary`, `recommendationId`, `runId`, `decisionId`, `chosenOllamaTag`, `createdAt`, `updatedAt` | 신규      | 챗봇 세션(F5-1~F5-4, 마이그레이션 0003)        |
| chat_messages             | F5-5 `ChatMessage` 필드 전체                                                                                                                     | 신규      | 대화와 추론 기록(F5-2·F5-5, F6-3 통계 원본)    |
| test_runs                 | `mode`, `fallbackReason`, `sessionId`                                                                                                            | 추가      | 맞춤·기본 테스트 구분(F1-6)                    |
| test_results              | `question`, `score`, `judgeReason`                                                                                                               | 추가      | 맞춤 테스트 문항·Gemini 채점(F1-6)             |
| installed_models          | `addedBySessionId`                                                                                                                               | 추가      | 비교 후 삭제 대상 구분(F4-4·F4-5)              |
| test_results              | `criteria`(JSON: `accuracy`·`completeness`·`instruction`·`fluency`)                                                                              | 추가      | 항목별 채점·레이더 차트(F1-6·F1-7)             |
| test_sets, test_set_items | 세트(`name`, `purpose`, `problemSummary`, `baselineOllamaTag`, `sourceRunId`)와 문항(`question`, `rubric`)                                       | 신규      | 문항 세트 재사용(F1-12)                        |
| test_runs                 | `testSetId`                                                                                                                                      | 추가      | 세트로 돌린 실행 구분(F1-12)                   |
| test_results              | `rubric`                                                                                                                                         | 추가      | 세트 저장·다시 채점(F1-12)                     |
| test_results              | `finishReason`                                                                                                                                   | 추가      | 테스트 응답 잘림 표시·통계(F5-6, F6-3)         |
| model_settings            | `ollamaTag`(PK), `numCtx`, `updatedAt`                                                                                                           | 신규      | 모델 실행 설정(F4-6)                           |

대시보드 자원 샘플(F6-1)은 메모리에만 두고 테이블을 만들지 않는다. 모델 카드(F1-11)는 테이블이 아니라 `userData/cache/model-cards/` 파일 캐시다. F1-3 후보 넓히기로 받은 Hugging Face 모델 정보도 테이블 없이 `userData/cache/hf-candidates/` 파일 캐시에 두고, 추천 후보로 저장할 때는 `recommendation_candidates.model_id`에 `hf:{저장소}` id를 쓴다. 위 추가 테이블·필드의 DDL은 [`docs/db-schema.md`](db-schema.md)에 있다. 챗봇·테스트 방식은 6.8장(마이그레이션 `0003-chat`), 2차 추가분은 6.9장(기능별 마이그레이션, 7장)이다.

**에러 코드** (`IpcResult.code`)

| 코드                         | 상황                                                         | 화면 처리                                            |
| ---------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| `VALIDATION_ERROR`           | 요청 값 형식 오류                                            | 개발 중에만 보이는 오류(사용자 입력은 표 아래)       |
| `MODEL_NOT_FOUND`            | 없는 `modelId`                                               | 목록으로 돌아감                                      |
| `GPU_NOT_FOUND`              | 없는 `gpuId`                                                 | GPU 목록 새로고침 후 다시 선택                       |
| `RECOMMENDATION_NOT_FOUND`   | 없는 `recommendationId`                                      | 다시 추천                                            |
| `TEST_MODEL_NOT_INSTALLED`   | 테스트·비교(F1-10)할 모델이 Ollama에 없음                    | 설치(F4-4) 버튼 표시                                 |
| `TEST_RUN_NOT_FOUND`         | 없는 `runId`                                                 | 실행 목록 새로고침                                   |
| `TEST_RUN_IN_PROGRESS`       | 다른 테스트가 이미 실행 중                                   | 실행 중인 테스트로 이동하거나 취소 후 재시도         |
| `GEMINI_KEY_INVALID`         | Gemini가 입력한 키를 거부                                    | 키 다시 입력 안내                                    |
| `SECURE_STORAGE_UNAVAILABLE` | OS 보안 저장소를 쓸 수 없어 키를 저장하지 못함               | 키 저장 불가 안내(규칙 기반 추천은 계속 사용)        |
| `SNAPSHOT_NOT_FOUND`         | 없는 스냅샷 id                                               | 스냅샷 다시 선택                                     |
| `INSTALLED_NOT_FOUND`        | 없거나 삭제된 `installedId`, Ollama에 없는 삭제할 태그(F4-5) | 목록 새로고침                                        |
| `FILE_NOT_FOUND`             | 없는 파일 경로·접근 불가                                     | 파일 경로 다시 선택 안내                             |
| `HARDWARE_DETECT_FAILED`     | 사양 조회 실패                                               | GPU 직접 선택 화면                                   |
| `HARDWARE_CONSENT_REQUIRED`  | 하드웨어 정보 수집에 동의하지 않아 자동 감지할 수 없음       | 동의 안내 또는 사양 직접 입력 화면                   |
| `OLLAMA_UNAVAILABLE`         | Ollama 미실행·미설치                                         | 설치·실행 안내                                       |
| `OLLAMA_TIMEOUT`             | Ollama 30초 무응답(첫 응답은 모델 로딩 포함 3분)             | 설명은 템플릿으로 대체, 테스트는 해당 문항 실패 처리 |
| `NETWORK_UNAVAILABLE`        | 외부 요청 실패                                               | "오프라인" 표시, 재시도 버튼                         |
| `UPSTREAM_RATE_LIMITED`      | 외부 API 한도 초과                                           | 잠시 후 재시도 안내                                  |
| `DISK_SPACE_INSUFFICIENT`    | 디스크 부족                                                  | 필요 용량 표시                                       |
| `GEMINI_NOT_CONFIGURED`      | 키 없이 상담 세션을 만들려 함                                | 키 입력 또는 추천 마법사로 시작 안내                 |
| `SESSION_NOT_FOUND`          | 없는 `sessionId`                                             | 세션 목록 새로고침                                   |
| `CHAT_BUSY`                  | 같은 세션에서 답을 생성 중                                   | 생성이 끝나거나 멈춘 뒤 다시 보내기                  |
| `CHAT_STAGE_INVALID`         | 지금 단계에서 할 수 없는 요청(상담 정보 부족 등)             | 필요한 단계 안내                                     |
| `LOCAL_MODEL_BUSY`           | 다른 기능이 로컬 모델로 생성 중                              | 진행 중인 작업 표시, 끝난 뒤 다시 시도               |
| `MODEL_PULL_IN_PROGRESS`     | 삭제하려는 모델을 받는 중(F4-5)                              | 받기 진행률 표시, 끝나거나 취소한 뒤 다시 시도       |
| `MODEL_NOT_REMOVABLE`        | 비교 전부터 있던 모델·최종 선택 모델을 세션 정리로 지우려 함 | 삭제 목록에서 제외                                   |
| `TEST_SET_NOT_FOUND`         | 없는 `testSetId`                                             | 세트 목록 새로고침                                   |
| `LOG_UNAVAILABLE`            | Ollama 로그 파일·저널을 찾지 못하거나 읽을 권한이 없음       | 로그 위치 안내                                       |
| `INTERNAL_ERROR`             | 그 외                                                        | 로그 파일 경로 안내                                  |

`VALIDATION_ERROR`는 앱이 만든 요청 값이 틀렸을 때라 개발 중에만 보인다. 다만 사용자가 직접 적은 값(F4-2 `hfRepoId`)이 틀렸으면 그 메시지를 입력 칸에 보여 준다.

## 12. 비기능 요구사항

| 항목          | 요구사항                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 보안          | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. 렌더러는 `window.fitlm` 외에 Node API를 쓰지 않는다. 외부 URL은 `shell.openExternal`로만 연다. 모델 카드 README(F1-11)는 원본 HTML·스크립트를 지운 뒤 표시하고 이미지는 Hugging Face 도메인만 허용한다                                                                                                                                                                                                                                                                         |
| 개발 도구     | 현재 `main.ts`는 DevTools를 항상 연다. 패키징 빌드(`app.isPackaged`)에서는 열지 않도록 바꾼다                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 오프라인      | F1-1~F1-8, F3, F5-4·F5-5, F6 전체는 네트워크 없이 동작한다(기본 테스트 문항도 번들). F1-3·F1-8은 오프라인이면 Gemini 대신 규칙으로(F1-3은 Hugging Face로 후보를 넓히지 않고 `models.json`만), F1-6은 기본 테스트로 대체한다. 상담(F5-2)은 오프라인이면 쓸 수 없고 추천 마법사로 안내한다. 네트워크가 꼭 필요한 기능은 F1-9 키 확인, F2-1, F4-3, F4-4, F5-2다                                                                                                                                                                                        |
| 개인정보      | Gemini에는 5장 "보내는 정보" 목록만 보낸다. 상담 단계 대화는 Gemini로 가고, 해결 단계 대화는 내 PC 밖으로 나가지 않는다. 각 단계 입력창 위에 이를 표시한다. 키 저장을 동의로 보고, 설정 화면에 보내는 정보를 표시한다. 키를 지우면 즉시 보내지 않는다. Hugging Face 후보 넓히기(F1-3)에는 검색어와 저장소 id만 보낸다. 새 버전 확인(F4-3)은 Hugging Face에 등록한 저장소 id와 로컬 파일의 sha256·크기를, Ollama 레지스트리(`registry.ollama.ai`)에 설치 모델의 태그 이름(사용자가 로컬에서 지은 이름 포함, 다른 호스트가 붙은 이름은 빼고)을 보낸다 |
| 비밀 값       | Gemini 키는 앱·저장소에 넣지 않는다. 사용자 키는 `safeStorage`로 암호화해 보관하고 렌더러·로그로 내보내지 않는다                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 응답성        | 네트워크·Ollama 호출은 모두 비동기로 처리해 Main 프로세스를 막지 않는다. 긴 작업(사양 감지, 테스트, 모델 받기)은 진행률을 보여 준다                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 동시 실행     | 로컬 모델 생성은 앱 전체에서 한 번에 하나만 한다(테스트 F1-6, 플레이그라운드 F1-10, 해결 대화 F5-4가 같은 잠금을 쓰고, 겹치면 `LOCAL_MODEL_BUSY`). 두 모델을 동시에 올리면 메모리가 부족하고 속도 측정도 섞이므로 모델은 순서대로 실행한다. 모델 받기(F4-4)도 순서대로 한다                                                                                                                                                                                                                                                                         |
| 자원 모니터링 | 대시보드 수집(F6-1)이 테스트 속도 측정에 영향을 주지 않도록, 테스트 중에는 `processes()` 수집을 건너뛴다                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| SQLite        | Node 내장 `node:sqlite`를 사용한다                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 크로스 플랫폼 | `nvidia-smi`는 NVIDIA에서만 동작한다. AMD·Intel·Apple Silicon은 `systeminformation` 값만 쓰고, 3개 OS에서 각각 감지 결과를 확인한다                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 로그          | Main 프로세스 오류는 `userData/logs`에 파일로 남긴다                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 배포          | Electron Forge `make`로 Windows(Squirrel), macOS(ZIP), Linux(deb, rpm)를 만든다                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 13. 미결 사항

구현 중 아래 항목에 걸리면 임의로 정하지 말고 사람에게 묻는다.

- [x] 리더보드 데이터 출처 결정 → LMArena (6장). LMArena는 투표 기반이라 벤치마크 문항이 없으므로 F1-6 테스트 문항 출처는 아래 항목에서 따로 정한다
- [x] 모델 테스트 방식 → 맞춤 테스트(Gemini 출제·채점)를 기본으로, 키가 없으면 기본 테스트(벤치마크 문항)로 자동 대체(F1-6)
- [ ] 기본 테스트에 넣을 목적 2~3개와 각 목적의 출처 벤치마크·문항 10개 (예: 일반 지식 MMLU, 한국어 KMMLU, 수학 GSM8K)
- [ ] 맞춤 테스트 출제·채점 지시문과 "7점 이상 정답" 기준 확정
- [x] availableBytes 계산 기준 → 판정·추천·저장은 정적인 "쓸 수 있는 총량"으로 두고 지금 여유 메모리는 판정에 넣지 않는다. Apple Silicon은 Metal 권장 상한을 읽어 쓰고(못 읽으면 `iogpu.wired_limit_mb`, 그다음 RAM × 0.75), `cpu_only`는 RAM × 0.7, `dedicated`는 가장 큰 GPU의 VRAM이다(F3-1)
- [x] 추천 점수(`score`) 규칙 확정 → 추천 순위는 Gemini가 정한다(F1-3). 대체 규칙은 판정 → LMArena 점수 → `paramsB` 순
- [x] Gemini 기본 모델 → `gemini-3.5-flash-lite`(5장, 2026-12-06 `gemini-3.8-flash`에서 바꿈: 응답 지연). 요금·요청 한도는 사용자 키 기준이라 앱에서 관리하지 않고, 한도 초과는 `RATE_LIMITED`로 규칙 대체
- [x] 설정 화면의 "보내는 정보" 안내 문구 (프론트엔드) → 5장 "보내는 정보"를 쉬운 말로 풀어 보내는 정보·보내지 않는 정보로 나눠 키 입력란 옆에 표시(F1-9, 2026-12-13)
- [x] Ollama 설치 모델의 업데이트 확인 방식 검증 → 레지스트리 HEAD의 digest와 비교하고, 다르면 manifest list의 자식 digest와도 비교한다. 받을 크기는 로컬 Ollama에 없는 레이어의 합이다(F4-3)
- [x] 작업 유형별 모델 자동 전환 → 1차 범위에서 제외. 1차는 "2개 비교 후 하나 선택, 나머지 삭제"(F5-3, F4-5)
- [x] 챗봇 세션 구조 → 한 문제 = 한 세션, 상담·비교·해결을 한 대화로 이어가고 로컬 모델에는 문제 요약만 넘김(8장)
- [ ] 상담 응답 스트리밍: Interactions API 스트리밍을 쓸지(지금은 완성된 답을 한 번에 표시)
- [ ] 해결 단계에서 다른 모델로 바꿀 때, 이전 모델이 쓴 답을 새 모델에 넘길지
- [ ] 맞춤 테스트 채점 항목 4개(`accuracy`·`completeness`·`instruction`·`fluency`)와 항목별 채점 지시문 확정. 목적(코딩 등)에 따라 항목을 바꿀지
- [ ] (미래 확장) 리더보드 새 모델 제안(F1-12)에서 "점수가 오른 모델"을 몇 점 이상 오를 때 띄울지 → F1-12를 미래 확장으로 미룸(2026-12-13). 다시 꺼낼 때 정할 것은 F1-12 "지금 상태"
- [ ] (미래 확장) 모델 실행 설정(F4-6)의 생성 길이·온도·GPU 레이어 수·메모리 유지 시간 → 문맥 길이만 먼저 만듦(2026-12-14). 다시 꺼낼 때 할 것은 F4-6 "지금 범위"
- [x] Linux에서 `journalctl` 권한이 없는 경우 → 공식 설치 스크립트는 시스템 서비스로 설치하므로 `adm`·`systemd-journal` 그룹이 아니면 읽지 못한다(Ubuntu 데스크톱 첫 사용자는 보통 `adm`이라 읽힘). `LOG_UNAVAILABLE`에 그룹 추가 방법과 `ollama serve` 안내를 담고 권한 상승은 하지 않는다(F6-4, 2026-12-12)
- [x] `docs/db-schema.md`에 2차 추가분 DDL 반영 → [`docs/db-schema.md`](db-schema.md) 6.9·7장. 마이그레이션은 한 번에 묶지 않고 기능 PR마다 따로 더한다(2026-12-08). 세트 저장·다시 채점을 위해 `test_results.rubric`, 테스트 잘림(F5-6)을 위해 `test_results.finish_reason`도 함께 추가(2026-12-03 결정)
- [x] `docs/db-schema.md`에 `chat_sessions`·`chat_messages`와 추가 필드 DDL, 마이그레이션 `0003-chat` 반영 → [`docs/db-schema.md`](db-schema.md) 6.8·7장
- [x] 추천 후보 범위 → `models.json`은 20~30개를 넣어 오프라인·키 없음 대체용으로 두고, 챗봇에서 추천받을 때는 Hugging Face에서 후보를 넓혀 Gemini에게 준다(F1-3 "후보 넓히기", 발표 후 구현, 2026-12-03 결정)
- [ ] `models.json`에 넣을 모델 20~30개 선정(목적·언어·크기별). 발표 전에 필요
- [x] 후보 넓히기 검색어 → 앱 규칙만 쓴다(`coding` → `coder`, 그 밖에는 검색어 없음). 검색 대상은 믿을 만한 배포자로 한정한다(F1-3, 2026-12-12)
- [x] `ollama pull hf.co/{저장소}:{양자화}` 동작 검증 → 양자화 이름 그대로(`:Q8_0`) 받히고 설치·테스트·삭제가 동작한다. 채팅 템플릿은 GGUF 것을 쓰고 `think: false`는 지원하지 않는다(F1-3 "Ollama 태그", 2026-12-12). 분할 GGUF 받기는 아직 실기 확인하지 않았다(합친 크기로 판정만 한다)
- [x] 기본 테스트(F1-6)가 `/api/generate` 단일 요청 시간 제한을 써서, 생각을 길게 하는 작은 모델(예: Qwen3 0.6B)은 문항이 `OLLAMA_TIMEOUT`이 될 수 있다(2026-12-12 실측 3문항 중 1). HF 후보만의 문제는 아니다. 스트리밍으로 바꿀지 시간 제한을 늘릴지 → 스트리밍으로 받고 토큰 사이 무응답 30초만 본다(2026-12-13)
- [x] Hugging Face 후보(`hf:` id)를 모델 상세(F1-2)·모델 카드(F1-11)에서 어떻게 다룰지 → 후보 넓히기 캐시·저장소 하나 조회로 찾고, 카드는 원본 모델 README(F1-2·F1-11, 2026-12-12)
- [x] 설치 목록(F4-1) 매칭·호환 판정(F3-4)·설치 디스크 확인(F4-4)에서 `hf:` 후보 처리 → F1-3 "다른 기능에서"대로 구현(2026-12-13)
- [ ] (미래 확장) 챗봇 후보 넓히기를 켤지(`CHAT_EXPAND_CANDIDATES`). 켜기 전 조건(F3-4·F4-1·F4-4)은 갖춰졌다
- [ ] 웹 버전 FastAPI 코드 처리: TS로 옮길지, 앱에서 Python 프로세스로 함께 띄울지
- [x] 주요 엔티티 ID 타입 통일 → 기준 데이터(modelId, gpuId, 문항 id)는 문자열 slug, 사용자 기록(recommendationId, runId, snapshotId, installedId)은 정수 자동 증가([`docs/db-schema.md`](db-schema.md) 3장)
- [ ] 새 버전 확인(F4-3)의 진행률·취소: hf 행은 해시 계산이 수십 초 걸리는데 지금은 `installed:checkUpdate` 요청 하나로 끝까지 기다린다(읽기가 30초 멈추면 끝낸다). 오래 걸리는 작업 규칙(`docs/agent-coding-rules.md` 6장)대로 id를 먼저 돌려주고 진행률은 이벤트, 취소는 `AbortController`로 바꿀지. ollama 행과 함께 정하고, 화면은 이 계약이 정해진 뒤에 붙인다
