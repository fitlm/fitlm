# Git 규칙

> 사람과 CLI 에이전트가 함께 따르는 규칙입니다. 에이전트는 이 문서에 없는 Git 작업(머지, 브랜치 삭제, 강제 push 등)을 하기 전에 반드시 사람에게 묻습니다.

## 1. 브랜치

| 브랜치               | 역할                                                      |   직접 push   |
| -------------------- | --------------------------------------------------------- | :-----------: |
| `main`               | 배포 브랜치. 릴리스 태그(`vX.Y.Z`)는 여기에만 붙입니다    |     금지      |
| `dev`                | 통합 개발 브랜치. 모든 작업 브랜치는 여기로 PR을 올립니다 |     금지      |
| `{type}/{ID}_{설명}` | 작업 브랜치. **항상 최신 `dev`에서 만듭니다**             | 본인 브랜치만 |

> GitHub 기본 브랜치가 아직 `main`입니다. clone하거나 브랜치를 만들 때 **`dev`가 기준인지 꼭 확인**하세요.

### 브랜치 이름

```
{type}/{기능명세 ID}_{설명}
```

- `{type}`: 아래 커밋 타입과 같습니다 (`feat`, `fix`, `refactor` …)
- `{기능명세 ID}`: 기능명세서 ID를 그대로 씁니다 (`F1-3`, `F3-1`, `F4-4`)
- `{설명}`: 영어 소문자 + 언더스코어
- 예시
  - `feat/F3-1_hardware_detect`
  - `feat/F1-6_model_test_run`
  - `fix/F1-4_explain_timeout`

| 상황                                         | 규칙                                   | 예시                                      |
| -------------------------------------------- | -------------------------------------- | ----------------------------------------- |
| 기능 여러 개를 한 브랜치에서 작업            | 대표 ID 하나만 쓰고 나머지는 PR 설명에 | `feat/F2-1_leaderboard_fetch` (F2-2 포함) |
| 기능명세에 없는 작업 (세팅, 공통 코드, 문서) | ID 생략                                | `chore/oxlint_config`, `docs/agent_rules` |

## 2. 커밋 메시지

```
{type}({scope}): {무엇을 했는지}
```

- `{scope}`는 선택이며, 바뀐 영역 하나를 씁니다.

| scope      | 대상                                                       |
| ---------- | ---------------------------------------------------------- |
| `main`     | `src/main/` 중 아래에 해당하지 않는 것 (창, 앱 생명주기)   |
| `ipc`      | `src/shared/ipc.ts`, `src/main/ipc/`, `src/preload/`       |
| `db`       | `src/main/db/`, 마이그레이션, `src/main/seed/` 기준 데이터 |
| `ollama`   | Ollama 어댑터                                              |
| `renderer` | `src/renderer/`                                            |
| `build`    | `forge.config.mts`, `vite.*.config.mts`, 패키징            |

- 설명은 **한국어**, 50자 이내, 끝에 마침표 없음
- 예시: `feat(ipc): IpcResult 타입 추가`, `fix(ollama): 추천 설명 30초 타임아웃 처리`
- 한 커밋에는 한 가지 일만 담습니다.

| type       | 언제 쓰나요                                  |
| ---------- | -------------------------------------------- |
| `feat`     | 새 기능 추가                                 |
| `fix`      | 버그 수정                                    |
| `refactor` | 동작은 그대로, 구조만 개선                   |
| `docs`     | 문서(`docs/`, README) 수정                   |
| `test`     | 테스트 코드 추가·수정                        |
| `chore`    | 의존성, 린트·포맷 설정 등 기능과 무관한 작업 |
| `build`    | Electron Forge·Vite 설정, 패키징·배포        |
| `hotfix`   | `main`에서 급하게 고쳐야 하는 버그           |

## 3. 작업 흐름

### ⓪ 처음 한 번

```bash
git clone -b dev https://github.com/fitlm/fitlm.git
cd fitlm
npm ci                                   # package-lock.json 기준으로 설치
```

### ① 작업 시작: 최신 dev에서 브랜치 만들기

```bash
git checkout dev
git pull origin dev
git checkout -b feat/F3-1_hardware_detect
```

### ② 작업하면서 커밋

```bash
git status
git add src/main/services/hardware.ts    # 필요한 파일만 add
git commit -m "feat(main): PC 사양 자동 감지 추가"
```

> `git add .` 전에는 `git status`로 올리면 안 되는 파일(5장 "절대 하지 말 것")이 없는지 확인하세요.

### ③ 올리기 전 확인 (PR 전에 반드시)

```bash
npm run lint          # oxlint + oxfmt 검사. 고칠 땐 npm run lint:fix
npm run typecheck     # tsc --noEmit
npm test              # Vitest 테스트 실행
npm start             # 앱이 뜨고 바꾼 화면·기능이 동작하는지 직접 확인
```

- 패키징 설정(`forge.config.mts`, 네이티브 모듈)을 건드렸다면 `npm run package`도 통과해야 합니다.

### ④ 원격에 올리고 PR 만들기

```bash
git push -u origin feat/F3-1_hardware_detect
```

1. **base가 `dev`인지 확인** (기본값이 `main`이라 틀리기 쉽습니다)
2. PR 제목: `feat: [F3-1] PC 사양 자동 감지`
3. PR 템플릿 채우기 (기능명세 ID, 확인한 OS, 스크린샷)
4. 리뷰어 지정

### ⑤ 리뷰 반영

같은 브랜치에 커밋하고 `git push` 하면 PR에 반영됩니다.

### ⑥ 머지 후 정리

```bash
git checkout dev
git pull origin dev
git branch -d feat/F3-1_hardware_detect
```

머지된 브랜치는 다시 쓰지 않습니다. 다음 작업은 ①부터.

### 충돌이 났을 때

```bash
git checkout feat/F3-1_hardware_detect
git pull origin dev
```

1. 충돌 파일을 열어 양쪽 코드를 보고 합칩니다. 내 코드가 아닌 부분은 지우지 말고 담당자에게 묻습니다.
2. `package-lock.json` 충돌은 손으로 고치지 않습니다. `dev` 쪽을 받은 뒤 `npm install`로 다시 만듭니다.

```bash
git checkout --theirs package-lock.json   # 충돌이 lock 파일뿐일 때
npm install
git add package-lock.json
```

3. 다 고쳤으면 `git commit -m "chore: dev 최신 반영 및 충돌 해결"` 후 `git push`.

> `git push --force`와 `rebase`는 쓰지 않습니다.

## 4. PR·릴리스 규칙

- PR 하나는 기능 하나. 너무 커지면 나눠 올립니다.
- 승인 **최소 1명** 받은 뒤 머지합니다. `dev`로는 **Squash and merge**.
- `src/shared/ipc.ts`(IPC 계약)를 바꾸는 PR은 프론트엔드 담당자도 리뷰어로 넣습니다.
- `dev` → `main`은 배포 시점에만 시스템 연동·배포 담당(환희)이 PR로 올리고 머지합니다.
- 릴리스 순서: `package.json`의 `version` 올리기 → `dev` → `main` 머지 → `main`에 `vX.Y.Z` 태그 → `npm run make` 결과물을 GitHub Release에 첨부.
- 의존성 추가는 `npm install <pkg>`로 하고 `package.json`과 `package-lock.json`을 같은 커밋에 넣습니다. 네이티브 모듈(C++ 빌드가 필요한 패키지)은 PR 설명에 적습니다.

## 5. 절대 하지 말 것

- `main`, `dev`에 직접 push
- `git push --force`
- `.env`, API 키, 토큰 커밋
- 빌드 결과물 커밋: `.vite/`, `out/`, `node_modules/`
- 개인 IDE 설정 커밋: `.vscode/`, `.idea/`
- 사용자 데이터 커밋: 로컬 `user.db`, 로그 파일
- 남의 브랜치에 허락 없이 push

## 6. CLI 에이전트 추가 규칙

에이전트(Claude Code, Codex 등)는 위 규칙에 더해 아래를 지킵니다.

- 사용자가 요청하지 않으면 커밋·push·PR 생성을 하지 않습니다.
- `dev`나 `main`에 있다면 커밋 전에 1장 규칙대로 작업 브랜치를 먼저 만듭니다.
- 커밋 전에 `npm run lint`, `npm run typecheck`, `npm test`를 실행하고, 실패하면 커밋하지 않고 결과를 보고합니다.
- 머지, 브랜치 삭제, 태그, 릴리스, `git reset --hard`, `git clean`은 사람이 명시적으로 요청할 때만 합니다.
- 커밋에 포함할 파일은 `git add <경로>`로 지정합니다. `git add .`/`-A`를 쓰지 않습니다.
- PR 본문에 무엇을 바꿨는지, 어떻게 확인했는지(실행한 명령, 확인한 OS)를 적습니다.
