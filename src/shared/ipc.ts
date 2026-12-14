export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

export const IPC = {
  settings: {
    get: 'settings:get',
    set: 'settings:set',
  },
  gemini: {
    status: 'gemini:status',
    setKey: 'gemini:setKey',
    clearKey: 'gemini:clearKey',
  },
  models: {
    list: 'models:list',
    get: 'models:get',
    getCard: 'models:getCard',
  },
  ollama: {
    status: 'ollama:status',
    openDownload: 'ollama:openDownload',
    unload: 'ollama:unload',
    logs: 'ollama:logs',
  },
  gpus: {
    list: 'gpus:list',
  },
  dashboard: {
    start: 'dashboard:start',
    stop: 'dashboard:stop',
    metrics: 'dashboard:metrics',
    usage: 'dashboard:usage',
  },
  hardware: {
    detect: 'hardware:detect',
    saveOverride: 'hardware:saveOverride',
    getConsent: 'hardware:getConsent',
    setConsent: 'hardware:setConsent',
  },
  compat: {
    estimate: 'compat:estimate',
  },
  leaderboard: {
    fetch: 'leaderboard:fetch',
    listSnapshots: 'leaderboard:listSnapshots',
    diff: 'leaderboard:diff',
  },
  recommend: {
    create: 'recommend:create',
    explain: 'recommend:explain',
    explainChunk: 'recommend:explain:chunk',
    explainCancel: 'recommend:explain:cancel',
    decide: 'recommend:decide',
  },
  test: {
    run: 'test:run',
    runProgress: 'test:run:progress',
    runCancel: 'test:run:cancel',
    getResult: 'test:getResult',
    listRuns: 'test:listRuns',
  },
  chat: {
    createSession: 'chat:createSession',
    listSessions: 'chat:listSessions',
    getSession: 'chat:getSession',
    deleteSession: 'chat:deleteSession',
    send: 'chat:send',
    sendChunk: 'chat:send:chunk',
    sendCancel: 'chat:send:cancel',
    startSolve: 'chat:startSolve',
    recommend: 'chat:recommend',
    startCompare: 'chat:startCompare',
    startCompareCancel: 'chat:startCompare:cancel',
    compareProgress: 'chat:compare:progress',
  },
  installed: {
    scan: 'installed:scan',
    list: 'installed:list',
    selectFile: 'installed:selectFile',
    create: 'installed:create',
    pull: 'installed:pull',
    pullProgress: 'installed:pull:progress',
    pullCancel: 'installed:pull:cancel',
    remove: 'installed:remove',
    unregister: 'installed:unregister',
    checkUpdate: 'installed:checkUpdate',
  },
  // F4-6 모델 실행 설정
  modelSettings: {
    get: 'modelSettings:get',
    set: 'modelSettings:set',
  },
  // F1-10 비교 플레이그라운드
  compare: {
    send: 'compare:send',
    sendChunk: 'compare:send:chunk',
    sendCancel: 'compare:send:cancel',
  },
} as const;

// F1-4. 추천 id는 user.db 자동 증가 정수다(docs/db-schema.md 3장).
export type RecommendationId = number;

export type ExplanationResponse = {
  recommendationId: RecommendationId;
  // Gemini로 만든 추천이면 저장된 요약(gemini). 규칙 추천이면 Ollama 설명, Ollama가 꺼져 있거나 30초 무응답·취소면 template
  source: 'gemini' | 'ollama' | 'template';
  explanation: string;
};

export type ExplanationChunk = {
  recommendationId: RecommendationId;
  text: string;
};

// Gemini를 쓰지 못해 규칙으로 대체한 이유(기능명세 5장 "Gemini 연동").
export type FallbackReason =
  | 'NO_KEY'
  | 'OFFLINE'
  | 'KEY_INVALID'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'BAD_RESPONSE';

// F6-3. 기간과 막대 하나의 크기: 15m=1분×15, 1h=5분×12, 24h=1시간×24, 7d=1일×7
export type UsageRange = '15m' | '1h' | '24h' | '7d';

// F6-3. 요청 수에는 오류·멈춘 응답도 들어간다. 평균은 값이 있는 응답만으로 내고, 하나도 없으면 null이다.
// 토큰 수는 아는 응답만 더한다(Gemini 상담은 모를 수 있고, 테스트 결과는 저장하지 않는다).
export type UsageStats = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  avgTokensPerSec: number | null;
  avgTtftMs: number | null;
  // finishReason이 length인 응답 수(F5-6). 채팅과 테스트 문항을 함께 센다
  truncated: number;
};

// at은 막대의 시작 시각(ISO). 내 PC 시간대 기준으로 맞춘다(1일 막대는 자정부터).
export type UsageBucket = UsageStats & { at: string };

export type UsageModelStats = {
  provider: ChatProvider;
  model: string;
  requests: number;
  completionTokens: number;
  avgTokensPerSec: number | null;
};

// buckets는 오래된 순이고 빈 구간도 0으로 들어 있다. 마지막 막대는 진행 중인 구간이다.
// byModel은 요청 수가 많은 순이다.
export type UsageResponse = {
  range: UsageRange;
  buckets: UsageBucket[];
  totals: UsageStats;
  byModel: UsageModelStats[];
};

// F6-1. 측정할 수 없는 값은 0이 아니라 null이다(화면은 "이 PC에서는 측정할 수 없음").
export type GpuSample = {
  name: string | null;
  utilPct: number | null;
  vramUsedBytes: number | null;
  vramTotalBytes: number | null;
  temperatureC: number | null;
};

// F6-2. Ollama /api/ps로 읽은, 지금 메모리에 올라간 모델
export type LoadedModel = {
  ollamaTag: string;
  sizeBytes: number | null;
  sizeVramBytes: number | null;
  // sizeVramBytes ÷ sizeBytes(0~100). 100 미만이면 일부가 CPU에서 돈다
  gpuPct: number | null;
  // 이 시각에 자동으로 내려간다
  expiresAt: string | null;
};

export type ResourceSample = {
  at: string;
  cpuLoadPct: number | null;
  ramUsedBytes: number | null;
  ramTotalBytes: number | null;
  gpus: GpuSample[];
  // Ollama 서버에 연결하지 못하면 null(화면은 "Ollama 꺼짐"). 프로세스 값은 10초마다 갱신하고 못 읽으면 null
  ollama: { cpuPct: number | null; memBytes: number | null } | null;
  loadedModels: LoadedModel[];
  // Ollama 모델 폴더가 있는 디스크. 60초마다 갱신
  diskFreeBytes: number | null;
};

// F3-1·F3-2. 하드웨어 메모리 구성. cpu_only는 GPU 항목이 아니라 프로필 전체의 값이다.
export type HardwareMemoryType = 'dedicated' | 'unified' | 'cpu_only';

// F3-1. 정규화와 기준 데이터 매칭이 끝난 GPU. id는 기준 데이터 slug이고, 매칭하지 못한 GPU는 null이다.
// vramBytes는 통합 메모리면 null이다.
export type GpuInfo<TId extends string | number = string> = {
  id: TId | null;
  name: string;
  vendor: string;
  vramBytes: number | null;
  bandwidthBytesPerSec: number | null;
  memoryType: HardwareMemoryType;
};

// F3-1. 지원 OS와 감지 신뢰도. manual은 사용자 보정(F3-3)이라 자동 감지는 detected·partial만 만든다.
export type HardwareOs = 'win32' | 'darwin' | 'linux';
export type HardwareConfidence = 'detected' | 'partial' | 'manual';

// F3-1. 감지한 PC 사양(기능명세 4장). gpus에는 다중 GPU와 통합 메모리 GPU도 들어간다.
// bandwidthBytesPerSec는 기준 GPU(최대 VRAM 외장 GPU 또는 통합 메모리 SoC)의 값이고 기준 데이터에 없으면 null이다.
export type HardwareProfile = {
  gpus: GpuInfo[];
  memoryType: HardwareMemoryType;
  availableBytes: number;
  bandwidthBytesPerSec: number | null;
  ramBytes: number;
  cpuCores: number;
  cpuModel: string;
  os: HardwareOs;
  confidence: HardwareConfidence;
};

// F3-1. force가 true면 저장된 프로필이 있어도 다시 감지한다. 생략하면 저장본을 먼저 돌려준다.
export type HardwareDetectInput = {
  force?: boolean;
};

// F3-3. gpuId와 availableBytes 중 하나 이상은 필수다(빈 객체는 VALIDATION_ERROR). 둘 다 보내면 availableBytes가 우선이다.
// availableBytes는 양의 정수 바이트다(화면에서 GiB × 1024³로 변환해 보낸다).
export type HardwareOverrideInput = {
  gpuId?: string;
  availableBytes?: number;
};

// F3-2. q를 생략하거나 공백뿐이면 전체 목록이다.
export type GpuListInput = {
  q?: string;
};

// F1-3. 하드웨어 요약. F3-1(HardwareProfile)이 생기면 그 부분 집합이 된다.
// availableBytes·bandwidthBytesPerSec는 판정(F3-4)에, 나머지는 Gemini 설명 근거에만 쓴다.
export type HardwareInput = {
  availableBytes: number;
  bandwidthBytesPerSec: number | null;
  memoryType?: HardwareMemoryType;
  ramBytes?: number;
  os?: HardwareOs;
  gpus?: { name: string }[];
};

// F3-4. 실행 가능 판정. 모델 id는 기준 데이터 slug(ModelId)다.
export type CompatibilityStatus = 'ok' | 'tight' | 'no';

export type CompatInput = {
  modelId: ModelId;
  // 모델 변형에 있는 양자화 이름(예: 'Q4_K_M'). 없는 이름이 있으면 VALIDATION_ERROR.
  quantizations: string[];
  contextLengths: number[];
  // 생략하면 저장된 PC 사양(F3-1)을 쓰고, 그것도 없으면 VALIDATION_ERROR.
  hardware?: HardwareInput;
};

export type CompatibilityEstimate = {
  quantization: string;
  contextLength: number;
  requiredBytes: number;
  usagePct: number;
  status: CompatibilityStatus;
  // 이론 상한 근사. 대역폭을 모르면 null.
  estTokensPerSec: number | null;
};

export type CompatibilityResponse = {
  modelId: ModelId;
  model: string;
  availableBytes: number;
  // 양자화 순서대로, 그 안에서 문맥 길이 순서대로(요청 순서)
  estimates: CompatibilityEstimate[];
};

export type RecommendInput = {
  purpose: string;
  language?: string;
  contextLength?: number;
  limit?: number;
  // 생략하면 저장된 하드웨어 프로필(F3-1)을 쓴다.
  hardware?: HardwareInput;
  // 챗봇 상담(F5-3)이 정리한 사용자 문제 요약. Gemini 추천 근거로만 쓰고 저장하지 않는다(최대 2,000자)
  problemSummary?: string;
  // true면 Hugging Face에서 후보를 넓힌다(F1-3 "후보 넓히기"). Gemini 키가 있을 때만 하고 기본은 false.
  // 미래 확장으로 두어 지금은 챗봇 추천(chat:recommend)도 false로 부른다(2026-12-12)
  expandCandidates?: boolean;
};

// catalog: 기준 데이터(models.json), hf: 후보 넓히기로 Hugging Face에서 찾은 모델(modelId가 "hf:{저장소}")
export type RecommendationOrigin = 'catalog' | 'hf';

export type RecommendationCandidate = {
  modelId: ModelId;
  origin: RecommendationOrigin;
  model: string;
  quantization: string;
  requiredBytes: number;
  usagePct: number;
  status: 'ok' | 'tight';
  // 빈 배열이면 지원 언어를 모른다(hf 후보)
  languages: string[];
  // 최신 LMArena 점수. 리더보드에 없으면 null(hf 후보는 늘 null).
  score: number | null;
  ollamaTag: string | null;
  // Gemini가 준 이유. 규칙 추천이면 null.
  reason: string | null;
};

export type RecommendationResponse = {
  recommendationId: RecommendationId;
  source: 'gemini' | 'rule';
  fallbackReason: FallbackReason | null;
  summary: string | null;
  candidates: RecommendationCandidate[];
};

// F1-8. 테스트 결과로 쓸 모델 하나를 정한다.
export type DecisionResponse = {
  recommendationId: RecommendationId;
  runId: TestRunId;
  source: 'gemini' | 'rule';
  fallbackReason: FallbackReason | null;
  chosen: { ollamaTag: string; modelId: ModelId | null };
  reason: string;
  // 테스트한 모델 전체의 순위. 규칙이면 reason은 null.
  ranking: { ollamaTag: string; reason: string | null }[];
};

// F1-6·F1-7. 실행 id는 user.db 자동 증가 정수, 문항 id는 기준 데이터 slug다(docs/db-schema.md 3장).
export type TestRunId = number;
export type TestItemId = string;
export type TestRunStatus = 'running' | 'done' | 'cancelled' | 'failed';

// auto는 앱이 정한다(기본). custom·benchmark 지정은 개발·디버그용(기능명세 F1-6)
export type TestRunModeInput = 'auto' | TestRunMode;

export type TestRunInput = {
  modelTags: string[];
  purpose: string;
  itemCount?: number;
  mode?: TestRunModeInput;
  // 챗봇 비교 단계(F5-3)에서 부를 때 그 세션
  sessionId?: number;
};

export type TestRunProgress = {
  runId: TestRunId;
  ollamaTag: string;
  // 모델별 진행 문항 수
  done: number;
  total: number;
};

// F1-6 테스트 방식. custom은 Gemini 출제·채점, benchmark는 기준 데이터 문항·정답 비교
export type TestRunMode = 'custom' | 'benchmark';

export type TestItemResult = {
  // 기본 테스트는 기준 데이터 문항 id, 맞춤 테스트는 custom-{순번}
  itemId: TestItemId;
  // 문항 원문. 0003 이전에 저장됐고 기준 데이터에서도 빠진 문항이면 null
  question: string | null;
  ollamaTag: string;
  // 기본 테스트만 값이 있다. 맞춤 테스트는 null
  isCorrect: boolean | null;
  // 응답에서 뽑은 답(객관식은 선택지 문자). 뽑지 못하면 null
  answer: string | null;
  // 0~10. 기본 테스트는 정답 10·오답 0, 맞춤 테스트는 Gemini 점수.
  // 타임아웃이거나 채점을 받지 못하면 null
  score: number | null;
  // 맞춤 테스트 Gemini 채점 이유. 기본 테스트는 null
  judgeReason: string | null;
  // 타임아웃으로 응답을 받지 못한 문항은 null
  latencyMs: number | null;
  tokensPerSec: number | null;
  responseText: string | null;
  error: 'OLLAMA_TIMEOUT' | null;
  // 응답이 끝난 이유. length는 길이 제한으로 잘린 답(F5-6 "잘림"), error는 타임아웃.
  // 끝난 이유를 저장하기 전(0006 이전)에 돌린 문항이면 null
  finishReason: TestFinishReason | null;
};

export type TestFinishReason = 'stop' | 'length' | 'error';

export type TestModelSummary = {
  ollamaTag: string;
  // 맞춤 테스트는 7점 이상을 정답으로 센다
  correct: number;
  total: number;
  accuracyPct: number;
  // score 평균(0~10, 소수 첫째 자리). 점수가 하나도 없으면 null
  avgScore: number | null;
  // 응답을 하나도 받지 못하면 null
  avgLatencyMs: number | null;
  avgTokensPerSec: number | null;
  // 길이 제한으로 잘린 응답 수(F5-6, 결과 화면의 "잘린 응답 n개")
  truncated: number;
};

export type TestRunResult = {
  runId: TestRunId;
  purpose: string;
  // 실제로 쓴 방식. 맞춤 출제가 실패해 바뀌었으면 benchmark
  mode: TestRunMode;
  // 맞춤 테스트를 못 해 기본 테스트로 바뀐 이유
  fallbackReason: FallbackReason | null;
  // 챗봇 세션에서 돌렸으면 그 세션 id
  sessionId: number | null;
  status: TestRunStatus;
  // 실행 순서대로. 실행 중이면 지금까지의 결과로 계산한다.
  models: TestModelSummary[];
  items: TestItemResult[];
  startedAt: string;
  finishedAt: string | null;
};

// 엔티티 ID 타입(integer vs string)은 기능명세 미결 사항이라 둘 다 받는다.
// docs/db-schema.md 3장 ID 규칙이 합의되면 좁힌다.
export type EntityId = number | string;

// F2-1·F2-2
export type Snapshot = {
  id: EntityId;
  source: string;
  fetchedAt: string;
  modelCount: number;
};

// F2-3
export type ScoreEntry = {
  modelId: EntityId | null;
  model: string;
  score: number;
};

export type ScoreChange = {
  modelId: EntityId | null;
  model: string;
  before: number;
  after: number;
  delta: number;
};

export type SnapshotRef = Pick<Snapshot, 'id' | 'fetchedAt'>;

// F2-1: 내용이 직전 스냅샷과 같으면 새로 만들지 않는다.
export type LeaderboardFetchResult = Snapshot | { created: false };

export type LeaderboardDiffInput = {
  from?: EntityId;
  to?: EntityId;
};

export type LeaderboardDiffResponse = {
  from: SnapshotRef;
  to: SnapshotRef;
  added: ScoreEntry[];
  removed: ScoreEntry[];
  changed: ScoreChange[];
};

// F6-4. file: macOS·Windows의 server.log, journal: Linux systemd 저널
export type OllamaLogSource = 'file' | 'journal';

// nextOffset은 앱이 정한 이어 읽기 위치라 화면은 해석하지 않고 다음 요청의 fromOffset으로 그대로 넘긴다.
// reset이 true면 로그가 바뀌어(파일 교체 등) 이어 읽지 못하고 마지막 500줄을 새로 담았으니
// 화면은 보여 주던 내용을 비우고 text로 바꾼다.
export type OllamaLogs = {
  source: OllamaLogSource;
  // 파일 경로나 읽은 명령. 화면에 "로그 위치"로 보여 준다
  path: string;
  // 끝난 줄만 담는다. 새 줄이 없으면 빈 문자열
  text: string;
  nextOffset: string;
  reset: boolean;
};

// F1-5: running이 false일 때 installed로 '꺼짐'과 '미설치'를 구분한다.
export type OllamaStatus = {
  installed: boolean;
  running: boolean;
  version?: string;
};

// F1-1. 모델 id는 기준 데이터 slug다(docs/db-schema.md 3장).
export type ModelId = string;

export type ModelSummary = {
  id: ModelId;
  name: string;
  paramsB: number;
  languages: string[];
  purposes: string[];
  maxContext: number;
  license: string;
};

// F1-2. 양자화 목록은 기준 데이터에 적힌 순서 그대로다.
export type ModelVariant = {
  quantization: string;
  fileSizeBytes: number;
  ollamaTag: string | null;
};

export type ModelDetail = ModelSummary & {
  hfRepoId: string | null;
  variants: ModelVariant[];
};

// F1-11. 기준 데이터 값에 Hugging Face config의 구조 이름을 더한다. 받지 못하면 architecture만 null이다.
export type ModelCardConfig = {
  paramsB: number;
  architecture: string | null;
  numLayers: number;
  numKvHeads: number;
  headDim: number;
  maxContext: number;
  license: string;
};

// Modelfile PARAMETER 값. 숫자로 읽히면 number, 같은 키가 여러 줄이면(stop 등) 배열이다.
export type OllamaOptionValue = string | number | Array<string | number>;

// F1-11. 이 모델의 양자화 중 Ollama에 설치된 첫 태그의 /api/show 정보
export type ModelCardOllama = {
  ollamaTag: string;
  // Ollama 표기 그대로("8.2B")
  parameterSize: string | null;
  quantization: string | null;
  template: string | null;
  defaultOptions: Record<string, OllamaOptionValue>;
};

// F1-11. readme는 마크다운 원문(최대 200KB)이라 렌더러가 sanitize해서 보여 준다.
// offline이면 Hugging Face에서 새로 받지 못해 지난 캐시나 기준 데이터 값만 담았다.
export type ModelCard = {
  modelId: ModelId;
  hfRepoId: string | null;
  hfUrl: string | null;
  readme: string | null;
  config: ModelCardConfig;
  // Ollama가 꺼져 있거나 설치하지 않았으면 null
  ollama: ModelCardOllama | null;
  // Hugging Face에서 받은 시각(ISO). 한 번도 받지 못했으면 null
  fetchedAt: string | null;
  offline: boolean;
};

// 생략한 조건은 거르지 않는다.
export type ModelListInput = {
  purpose?: string;
  language?: string;
};

// F1-9. 키 원문은 어떤 형태로도 렌더러에 돌려주지 않는다.
export type GeminiStatus = {
  configured: boolean;
  // OS 보안 저장소를 쓸 수 있는지. false면 키를 저장할 수 없다.
  encryptionAvailable: boolean;
};

// settings:get·set 허용 키와 값 형식(기능명세 8장 "설정 채널"). 비밀 값(Gemini 키)은 넣지 않는다.
export type AppSettings = {
  // F1-4 설명에 쓸 Ollama 태그. null이면 설치된 모델 중 가장 작은 것
  explainModel: string | null;
};

export type AppSettingKey = keyof AppSettings;

// F5 챗봇. 한 문제 = 한 세션이고 상담(Gemini) → 비교(앱) → 해결(로컬 모델) 단계로 이어진다(기능명세 8장).
export type ChatSessionId = number;
export type ChatMessageId = number;
export type ChatStage = 'consult' | 'compare' | 'solve';
export type ChatRole = 'user' | 'assistant' | 'system';
// 카드 kind의 content는 가리키는 id의 JSON이다(docs/db-schema.md 6.8)
export type ChatMessageKind =
  | 'text'
  | 'recommendation'
  | 'compare'
  | 'decision'
  | 'handoff';
export type ChatProvider = 'gemini' | 'ollama';
export type ChatFinishReason = 'stop' | 'length' | 'cancelled' | 'error';

// F5-2 상담에서 Gemini가 파악한 내용. ready이고 purpose가 있으면 추천(F5-3)으로 넘길 수 있다.
export type ChatIntake = {
  ready: boolean;
  title: string | null;
  purpose: string | null;
  language: string | null;
  contextLength: number;
  problemSummary: string | null;
};

// F5-5 메시지별 추론 기록. 사용자 메시지와 앱 카드는 provider·model과 측정값이 null이다.
export type ChatMessage = {
  id: ChatMessageId;
  sessionId: ChatSessionId;
  role: ChatRole;
  kind: ChatMessageKind;
  stage: ChatStage;
  content: string;
  provider: ChatProvider | null;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  ttftMs: number | null;
  latencyMs: number | null;
  loadMs: number | null;
  tokensPerSec: number | null;
  // 보낸 Ollama 옵션(num_ctx 등). 해결 대화에서 문맥 넘침으로 오래된 메시지를 빼고 보냈으면
  // droppedMessages(뺀 개수)도 들어 있다. 화면은 "앞 대화 일부를 모델이 보지 못합니다"를 띄운다
  options: Record<string, unknown> | null;
  // 카드 메시지(F5-3)의 내용. chat:getSession이 content의 id로 채운다
  // kind: recommendation이면 F1-3 응답, kind: decision이면 F1-8 응답. 비교 카드(runId)는 test:getResult로 불러온다
  recommendation?: RecommendationResponse;
  decision?: DecisionResponse;
  // 생성 중이면 null
  finishReason: ChatFinishReason | null;
  // 상담은 5장 fallbackReason 값, 해결 대화는 OLLAMA_TIMEOUT·OLLAMA_UNAVAILABLE
  error: string | null;
  createdAt: string;
};

export type ChatSessionSummary = {
  id: ChatSessionId;
  // 첫 사용자 메시지 전까지 빈 문자열
  title: string;
  stage: ChatStage;
  chosenOllamaTag: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChatSessionDetail = ChatSessionSummary & {
  intake: ChatIntake | null;
  problemSummary: string | null;
  recommendationId: RecommendationId | null;
  runId: TestRunId | null;
  decisionId: number | null;
  // 시간순
  messages: ChatMessage[];
};

export type ChatSendResponse = {
  userMessageId: ChatMessageId;
  assistantMessageId: ChatMessageId;
};

// F5-3. chat:startCompare 단계 이벤트
export type ChatCompareStep = 'pull' | 'test' | 'done' | 'failed' | 'cancelled';

export type ChatCompareProgress = {
  sessionId: ChatSessionId;
  jobId: string;
  step: ChatCompareStep;
  // 테스트를 시작한 뒤부터 있다
  runId?: TestRunId;
};

// F4-1·F4-2. 설치된 모델 한 건. 저장소의 digest 같은 내부 값은 담지 않는다.
export type InstalledModel = {
  id: number;
  // 번들 DB에 없는 로컬 설치 모델이면 null
  modelId: string | null;
  model: string;
  // source가 ollama일 때만 값이 있다
  ollamaTag: string | null;
  quantization: string | null;
  revisionSha: string | null;
  installedAt: string;
  source: 'ollama' | 'hf';
  sizeBytes: number;
  // source가 hf일 때만 값이 있다
  filePath: string | null;
  // source가 hf일 때 사용자가 넣은 Hugging Face 저장소(owner/repo). 넣지 않았거나 ollama면 null.
  // 업데이트 확인(F4-3)이 이 저장소와 비교한다
  hfRepoId: string | null;
  // 설치 중이면 null. installed:scan은 삭제되지 않은 항목만 돌려준다
  removedAt: string | null;
  // 저장하지 않고 응답할 때 계산한다. hf는 filePath가 지금 일반 파일인지, ollama는 null.
  // false여도 자동으로 빼지 않는다(외장·네트워크 드라이브가 잠시 빠졌을 수 있다).
  fileFound: boolean | null;
};

// F4-2. installed:create 요청. 파일 크기는 Main이 읽으므로 받지 않는다
export type InstalledCreateRequest = {
  modelId: ModelId;
  quantization: string;
  revisionSha?: string;
  // 파일을 받은 Hugging Face 저장소. 주소(https://huggingface.co/owner/repo/...)나 owner/repo를 그대로 보내면
  // Main이 owner/repo로 바꾼다. 생략하거나 빈 문자열이면 저장소 없음(업데이트 확인은 판정하지 않음)
  hfRepoId?: string;
  // 절대 경로. installed:selectFile이 돌려준 값을 그대로 쓴다
  filePath: string;
};

// F4-2. installed:create 응답. 같은 파일(실제 경로가 같음)이 이미 등록돼 있으면 그 행을 입력으로 고치고
// created: false다. 이때 item.id·installedAt은 기존 값이다.
export type InstalledCreateResponse = {
  item: InstalledModel;
  created: boolean;
};

// F4-2. installed:unregister 요청. hf 행의 id(InstalledModel.id)
export type InstalledUnregisterRequest = {
  installedId: number;
};

// F4-3. installed:checkUpdate 요청. 설치 항목 id(InstalledModel.id)
export type InstalledCheckUpdateRequest = {
  installedId: number;
};

// F4-3. 업데이트를 판정하지 못한 이유. 판정했으면 null이다.
// - no_source: hf 행에 저장소가 없다(등록 때 넣지 않음)
// - source_not_found: 저장소·태그가 없거나 접근할 수 없다(삭제와 비공개를 구분할 수 없다).
//   ollama 행은 공개 레지스트리 밖의 이름(hf.co/…, 개인 레지스트리)과, 레지스트리에 없는 이름으로
//   로컬에서 만든 모델(ollama create·cp)도 여기다
// - file_not_matched: 저장소에서 이 파일의 후속 파일을 하나로 정하지 못했거나,
//   이 파일이 그 저장소에서 받은 것인지 확인하지 못했다
export type UpdateUndeterminedReason =
  | 'no_source'
  | 'source_not_found'
  | 'file_not_matched';

// hf는 후속 파일(저장소 안 경로). ollama는 로컬에 없는 레이어이고 fileName은 레이어 종류(model, template 등)다
export type UpdateChangedFile = {
  fileName: string;
  sizeBytes: number;
};

// F4-3. installed:checkUpdate 응답
export type UpdateCheckResponse = {
  // 계산하지 않았으면(no_source) null. hf는 로컬 파일 sha256의 앞 12자, ollama는 설치 digest의 앞 12자
  installedRevision: string | null;
  // 판정하지 못했으면 null. hf는 최신 파일 sha256의 앞 12자.
  // ollama는 레지스트리 태그 digest의 앞 12자(list 태그면 llamacpp 자식의 digest)이고,
  // list의 다른 자식(Apple Silicon의 mlx 자식)과 같아 최신이면 설치 digest의 앞 12자다.
  latestRevision: string | null;
  // 판정하지 못했으면 false
  hasUpdate: boolean;
  // 업데이트에 받아야 할 것. 업데이트가 없거나 셀 수 없으면 빈 배열
  changedFiles: UpdateChangedFile[];
  // changedFiles 크기의 합. 업데이트가 없으면 0, 셀 수 없으면 null
  // (ollama: 로컬 Ollama에 물을 수 없거나, macOS에서 manifest list 태그라 어느 자식을 받을지 모르거나,
  // 크기를 셀 자식 manifest를 받지 못함). ollama는 업데이트여도 레이어가 모두 로컬에 있으면 0이다
  downloadSizeBytes: number | null;
  undeterminedReason: UpdateUndeterminedReason | null;
};

// F4-4. installed:pull 요청. sessionId는 챗봇 비교 단계에서 받을 때만 보낸다
export type InstalledPullRequest = {
  ollamaTag: string;
  sessionId?: ChatSessionId;
};

// F4-5. installed:remove 요청. sessionId는 비교 뒤 정리(F1-8 "결정 뒤 정리")에서만 보낸다
export type InstalledRemoveRequest = {
  ollamaTag: string;
  sessionId?: ChatSessionId;
};

// F4-5. ollamaTag는 요청한 태그(앞뒤 공백 제거)다.
// freedBytes는 삭제 전 /api/tags 크기로 어림한 값이다. 같은 digest의 다른 이름이 남아 있으면 0이다.
export type InstalledRemoveResponse = {
  ollamaTag: string;
  freedBytes: number;
};

// F4-6. 모델별 실행 옵션. null이면 기본값을 쓴다(해결 대화는 세션 문맥 길이(최소 8,192), 비교 플레이그라운드는 8,192).
// 지금은 문맥 길이만 있다. 나머지 옵션은 미래 확장이다(명세 13장).
export type ModelSettings = {
  numCtx: number | null;
};

export type ModelSettingsGetRequest = {
  ollamaTag: string;
};

// F4-6. settings는 부분 업데이트다. 없는 키는 그대로 두고, null인 키는 기본값으로 되돌린다.
export type ModelSettingsSetRequest = {
  ollamaTag: string;
  settings: Partial<ModelSettings>;
};

export type ModelSettingsResponse = {
  // 요청한 태그(앞뒤 공백 제거)
  ollamaTag: string;
  settings: ModelSettings;
  // 문맥 길이 입력 범위. max는 models.json의 maxContext이고, 카탈로그 밖 모델은 Ollama가 알려 준 값이다.
  // 어느 쪽이든 1,048,576(앱 전체 최대)을 넘지 않는다. 알 수 없으면(Ollama가 꺼져 있거나 모델 정보에 없음) null이고,
  // 그때도 1,048,576보다 큰 값은 저장할 수 없다
  numCtxRange: { min: number; max: number | null };
  // 메모리 미리 보기(compat:estimate)에 넘길 모델과 양자화. 카탈로그 모델이면 그 변형, hf.co 태그면 hf: id와 양자화(F1-3).
  // 그 밖의 카탈로그 밖 모델이면 둘 다 null. hf: 모델의 compat:estimate는 네트워크 오류로 실패할 수 있다
  modelId: ModelId | null;
  quantization: string | null;
};

// F4-4. 모델 받기 진행률. 바이트는 Ollama가 알려 준 뒤부터 있다.
// status의 끝 값: 'success'(성공, Ollama의 마지막 줄), 'cancelled'(취소), 'failed'(실패, code 포함).
// 그 밖의 값은 Ollama가 보낸 진행 단계 문구('pulling manifest' 등)라 화면 판단에 쓰지 않는다.
export type InstalledPullProgress = {
  jobId: string;
  ollamaTag: string;
  completedBytes?: number;
  totalBytes?: number;
  status: string;
  // status가 'failed'일 때만 있다(명세 9장 에러 코드)
  code?: string;
};

// 상담(Gemini)은 완성된 답을 done 조각 하나로, 해결(Ollama)은 토큰 조각들로 보낸다.
// 해결 대화의 done 조각은 text가 빈 문자열이고, 완성된 답은 message.content에 있다.
export type ChatSendChunk = {
  sessionId: ChatSessionId;
  messageId: ChatMessageId;
  text: string;
  done: boolean;
  // done이면 저장된 메시지(추론 기록·오류 포함)
  message?: ChatMessage;
};

// F1-10. 설치된 두 모델에 같은 질문을 순서대로 보낸다. 결과는 저장하지 않는다.
export type CompareSendInput = {
  // 설치된 Ollama 태그 정확히 2개(서로 달라야 한다). 이 순서대로 생성한다
  modelTags: [string, string];
  // 1~8,000자
  prompt: string;
  // 시스템 지시문(선택, 최대 8,000자)
  system?: string;
};

// 모델 하나의 결과. 취소·실패해도 받은 데까지 content에 담는다.
export type CompareModelResult = {
  content: string;
  // length는 길이 제한으로 잘린 답(F5-6 "잘림" 표시)
  finishReason: 'stop' | 'length' | 'cancelled' | 'error';
  // finishReason이 error일 때 OLLAMA_TIMEOUT·OLLAMA_UNAVAILABLE·INTERNAL_ERROR, 아니면 null
  error: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  // 모델을 메모리에 올린 시간(Ollama load_duration)
  loadMs: number | null;
  // 요청부터 첫 토큰까지. 토큰을 받지 못했으면 null
  ttftMs: number | null;
  latencyMs: number | null;
  tokensPerSec: number | null;
};

// 모델별 토큰 조각. 모델마다 마지막에 done: true 조각(text는 빈 문자열)이 한 번 오고 result가 있다.
// 첫 모델의 done 조각이 오기 전까지 두 번째 모델은 "앞 모델 생성이 끝나면 시작" 상태다.
// 취소하면 아직 시작하지 않은 모델도 finishReason: cancelled로 done 조각을 보낸다.
export type CompareSendChunk = {
  compareId: string;
  ollamaTag: string;
  text: string;
  done: boolean;
  result?: CompareModelResult;
};

export type FitlmApi = {
  settings: {
    get: <K extends AppSettingKey>(input: {
      key: K;
    }) => Promise<IpcResult<{ key: K; value: AppSettings[K] }>>;
    // value가 null이면 기본값으로 되돌린다.
    set: <K extends AppSettingKey>(input: {
      key: K;
      value: AppSettings[K];
    }) => Promise<IpcResult<null>>;
  };
  gemini: {
    status: () => Promise<IpcResult<GeminiStatus>>;
    // 키를 Gemini로 확인한 뒤 암호화해 저장한다. 저장을 Gemini 사용 동의로 본다.
    setKey: (input: { apiKey: string }) => Promise<IpcResult<null>>;
    clearKey: () => Promise<IpcResult<null>>;
  };
  models: {
    list: (
      input?: ModelListInput,
    ) => Promise<IpcResult<{ items: ModelSummary[] }>>;
    get: (input: { modelId: ModelId }) => Promise<IpcResult<ModelDetail>>;
    // 네트워크를 쓰므로 상세 화면의 "모델 카드" 탭을 열 때 따로 부른다.
    getCard: (input: { modelId: ModelId }) => Promise<IpcResult<ModelCard>>;
  };
  ollama: {
    status: () => Promise<IpcResult<OllamaStatus>>;
    openDownload: () => Promise<IpcResult<null>>;
    // 메모리에서 내린다(F6-2). 테스트·해결 대화가 이 모델로 생성 중이면 LOCAL_MODEL_BUSY.
    unload: (input: { ollamaTag: string }) => Promise<IpcResult<null>>;
    // F6-4. 처음엔 마지막 500줄, fromOffset을 주면 그 뒤에 추가된 줄만. 볼 수 없으면 LOG_UNAVAILABLE
    // (message에 로그 위치·권한 안내가 있다).
    logs: (input?: { fromOffset?: string }) => Promise<IpcResult<OllamaLogs>>;
  };
  dashboard: {
    // 최근 30분 버퍼를 돌려주고 이후 intervalMs(1,000~10,000, 기본 2,000)마다 onMetrics로 보낸다.
    // 이미 시작했으면 간격만 바꾼다.
    start: (input?: {
      intervalMs?: number;
    }) => Promise<IpcResult<{ samples: ResourceSample[] }>>;
    // 보내기를 멈추고 5초 수집으로 돌아간다.
    stop: () => Promise<IpcResult<null>>;
    onMetrics: (callback: (sample: ResourceSample) => void) => () => void;
    // F6-3. 챗봇 메시지(F5-5)와 테스트 결과(F1-6)를 기간별로 모은다.
    usage: (input: { range: UsageRange }) => Promise<IpcResult<UsageResponse>>;
  };
  gpus: {
    // 번들 GPU 목록을 이름·별칭 부분 일치로 검색한다. 결과 순서는 기준 데이터 순서다.
    list: (input?: GpuListInput) => Promise<IpcResult<{ items: GpuInfo[] }>>;
  };
  hardware: {
    // F3-1. 저장된 프로필이 있으면 그것을, 없거나 force가 true면 새로 감지해 저장하고 돌려준다.
    // 감지 중 오류가 나면 HARDWARE_DETECT_FAILED이고, 화면은 GPU 직접 선택(gpus.list)으로 보낸다.
    detect: (
      input?: HardwareDetectInput,
    ) => Promise<IpcResult<HardwareProfile>>;
    // F3-3. 수동 보정을 저장하고 보정이 반영된 프로필(confidence: 'manual')을 돌려준다.
    // null이면 보정을 지우고 다시 감지한 프로필을 돌려준다.
    // 빈 객체, 통합 메모리 GPU인데 availableBytes가 없으면 VALIDATION_ERROR, 없는 gpuId는 GPU_NOT_FOUND,
    // 저장된 프로필이 없는 상태에서 OS·CPU·RAM 조회까지 실패하면 HARDWARE_DETECT_FAILED.
    saveOverride: (
      input: HardwareOverrideInput | null,
    ) => Promise<IpcResult<HardwareProfile>>;
    // F3-1 하드웨어 정보 수집 동의. null은 아직 묻지 않음. 동의하지 않으면 자동 감지(detect의 새 감지,
    // saveOverride(null))는 HARDWARE_CONSENT_REQUIRED이고, 수동 보정은 OS·CPU·RAM 기본값으로 저장된다.
    getConsent: () => Promise<IpcResult<{ granted: boolean | null }>>;
    // false(거부·철회)면 저장된 사양(감지·보정 모두)을 지운다.
    setConsent: (input: { granted: boolean }) => Promise<IpcResult<null>>;
  };
  compat: {
    // F3-4. 양자화×문맥 길이별 필요 메모리·판정·예상 속도.
    // modelId가 없으면 MODEL_NOT_FOUND, 모델에 없는 양자화가 있거나 hardware도 저장된 사양도 없으면 VALIDATION_ERROR.
    estimate: (input: CompatInput) => Promise<IpcResult<CompatibilityResponse>>;
  };
  leaderboard: {
    // LMArena에서 새로 받아 스냅샷을 만든다. 네트워크가 필요하다.
    fetch: () => Promise<IpcResult<LeaderboardFetchResult>>;
    listSnapshots: () => Promise<IpcResult<{ items: Snapshot[] }>>;
    // 인자를 생략하면 최신 두 스냅샷을 비교한다.
    diff: (
      input?: LeaderboardDiffInput,
    ) => Promise<IpcResult<LeaderboardDiffResponse>>;
  };
  recommend: {
    // F1-3. Gemini가 실행 가능한 후보 중에서 추천한다. 못 쓰면 규칙으로 대체하고 source: rule.
    create: (
      input: RecommendInput,
    ) => Promise<IpcResult<RecommendationResponse>>;
    // 생성이 끝나면 전체 설명을 돌려준다. 생성 중 토큰은 onExplainChunk로 온다.
    // source가 template이면 스트리밍으로 받은 글을 응답의 explanation으로 바꿔 보여 준다.
    explain: (input: {
      recommendationId: RecommendationId;
    }) => Promise<IpcResult<ExplanationResponse>>;
    cancelExplain: (input: {
      recommendationId: RecommendationId;
    }) => Promise<IpcResult<null>>;
    onExplainChunk: (callback: (chunk: ExplanationChunk) => void) => () => void;
    // F1-8. Gemini를 못 쓰면 규칙(정답률 → 속도)으로 정하고 source: rule로 알려 준다.
    // sessionId를 주면 결정 id를 그 챗봇 세션에 저장하고 결정 카드를 남긴다(F5-3).
    decide: (input: {
      recommendationId: RecommendationId;
      runId: TestRunId;
      sessionId?: ChatSessionId;
    }) => Promise<IpcResult<DecisionResponse>>;
  };
  test: {
    // runId를 바로 돌려주고 실행은 백그라운드로 이어진다.
    // mode는 실제로 정해진 방식
    run: (
      input: TestRunInput,
    ) => Promise<IpcResult<{ runId: TestRunId; mode: TestRunMode }>>;
    cancel: (input: { runId: TestRunId }) => Promise<IpcResult<null>>;
    getResult: (input: {
      runId: TestRunId;
    }) => Promise<IpcResult<TestRunResult>>;
    listRuns: () => Promise<IpcResult<{ items: TestRunResult[] }>>;
    // 구독 해제 함수를 돌려준다.
    onRunProgress: (
      callback: (progress: TestRunProgress) => void,
    ) => () => void;
  };
  chat: {
    // ollamaTag가 없으면 상담 단계(Gemini 키 필요), 있으면 바로 해결 단계로 만든다.
    createSession: (input: {
      ollamaTag?: string;
    }) => Promise<IpcResult<ChatSessionDetail>>;
    listSessions: () => Promise<IpcResult<{ items: ChatSessionSummary[] }>>;
    getSession: (input: {
      sessionId: ChatSessionId;
    }) => Promise<IpcResult<ChatSessionDetail>>;
    deleteSession: (input: {
      sessionId: ChatSessionId;
    }) => Promise<IpcResult<null>>;
    // 사용자 메시지를 저장하고 id를 바로 돌려준다. 답은 onSendChunk로 온다.
    send: (input: {
      sessionId: ChatSessionId;
      text: string;
    }) => Promise<IpcResult<ChatSendResponse>>;
    cancelSend: (input: {
      sessionId: ChatSessionId;
    }) => Promise<IpcResult<null>>;
    // 고른 로컬 모델로 해결 단계를 시작한다. 해결 중에 부르면 모델을 바꾼다(새 구분선).
    startSolve: (input: {
      sessionId: ChatSessionId;
      ollamaTag: string;
    }) => Promise<IpcResult<ChatSessionDetail>>;
    // 상담 intake로 F1-3 추천을 받아 비교 단계로 넘어간다. 추천 카드도 대화에 남긴다.
    // hardware를 생략하면 저장된 PC 사양을 쓰고, 그것도 없으면 VALIDATION_ERROR.
    recommend: (input: {
      sessionId: ChatSessionId;
      limit?: number;
      hardware?: HardwareInput;
    }) => Promise<IpcResult<RecommendationResponse>>;
    // 이번 추천 후보 1~2개를 받고(없는 것만) 테스트한다. jobId를 바로 돌려주고 진행은 onCompareProgress로 온다.
    startCompare: (input: {
      sessionId: ChatSessionId;
      ollamaTags: string[];
    }) => Promise<IpcResult<{ jobId: string }>>;
    cancelCompare: (input: { jobId: string }) => Promise<IpcResult<null>>;
    onCompareProgress: (
      callback: (progress: ChatCompareProgress) => void,
    ) => () => void;
    // 구독 해제 함수를 돌려준다.
    onSendChunk: (callback: (chunk: ChatSendChunk) => void) => () => void;
  };
  installed: {
    // Ollama 설치 모델을 읽어 user.db와 맞추고 현재 설치된 항목을 돌려준다(F4-1).
    // Ollama가 꺼져 있으면 OLLAMA_UNAVAILABLE. 이미 스캔 중이면 그 결과를 함께 받는다.
    scan: () => Promise<IpcResult<{ items: InstalledModel[] }>>;
    // 삭제되지 않은 설치 항목만 user.db에서 읽는다. Ollama를 부르지 않는다(F4-2).
    // 오류: INTERNAL_ERROR(user.db를 열지 못함).
    list: () => Promise<IpcResult<{ items: InstalledModel[] }>>;
    // 단일 .gguf 파일 선택 대화상자를 연다(F4-2). 취소하면 data가 null이다.
    // 오류: INTERNAL_ERROR(대화상자를 열지 못함).
    selectFile: () => Promise<IpcResult<{ filePath: string } | null>>;
    // Ollama 밖에서 받은 GGUF 파일을 source 'hf'로 등록한다(F4-2). sizeBytes는 Main이 파일에서 읽는다.
    // 저장하는 filePath는 링크와 ..을 푼 실제 경로다. 같은 파일이 이미 등록돼 있으면 그 행을 고치고
    // created: false를 돌려준다(목록에서 같은 id 항목을 바꾼다).
    // 오류: VALIDATION_ERROR(절대 경로·.gguf가 아니거나 형식 오류), MODEL_NOT_FOUND(없는 modelId),
    // FILE_NOT_FOUND(없거나 읽을 수 없거나 일반 파일이 아님), INTERNAL_ERROR.
    create: (
      input: InstalledCreateRequest,
    ) => Promise<IpcResult<InstalledCreateResponse>>;
    // hf 행을 목록에서 뺀다(removedAt만 찍음, F4-2). GGUF 파일은 지우지 않고, 파일이 없어도 뺄 수 있다.
    // "파일 다시 선택"은 selectFile → create → 옛 id unregister로 한다.
    // 오류: VALIDATION_ERROR(형식 오류, ollama 행 id는 remove로 지움),
    // INSTALLED_NOT_FOUND(없거나 이미 뺀 id), INTERNAL_ERROR.
    unregister: (input: InstalledUnregisterRequest) => Promise<IpcResult<null>>;
    // 설치 항목의 새 버전을 확인한다(F4-3). 판정하지 못하면 오류가 아니라 undeterminedReason으로 알린다.
    // hf 행은 로컬 파일의 sha256을 계산해(크기·수정 시각이 같으면 저장한 값을 씀) 등록 때 넣은 저장소와 비교한다.
    // 큰 파일의 첫 확인은 해시 계산만큼 걸린다.
    // ollama 행은 마지막 스캔의 digest를 Ollama 레지스트리 태그와 비교한다. Ollama가 꺼져 있어도 판정하고,
    // 그때 업데이트면 받을 크기(downloadSizeBytes)만 null이다.
    // 오류: VALIDATION_ERROR, INSTALLED_NOT_FOUND(없거나 뺀 id), FILE_NOT_FOUND(hf 행의 로컬 파일이 없음),
    // NETWORK_UNAVAILABLE, UPSTREAM_RATE_LIMITED, INTERNAL_ERROR.
    checkUpdate: (
      input: InstalledCheckUpdateRequest,
    ) => Promise<IpcResult<UpdateCheckResponse>>;
    // 모델 받기를 시작하고 jobId를 바로 돌려준다(F4-4). 진행은 onPullProgress로 온다.
    // 받기 전에 compat:estimate로 판정하는 것은 화면 몫이다. 줄 서서 하나씩 받는다.
    // 같은 태그를 다시 부르면 진행 중인 jobId를 돌려준다.
    // 오류: VALIDATION_ERROR(models.json·hf.co 태그가 아님), SESSION_NOT_FOUND,
    // OLLAMA_UNAVAILABLE, DISK_SPACE_INSUFFICIENT.
    pull: (
      input: InstalledPullRequest,
    ) => Promise<IpcResult<{ jobId: string }>>;
    // 줄 서 있거나 받는 중인 받기를 멈춘다. 모르는 jobId여도 성공(null)이다.
    cancel: (input: { jobId: string }) => Promise<IpcResult<null>>;
    // Ollama 모델을 지우고 설치 기록에 removedAt을 찍는다(F4-5). model_settings는 남긴다.
    // sessionId를 보내면 그 세션이 새로 받은 모델만 지우고, 세션의 최종 선택 모델은 지우지 않는다.
    // 오류: VALIDATION_ERROR, SESSION_NOT_FOUND, INSTALLED_NOT_FOUND(Ollama에 없음, 기록도 정리함),
    // MODEL_NOT_REMOVABLE(세션 정리 대상이 아님), LOCAL_MODEL_BUSY(이 모델로 생성 중),
    // MODEL_PULL_IN_PROGRESS(이 모델을 받는 중), OLLAMA_UNAVAILABLE, OLLAMA_TIMEOUT, INTERNAL_ERROR.
    remove: (
      input: InstalledRemoveRequest,
    ) => Promise<IpcResult<InstalledRemoveResponse>>;
    // 받기 진행률·끝 상태(F4-4). 챗봇 비교(F5-3)가 받을 때도 보낸다.
    onPullProgress: (
      callback: (progress: InstalledPullProgress) => void,
    ) => () => void;
  };
  modelSettings: {
    // 모델의 실행 설정과 입력 범위를 읽는다(F4-6). 저장하지 않은 값은 null이다.
    // 카탈로그 밖 모델은 상한을 Ollama에 묻고, Ollama가 꺼져 있거나 모델이 없으면 상한만 null이다.
    // 오류: VALIDATION_ERROR, INTERNAL_ERROR.
    get: (
      input: ModelSettingsGetRequest,
    ) => Promise<IpcResult<ModelSettingsResponse>>;
    // 일부만 저장한다(F4-6). 해결 대화(F5-4)와 비교 플레이그라운드(F1-10)의 다음 요청부터 쓰고, 테스트(F1-6)에는 쓰지 않는다.
    // 문맥 길이가 compat:estimate 판정으로 no여도 저장한다(경고는 화면 몫).
    // 오류: VALIDATION_ERROR(범위 밖), INSTALLED_NOT_FOUND(카탈로그 밖 모델이 Ollama에 없음),
    // OLLAMA_UNAVAILABLE·OLLAMA_TIMEOUT(카탈로그 밖 모델의 상한을 확인하지 못함), INTERNAL_ERROR.
    set: (
      input: ModelSettingsSetRequest,
    ) => Promise<IpcResult<ModelSettingsResponse>>;
  };
  compare: {
    // 생성은 뒤에서 하고 compareId를 바로 돌려준다
    send: (
      input: CompareSendInput,
    ) => Promise<IpcResult<{ compareId: string }>>;
    // 끝났거나 없는 compareId여도 ok
    cancel: (input: { compareId: string }) => Promise<IpcResult<null>>;
    // 구독 해제 함수를 돌려준다.
    onSendChunk: (callback: (chunk: CompareSendChunk) => void) => () => void;
  };
};
