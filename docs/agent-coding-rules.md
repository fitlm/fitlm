# 에이전트 코드 작성 규칙

> CLI 에이전트(Claude Code, Codex 등)가 FitLLM 코드를 작성·수정할 때 따르는 규칙입니다. 사람도 같은 규칙을 따릅니다. 이 문서와 코드가 다르면 코드를 바꾸지 말고 사람에게 먼저 알립니다.

## 0. 작업 전에

1. 맡은 기능의 기능명세 ID(`F1-3` 등)를 확인하고, 기능명세서에서 해당 절을 읽습니다.
2. 바꿀 파일과 관련된 기존 코드를 먼저 읽습니다. 같은 일을 하는 함수·타입이 있으면 새로 만들지 않고 씁니다.
3. 요청 범위 밖의 파일은 고치지 않습니다. 고칠 필요가 보이면 끝날 때 제안만 합니다.

## 1. 프로젝트 구조

FitLLM은 Electron 데스크탑 앱입니다. 별도 백엔드 서버가 없고 **Main 프로세스가 백엔드 역할**을 합니다.

| 경로                 | 프로세스  | 역할                                                                              |
| -------------------- | --------- | --------------------------------------------------------------------------------- |
| `src/shared/`        | 공통      | IPC 채널 이름, 요청·응답 타입, `IpcResult<T>`. **런타임 코드 없이 타입과 상수만** |
| `src/preload/`       | Preload   | `contextBridge`로 `window.fitlm` 노출. 로직 없음                                  |
| `src/main/main.ts`   | Main      | 앱 생명주기, 창 생성, IPC 핸들러 등록                                             |
| `src/main/ipc/`      | Main      | 도메인별 `ipcMain.handle` (검증 → 서비스 호출 → `IpcResult` 변환)                 |
| `src/main/services/` | Main      | 비즈니스 로직: hardware, recommend, test, leaderboard, installed                  |
| `src/main/adapters/` | Main      | 외부 연동: Ollama, Hugging Face Hub, 리더보드 출처, 사양 조회                     |
| `src/main/db/`       | Main      | `user.db`(SQLite) 연결, 마이그레이션, 저장소(repository)                          |
| `src/main/seed/`     | Main      | 기준 데이터 JSON과 로더·zod 검증. 앱에서 쓰지 않음                                |
| `scripts/`           | 개발 도구 | 기준 데이터 생성 스크립트(`npm run seed:models`). 앱 번들에 들어가지 않음         |
| `src/renderer/`      | Renderer  | React 19 화면                                                                     |

### 의존 방향

```
renderer → (window.fitlm) → preload → ipc → services → adapters, db
                         shared ← 모두가 import 가능
```

- `services/`는 `electron`을 import하지 않습니다. Electron 값(경로 등)은 `ipc/`나 `main.ts`에서 인자로 넘깁니다. 그래야 IPC 없이 테스트할 수 있습니다.
- `renderer/`는 `electron`, Node 모듈(`fs`, `path`, `child_process`), `src/main/`을 import하지 않습니다.
- 외부 HTTP·프로세스 호출은 `adapters/`에만 둡니다. `services/`에서 직접 `fetch`하지 않습니다.

## 2. IPC 규칙

새 IPC 채널은 아래 순서로 추가합니다.

1. `src/shared/ipc.ts`에 채널 이름 상수와 요청·응답 타입을 추가합니다.
2. `src/main/ipc/<도메인>.ts`에 핸들러를 추가합니다.
3. `src/preload/preload.ts`에 `window.fitlm.<도메인>.<동작>()`을 추가합니다.
4. 기능명세서의 IPC 채널 표에 없는 채널이면 PR 설명에 적습니다.

- 채널 이름: `도메인:동작` (`models:list`). 푸시 이벤트는 `도메인:동작:이벤트` (`test:run:progress`).
- 요청-응답은 `ipcMain.handle` + `ipcRenderer.invoke`만 씁니다. `ipcRenderer.sendSync`는 쓰지 않습니다.
- 모든 응답은 `IpcResult<T>`입니다. 핸들러는 예외를 던지지 않고 감싸서 돌려줍니다.

```ts
// src/main/ipc/models.ts
ipcMain.handle(
  IPC.models.get,
  async (_e, raw): Promise<IpcResult<ModelDetail>> => {
    const input = ModelGetInput.safeParse(raw);
    if (!input.success) return fail('VALIDATION_ERROR', input.error.message);
    try {
      const model = await modelService.get(input.data.modelId);
      return model
        ? ok(model)
        : fail('MODEL_NOT_FOUND', `modelId=${input.data.modelId}`);
    } catch (e) {
      log.error(e);
      return fail('INTERNAL_ERROR', '모델을 불러오지 못했습니다');
    }
  },
);
```

- 렌더러에서 온 값은 신뢰하지 않습니다. 핸들러 첫 줄에서 런타임 검증(zod)을 합니다.
- 에러 `code`는 기능명세서 11장 에러 코드 표에 있는 것만 씁니다. 새 코드가 필요하면 표에 먼저 추가합니다.
- 필드 이름은 camelCase. DB 컬럼(snake_case)과의 변환은 `db/` 계층에서 끝냅니다.
- 푸시 이벤트는 preload에서 `on…(callback)` 형태로 노출하고, 구독 해제 함수를 돌려줍니다.

## 3. 보안

- `BrowserWindow`는 항상 `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- preload는 `ipcRenderer` 자체를 노출하지 않습니다. 정해진 함수만 노출합니다.
- 외부 URL은 `shell.openExternal`로만 엽니다. 앱 창에서 외부 사이트를 로드하지 않습니다.
- `child_process`로 명령을 실행할 때는 `execFile`/`spawn`에 인자 배열을 넘깁니다. 사용자 입력을 셸 문자열에 이어 붙이지 않습니다.
- `forge.config.mts`의 Fuses 설정은 바꾸지 않습니다. 필요하면 사람에게 묻습니다.
- 개발용 코드(`openDevTools` 등)는 `!app.isPackaged`일 때만 실행합니다.

## 4. TypeScript 스타일

- 포맷은 oxfmt가 정합니다 (작은따옴표, 한 줄 80자). 손으로 맞추지 말고 `npm run lint:fix`를 실행합니다.
- `any`를 쓰지 않습니다. 모르는 값은 `unknown`으로 받고 검증 후 좁힙니다.
- `as` 타입 단언은 최소로 씁니다. 렌더러 진입점의 `getElementById('root')!` 같은 경우만 허용합니다.
- 비동기는 `async/await`. `.then` 체인을 새로 만들지 않습니다.
- `export default` 대신 named export를 씁니다 (설정 파일 `*.config.mts`는 예외).
- 이름
  - 파일: kebab-case (`hardware-service.ts`), React 컴포넌트 파일만 PascalCase (`ModelCard.tsx`)
  - 타입·컴포넌트: PascalCase, 함수·변수: camelCase, 상수: UPPER_SNAKE_CASE
- 주석은 "왜"를 적습니다. 코드를 그대로 설명하는 주석은 쓰지 않습니다. 주석은 한국어로 씁니다.

## 5. React (Renderer)

- React 19 + **React Compiler**가 켜져 있습니다. `useMemo`, `useCallback`, `React.memo`를 직접 넣지 않습니다.
- `window.fitlm` 호출은 컴포넌트에서 바로 하지 않고 `src/renderer/hooks/`의 훅으로 감쌉니다 (`useRecommendation`, `useTestRun`).
- `IpcResult`의 `ok: false`는 화면에서 반드시 처리합니다. 에러 코드별 안내 문구는 기능명세서 11장의 "화면 처리"를 따릅니다.
- 진행률이 있는 작업(사양 감지, 모델 테스트, 모델 받기)은 로딩 상태와 취소 버튼을 둡니다.
- 사용자에게 보이는 문구는 한국어로 씁니다.

## 6. Main 프로세스 작업 규칙

- Main 프로세스를 막는 동기 작업을 하지 않습니다. 파일·네트워크·프로세스 호출은 모두 비동기로 합니다.
- Ollama 호출은 `adapters/ollama.ts` 하나를 거칩니다. 기본 주소는 `http://localhost:11434`, 타임아웃은 30초입니다. 모델 로딩이 섞이는 첫 응답과 예열(`loadModel`)은 3분(`OLLAMA_LOAD_TIMEOUT_MS`)까지 기다립니다. Windows에서 CUDA를 처음 쓰면 작은 모델도 로딩에 30초를 넘기기 때문입니다.
- Ollama가 꺼져 있어도 앱이 죽으면 안 됩니다. `OLLAMA_UNAVAILABLE`을 돌려주고 기능명세의 대체 동작(템플릿 설명 등)을 따릅니다.
- 오래 걸리는 작업(`test:run`, `installed:pull`)은 id를 먼저 돌려주고 진행률을 이벤트로 보냅니다. 취소는 `AbortController`로 처리합니다.
- 로그는 `console.log` 대신 공용 로거를 씁니다. 사용자 경로·모델 응답 전문은 로그에 남기지 않습니다.

## 7. DB

- SQLite는 Node 내장 `node:sqlite`를 씁니다.
- 저장소는 두 가지입니다. 설계는 [`docs/db-schema.md`](db-schema.md)를 따릅니다.
  - **기준 데이터**(모델·GPU·테스트 문항): `src/main/seed/*.json`. 앱은 읽기만 하고 쓰지 않습니다. 로딩 시 zod로 검증하고, 형식은 `src/main/seed/*.test.ts`가 검사합니다.
  - **사용자 데이터**: SQLite `user.db`.
- `models.json`은 손으로 고치지 않고 `scripts/seed-models.source.json`을 고친 뒤 `npm run seed:models`로 다시 만듭니다.
- ID: 기준 데이터는 문자열 slug(kebab-case, 한 번 배포하면 바꾸지 않음), 사용자 기록은 정수 자동 증가입니다.
- `user.db` 스키마 변경은 `src/main/db/migrations/NNNN-설명.ts`(SQL 문자열)를 추가하고 `migrations/index.ts`에 순서대로 등록합니다. 버전은 `PRAGMA user_version`이고, 마이그레이션 하나는 트랜잭션 하나입니다.
- 이미 머지된 마이그레이션 파일은 고치지 않습니다. 팀원 PC에 이미 적용됐기 때문입니다. 고칠 것이 있으면 새 마이그레이션을 추가합니다.
- 앱이 아는 버전보다 높은 `user.db`는 열지 않습니다(`UserDbTooNewError`). 새 마이그레이션이 있는 브랜치를 실행한 뒤 이전 브랜치로 돌아가면 개발용 `userData/user.db`를 지워야 합니다.
- 행 값은 `src/main/db/rows.ts`의 `readString` 등으로 읽고 `as`로 단언하지 않습니다. 컬럼은 snake_case, 서비스·IPC 타입은 camelCase이며 변환은 `db/`에서 끝냅니다.
- 행이 많은 쓰기는 `withTransaction`으로 묶습니다(`node:sqlite`는 동기 API라 Main 점유를 줄이기 위해).
- SQL은 항상 파라미터 바인딩을 씁니다. 문자열로 값을 이어 붙이지 않습니다.
- DB 파일 경로는 `app.getPath('userData')` 기준입니다. 하드코딩하지 않습니다.

## 8. 의존성

- 새 패키지는 꼭 필요할 때만 추가하고, PR 설명에 이유를 적습니다.
- 네이티브 모듈(C++ 빌드가 필요한 패키지)은 Windows·macOS·Linux 패키징이 깨질 수 있으므로 추가 전에 사람에게 묻습니다.
- 렌더러에서만 쓰는 패키지와 Main에서만 쓰는 패키지를 구분합니다. Node 전용 패키지를 렌더러에서 import하지 않습니다.

## 9. 크로스 플랫폼

- 경로는 `path.join`으로 만듭니다. `/`나 `\\`를 직접 이어 붙이지 않습니다.
- OS별 분기는 `process.platform`으로 하고, 세 OS(`win32`, `darwin`, `linux`) 모두의 동작을 적습니다.
- `nvidia-smi`처럼 특정 환경에만 있는 명령은 없을 때의 동작(대체값, `partial` 등)을 함께 구현합니다.

## 10. 테스트

- 테스트 러너는 Vitest(`npm test`), 파일은 대상 옆에 `*.test.ts`(컴포넌트는 `*.test.tsx`)로 둡니다.
- 핵심 로직과 경계 조건·에러 분기 위주로 작성합니다.
- 외부 환경(Ollama, 네트워크, 실제 DB)에 의존하지 않게 필요한 부분만 주입·대체합니다.
- 테스트 설명(`describe`/`it`)은 한국어로 씁니다.

## 11. 끝내기 전 확인

작업을 끝냈다고 보고하기 전에 아래를 실행하고 결과를 함께 보고합니다.

```bash
npm run lint
npm run typecheck
npm test
```

- 하나라도 실패하면 고친 뒤 다시 실행합니다. 고칠 수 없으면 실패 내용을 그대로 보고합니다.
- UI를 바꿨다면 `npm start`로 앱을 띄워 직접 확인했는지, 확인하지 못했는지 보고에 적습니다.
- 보고에는 바꾼 파일, 관련 기능명세 ID, 남은 TODO를 적습니다.

## 12. 하지 말 것

- 린트·타입 오류를 `// oxlint-disable`, `@ts-ignore`, `@ts-expect-error`로 덮기 (불가피하면 이유 주석 필수)
- 테스트나 검사를 통과시키려고 검사 자체를 지우거나 약하게 바꾸기
- 기능명세에 없는 채널·에러 코드·DB 테이블을 말없이 추가하기
- 요청과 무관한 리팩터링, 포맷 변경, 파일 이동
- 비밀 값(API 키, 토큰)을 코드나 기준 데이터(`src/main/seed/`)에 넣기. 사용자 키는 `safeStorage`로 암호화해 `user.db`에만 둡니다
