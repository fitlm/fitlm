# FitLLM 에이전트 안내

FitLLM은 내 PC 사양에 맞는 로컬 LLM을 추천하고, 직접 테스트하고, 설치 모델을 관리하는 Electron 데스크탑 앱입니다. 별도 백엔드 서버 없이 Main 프로세스가 백엔드 역할을 합니다.

## 작업 전에 반드시 읽을 문서

| 문서                                                     | 언제 읽나요                                  |
| -------------------------------------------------------- | -------------------------------------------- |
| [docs/agent-coding-rules.md](docs/agent-coding-rules.md) | 코드를 작성·수정하기 전에 항상               |
| [docs/git-rules.md](docs/git-rules.md)                   | 브랜치를 만들거나 커밋·PR을 만들기 전에 항상 |

두 문서와 이 파일이 다르면 `docs/`의 내용을 따릅니다.

## 기술 스택

- Electron 45, Electron Forge 8 (Vite 플러그인)
- React 19 + React Compiler, TypeScript
- SQLite: Node 내장 `node:sqlite`
- oxlint + oxfmt (린트·포맷), Vitest (테스트)
- 로컬 LLM 실행: Ollama (`http://localhost:11434`)

## 자주 쓰는 명령

```bash
npm ci              # 의존성 설치 (package-lock.json 기준)
npm start           # 개발 모드로 앱 실행
npm run lint        # oxlint + oxfmt 검사
npm run lint:fix    # 자동 수정
npm run typecheck   # tsc --noEmit
npm run seed:models # 모델 기준 데이터 생성 (docs/db-schema.md 5.5)
npm test            # 테스트 실행 (Vitest)
npm run test:watch  # 테스트 감시 모드
npm run package     # 패키징 (forge.config.mts를 바꿨을 때)
```

## 핵심 규칙 요약

- 렌더러는 `window.fitlm`만 호출합니다. Node·Electron API는 Main에서만 씁니다.
- IPC 채널과 타입은 `src/shared/ipc.ts` 한 곳에 정의하고, 모든 응답은 `IpcResult<T>`로 돌려줍니다.
- 작업을 끝내기 전에 `npm run lint`, `npm run typecheck`, `npm test`를 실행하고 결과를 보고합니다.
- 사용자가 요청하지 않으면 커밋·push·PR 생성을 하지 않습니다. `main`, `dev`에는 직접 push하지 않습니다.
