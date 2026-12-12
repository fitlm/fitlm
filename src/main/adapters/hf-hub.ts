import type {
  UpdateChangedFile,
  UpdateCheckResponse,
  UpdateUndeterminedReason,
} from '../../shared/ipc';

/** Hugging Face Hub 기본 엔드포인트 주소 */
export const HF_HUB_BASE_URL = 'https://huggingface.co';

/** Hugging Face Hub API 요청 기본 타임아웃(밀리초). 요청 하나마다 따로 적용한다. */
export const HF_HUB_TIMEOUT_MS = 30_000;

/**
 * 파일 목록을 읽을 때 따라가는 최대 쪽 수. 쪽당 1000개라 최대 1만 개까지 본다.
 * 이보다 큰 저장소는 `truncated`로 알리고 판정을 미룬다(명세 F4-3).
 */
export const HF_TREE_MAX_PAGES = 10;

// Hub가 받아 주는 최대 쪽 크기. 1001부터는 HTTP 400이다.
const HF_TREE_PAGE_SIZE = 1000;

// 앱이 받는 GGUF는 기본 브랜치의 것이므로 다른 리비전은 보지 않는다.
const HF_TREE_REVISION = 'main';

// installedRevision·latestRevision에 쓰는 sha256 앞자리 길이(명세 F4-3).
const REVISION_PREFIX_LENGTH = 12;

const HF_REPO_SEGMENT_MAX_LENGTH = 96;

/** Hugging Face Hub 어댑터에서 발생할 수 있는 기능명세 §9 기준 에러 코드 */
export type HfHubErrorCode =
  | 'NETWORK_UNAVAILABLE'
  | 'UPSTREAM_RATE_LIMITED'
  | 'VALIDATION_ERROR';

/** `HfHubError` 생성 옵션 */
export interface HfHubErrorOptions {
  statusCode?: number;
  retryAfterSec?: number;
  cause?: unknown;
}

/** Hugging Face Hub 연동 오류 */
export class HfHubError extends Error {
  readonly code: HfHubErrorCode;
  readonly statusCode?: number;
  readonly retryAfterSec?: number;

  constructor(
    code: HfHubErrorCode,
    message: string,
    options?: HfHubErrorOptions,
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'HfHubError';
    this.code = code;
    if (options?.statusCode !== undefined) {
      this.statusCode = options.statusCode;
    }
    if (options?.retryAfterSec !== undefined) {
      this.retryAfterSec = options.retryAfterSec;
    }
  }
}

/** 테스트·주입을 위한 HTTP `fetch` 함수 시그니처 */
export type HfFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Hugging Face Hub 어댑터 옵션 */
export interface HfHubAdapterOptions {
  fetchFn?: HfFetchFn;
  token?: string;
  baseUrl?: string;
  /** 요청 하나(헤더와 본문)마다 적용하는 제한 시간. 전체 확인에 거는 시간이 아니다. */
  timeoutMs?: number;
  /** 넘기면 진행 중인 모든 요청을 한꺼번에 멈춘다. */
  signal?: AbortSignal;
}

/** 저장소 트리에서 읽은 파일 한 개 */
export interface HfRepoFile {
  /** 저장소 안의 경로 */
  path: string;
  sizeBytes: number;
  /** LFS·Xet로 저장된 파일의 내용 sha256(소문자). LFS가 아니면 null */
  sha256: string | null;
}

/** `listHfRepoFiles` 결과 */
export interface HfRepoFileList {
  files: HfRepoFile[];
  /** 쪽 수 한도나 낯선 주소 때문에 목록을 끝까지 보지 못했으면 true */
  truncated: boolean;
}

/** 수동 등록 GGUF의 새 버전 확인 입력 */
export interface HfFileUpdateInput {
  /** `owner/repo` */
  repoId: string;
  /** 로컬 파일의 sha256(16진수 64자) */
  sha256: string;
  sizeBytes: number;
  fileName: string;
  quantization: string | null;
}

const VALID_REPO_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/i;
const GGUF_EXTENSION_REGEX = /\.gguf$/i;
// 분할 파일의 `-00002-of-00003`. 몇 번째 조각인지와 전체 조각 수를 따로 쓴다.
const SHARD_SUFFIX_REGEX = /-(\d{5})-of-(\d{5})$/i;
// 비전 투영 파일(mmproj)은 본 모델이 아니라서 후계 파일 후보에서 뺀다.
const MMPROJ_TOKEN_REGEX = /(?:^|[-_.])mmproj(?:[-_.]|$)/i;

const HF_WEB_HOSTS: ReadonlySet<string> = new Set([
  'huggingface.co',
  'www.huggingface.co',
  'hf.co',
]);

// 모델 저장소가 아니거나 사이트 고유 경로인 첫 구간. 실제 조직 이름으로 쓸 수 없다.
const RESERVED_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  'datasets',
  'spaces',
  'collections',
  'api',
  'models',
  'docs',
  'blog',
  'papers',
  'settings',
  'organizations',
]);

const defaultFetch: HfFetchFn = (url, init) => fetch(url, init);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeOptionalNonEmpty(
  value: string | null | undefined,
): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isValidRepoSegment(segment: string): boolean {
  return (
    segment.length <= HF_REPO_SEGMENT_MAX_LENGTH &&
    VALID_REPO_SEGMENT_REGEX.test(segment) &&
    segment !== '.' &&
    !segment.includes('..') &&
    !segment.includes('--')
  );
}

// Hub의 저장소 ID 규칙(huggingface_hub validate_repo_id)을 따른다. `..`·`--`를 넣거나
// `.git`으로 끝낼 수 없다. 이런 이름은 Hub에 있을 수 없어서 물어도 401만 돌아온다.
function isValidRepoName(owner: string, repo: string): boolean {
  return (
    isValidRepoSegment(owner) &&
    isValidRepoSegment(repo) &&
    !repo.endsWith('.git')
  );
}

function validateRepoId(repoId: string): string {
  const segments = repoId.split('/');
  const [owner, repo] = segments;
  if (
    segments.length !== 2 ||
    owner === undefined ||
    repo === undefined ||
    !isValidRepoName(owner, repo)
  ) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      '저장소 ID(repoId)는 owner/repo 형식이어야 합니다.',
    );
  }
  return repoId;
}

function validateSha256(sha256: string): string {
  if (!SHA256_REGEX.test(sha256)) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'sha256은 16진수 64자여야 합니다.',
    );
  }
  // Hub의 lfs.oid가 소문자라서 맞추어 비교한다.
  return sha256.toLowerCase();
}

function validateSizeBytes(sizeBytes: number): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'sizeBytes는 0 이상의 정수여야 합니다.',
    );
  }
}

function encodeRepoId(repoId: string): string {
  const [owner, repo] = repoId.split('/');
  return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function normalizeBaseUrl(rawBaseUrl?: string): string {
  if (rawBaseUrl === undefined) {
    return HF_HUB_BASE_URL;
  }
  const trimmed = rawBaseUrl.trim();
  if (trimmed.length === 0) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'baseUrl은 비어 있을 수 없습니다.',
    );
  }
  const normalized = trimmed.replace(/\/+$/, '');
  // 다음 쪽 주소의 출처를 비교하려면 URL로 읽혀야 한다.
  if (!URL.canParse(normalized)) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'baseUrl이 올바른 주소 형식이 아닙니다.',
    );
  }
  return normalized;
}

function resolveTimeoutMs(rawTimeoutMs?: number): number {
  if (rawTimeoutMs === undefined) {
    return HF_HUB_TIMEOUT_MS;
  }
  if (!Number.isFinite(rawTimeoutMs) || rawTimeoutMs <= 0) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'timeoutMs는 0보다 큰 유한한 숫자여야 합니다.',
    );
  }
  return rawTimeoutMs;
}

function parseRetryAfterSec(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  // 숫자 형식의 음수·소수(`-5`, `12.5`)는 V8 Date.parse에서 날짜로 오해석되므로 배제한다.
  if (/^-?\d+(\.\d+)?$/.test(trimmed) || !/[A-Za-z]/.test(trimmed)) {
    return undefined;
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isNaN(targetMs)) {
    return undefined;
  }
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) {
    return 0;
  }
  const seconds = Math.ceil(diffMs / 1000);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

function buildHeaders(
  token: string | undefined,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
  };
  const normalizedToken = normalizeOptionalNonEmpty(token);
  if (normalizedToken !== null) {
    headers.Authorization = `Bearer ${normalizedToken}`;
  }
  return headers;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// 사용자 입력과 파일 이름 해석
// ---------------------------------------------------------------------------

function stripQueryAndFragment(text: string): string {
  const end = text.search(/[?#]/);
  return end === -1 ? text : text.slice(0, end);
}

// `huggingface.co:443`처럼 기본 포트를 적은 주소는 포트 없는 주소와 같은 곳이다.
// 스킴이 없으면 http·https 어느 쪽의 기본 포트든 받는다. 다른 포트는 그대로 두어 Hub가 아니게 한다.
function stripDefaultPort(
  authority: string,
  scheme: string | undefined,
): string {
  const match = /^(.*):(\d+)$/.exec(authority);
  if (match === null) {
    return authority;
  }
  const [, host = '', port] = match;
  const lowerScheme = scheme?.toLowerCase();
  const isDefaultPort =
    (port === '443' && lowerScheme !== 'http') ||
    (port === '80' && lowerScheme !== 'https');
  return isDefaultPort ? host : authority;
}

/**
 * 사용자가 붙여 넣은 값을 `owner/repo`로 바꿉니다. 알아볼 수 없으면 null입니다.
 *
 * Hub 주소(`/tree/main` 같은 뒷부분, 기본 포트 포함)와 Ollama식 `hf.co/owner/repo:Q4_K_M`,
 * git 주소(`owner/repo.git`)를 받습니다. 저장소 ID로 쓸 수 없는 데이터셋·스페이스 주소는
 * 걸러 냅니다.
 */
export function parseHfRepoInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const parts = /^(?:([A-Za-z][A-Za-z0-9+.-]*):\/\/)?([^/?#]*)(.*)$/.exec(
    trimmed,
  );
  if (parts === null) {
    return null;
  }
  const [, scheme, authority = '', rest = ''] = parts;
  const host = stripDefaultPort(authority, scheme);
  const isHubHost = HF_WEB_HOSTS.has(host.toLowerCase());

  let segments: string[];
  if (scheme !== undefined || isHubHost) {
    if (scheme !== undefined && !/^https?$/i.test(scheme)) {
      return null;
    }
    // 주소 안의 `..`를 URL 파서가 접어 버리지 않도록 직접 자른다.
    const pathText = stripQueryAndFragment(rest);
    if (!isHubHost || !pathText.startsWith('/')) {
      return null;
    }
    // 저장소 뒤의 `/tree/main`, `/blob/...` 같은 경로는 쓰지 않는다.
    segments = pathText.slice(1).split('/');
  } else {
    if (/[?#]/.test(trimmed)) {
      return null;
    }
    segments = trimmed.split('/');
    if (segments.length === 3 && segments[2] === '') {
      segments.pop();
    }
    if (segments.length !== 2) {
      return null;
    }
  }

  const [owner, repoWithTag] = segments;
  if (owner === undefined || repoWithTag === undefined) {
    return null;
  }
  if (RESERVED_FIRST_SEGMENTS.has(owner.toLowerCase())) {
    return null;
  }
  const colonIndex = repoWithTag.indexOf(':');
  const repoWithSuffix =
    colonIndex === -1 ? repoWithTag : repoWithTag.slice(0, colonIndex);
  // git 주소의 `.git`은 저장소 이름이 아니다(Hub 이름은 `.git`으로 끝날 수 없다).
  const repo = repoWithSuffix.endsWith('.git')
    ? repoWithSuffix.slice(0, -'.git'.length)
    : repoWithSuffix;
  if (!isValidRepoName(owner, repo)) {
    return null;
  }
  return `${owner}/${repo}`;
}

interface GgufName {
  baseName: string;
  /** `.gguf`와 분할 접미사를 뺀 이름 */
  stem: string;
  /** 분할 파일이면 몇 번째 조각인지(`00002`), 아니면 null */
  shardIndex: string | null;
  /** 분할 파일이면 전체 조각 수(`00003`), 아니면 null */
  shardCount: string | null;
  isMmproj: boolean;
}

function getBaseName(path: string): string {
  const slashIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return path.slice(slashIndex + 1);
}

// 저장소 경로의 폴더 부분(끝 `/` 포함). 최상위면 빈 문자열
function getRepoDirName(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1);
}

// `.gguf` 파일이 아니면 null
function parseGgufName(path: string): GgufName | null {
  const baseName = getBaseName(path);
  if (!GGUF_EXTENSION_REGEX.test(baseName)) {
    return null;
  }
  const withoutExtension = baseName.replace(GGUF_EXTENSION_REGEX, '');
  const shard = SHARD_SUFFIX_REGEX.exec(withoutExtension);
  return {
    baseName,
    stem:
      shard === null
        ? withoutExtension
        : withoutExtension.slice(0, shard.index),
    shardIndex: shard === null ? null : (shard[1] ?? null),
    shardCount: shard === null ? null : (shard[2] ?? null),
    isMmproj: MMPROJ_TOKEN_REGEX.test(baseName),
  };
}

// `Q4_0`이 `Q4_0_4_4`에, `F16`이 `mmproj-F16`에 걸리지 않도록
// 양자화 이름은 이름 끝에 구분자(`-`, `_`, `.`)를 앞세워 놓일 때만 인정한다.
function buildQuantizationRegex(quantization: string): RegExp | null {
  const trimmed = quantization.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return new RegExp(`(?:^|[-._])${escapeRegExp(trimmed)}$`, 'i');
}

function matchesQuantizationName(
  name: GgufName,
  regex: RegExp | null,
): boolean {
  return regex !== null && !name.isMmproj && regex.test(name.stem);
}

/**
 * GGUF 파일 이름이 양자화 이름(`Q4_K_M` 등)에 해당하는지 봅니다.
 * 분할 접미사와 대소문자는 무시하고, 비전 투영 파일(mmproj)은 해당하지 않습니다.
 */
export function matchesQuantization(
  fileName: string,
  quantization: string,
): boolean {
  const name = parseGgufName(fileName);
  return (
    name !== null &&
    matchesQuantizationName(name, buildQuantizationRegex(quantization))
  );
}

/**
 * 로컬 파일의 새 버전으로 볼 수 있는 저장소 파일을 하나 고릅니다.
 *
 * 먼저 이름이 같은 파일을, 없으면 같은 양자화(분할 파일은 같은 조각 번호)의 파일을
 * 고릅니다. 후보가 여럿이면 어느 쪽이 새 버전인지 알 수 없으므로 null입니다.
 */
export function selectSuccessorFile(
  files: readonly HfRepoFile[],
  localFileName: string,
  quantization: string | null,
): HfRepoFile | null {
  const candidates: Array<{ file: HfRepoFile; name: GgufName }> = [];
  for (const file of files) {
    const name = parseGgufName(file.path);
    if (name !== null && !name.isMmproj) {
      candidates.push({ file, name });
    }
  }

  const localBaseName = getBaseName(localFileName);
  const sameName = candidates.filter(
    (candidate) => candidate.name.baseName === localBaseName,
  );
  if (sameName.length > 0) {
    return sameName.length === 1 ? (sameName[0]?.file ?? null) : null;
  }

  if (quantization === null) {
    return null;
  }
  const regex = buildQuantizationRegex(quantization);
  const localShardIndex = parseGgufName(localFileName)?.shardIndex ?? null;
  // 로컬이 분할 파일이면 같은 조각만, 아니면 분할되지 않은 파일만 후보로 삼는다.
  const sameQuantization = candidates.filter(
    (candidate) =>
      candidate.name.shardIndex === localShardIndex &&
      matchesQuantizationName(candidate.name, regex),
  );
  return sameQuantization.length === 1
    ? (sameQuantization[0]?.file ?? null)
    : null;
}

/**
 * 새 버전을 쓰려고 받아야 할 파일들을 돌려줍니다. 후속 파일이 분할 GGUF의 한 조각이면
 * 같은 폴더에서 이름과 전체 조각 수가 같은 조각을 모두 경로 순으로, 아니면 그 파일 하나입니다.
 * 조각 하나만 새로 받으면 다른 조각과 버전이 섞여 모델을 읽을 수 없기 때문입니다.
 */
export function collectSuccessorFiles(
  files: readonly HfRepoFile[],
  successor: HfRepoFile,
): HfRepoFile[] {
  const name = parseGgufName(successor.path);
  if (name === null || name.shardIndex === null) {
    return [successor];
  }
  const dirName = getRepoDirName(successor.path);
  return files
    .filter((file) => {
      const other = parseGgufName(file.path);
      return (
        other !== null &&
        other.shardIndex !== null &&
        other.stem === name.stem &&
        other.shardCount === name.shardCount &&
        getRepoDirName(file.path) === dirName
      );
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// ---------------------------------------------------------------------------
// HTTP 요청
// ---------------------------------------------------------------------------

interface RequestContext {
  fetchFn: HfFetchFn;
  baseUrl: string;
  baseOrigin: string;
  token: string | undefined;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}

function createRequestContext(options?: HfHubAdapterOptions): RequestContext {
  const baseUrl = normalizeBaseUrl(options?.baseUrl);
  return {
    fetchFn: options?.fetchFn ?? defaultFetch,
    baseUrl,
    baseOrigin: new URL(baseUrl).origin,
    token: options?.token,
    timeoutMs: resolveTimeoutMs(options?.timeoutMs),
    signal: options?.signal,
  };
}

interface JsonResponse {
  headers: Headers;
  body: unknown;
}

function malformedResponse(detail: string): HfHubError {
  return new HfHubError(
    'NETWORK_UNAVAILABLE',
    `Hugging Face Hub 응답 형식이 올바르지 않습니다: ${detail}`,
  );
}

/**
 * JSON을 돌려주는 요청 하나를 보냅니다.
 *
 * 제한 시간은 요청마다 새로 재서 헤더뿐 아니라 본문 읽기까지 덮습니다. 확인 한 번에
 * 트리 최대 10쪽과 LFS 확인이 이어지는데, 전체에 시간을 걸면 큰 저장소만 늘 실패하기
 * 때문입니다. 바깥에서 받은 signal은 모든 요청을 멈춥니다.
 */
async function requestJson(
  ctx: RequestContext,
  url: string,
  init: RequestInitLite,
): Promise<JsonResponse> {
  return requestBody(ctx, url, init, 'json');
}

interface RequestInitLite {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

/** 본문을 문자열로 받는 요청. 제한 시간·한도·오류 처리는 `requestJson`과 같습니다. */
async function requestText(
  ctx: RequestContext,
  url: string,
  init: RequestInitLite,
): Promise<string> {
  const { body } = await requestBody(ctx, url, init, 'text');
  if (typeof body !== 'string') {
    throw malformedResponse('본문이 문자열이 아닙니다.');
  }
  return body;
}

async function requestBody(
  ctx: RequestContext,
  url: string,
  init: RequestInitLite,
  read: 'json' | 'text',
): Promise<JsonResponse> {
  const controller = new AbortController();
  let timedOut = false;

  const createAbortError = (cause?: unknown): HfHubError =>
    new HfHubError(
      'NETWORK_UNAVAILABLE',
      timedOut
        ? 'Hugging Face Hub 요청 시간이 초과되었습니다.'
        : 'Hugging Face Hub 요청이 중단되었습니다.',
      cause !== undefined ? { cause } : undefined,
    );

  if (ctx.signal?.aborted) {
    throw createAbortError();
  }

  const onExternalAbort = (): void => {
    controller.abort(ctx.signal?.reason);
  };
  ctx.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Request timed out'));
  }, ctx.timeoutMs);

  // fetch나 json()이 abort를 무시하고 멈춰 있어도 요청을 끝내려고 직접 경주시킨다.
  const abortPromise = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => {
        reject(createAbortError());
      },
      { once: true },
    );
  });
  // 경주가 끝난 뒤에 나는 거부가 처리되지 않은 거부로 남지 않게 한다.
  abortPromise.catch(() => undefined);

  const toRequestError = (error: unknown, message: string): HfHubError => {
    if (error instanceof HfHubError) {
      return error;
    }
    if (controller.signal.aborted) {
      return createAbortError(error);
    }
    return new HfHubError('NETWORK_UNAVAILABLE', message, { cause: error });
  };

  try {
    let response: Response;
    try {
      response = await Promise.race([
        ctx.fetchFn(url, { ...init, signal: controller.signal }),
        abortPromise,
      ]);
    } catch (error: unknown) {
      throw toRequestError(error, 'Hugging Face Hub에 연결할 수 없습니다.');
    }

    if (response.status === 429) {
      throw new HfHubError(
        'UPSTREAM_RATE_LIMITED',
        'Hugging Face Hub 요청 한도를 초과했습니다.',
        {
          statusCode: 429,
          retryAfterSec: parseRetryAfterSec(response.headers),
        },
      );
    }

    if (!response.ok) {
      // 읽지 않는 본문을 붙잡고 있지 않게 닫는다.
      void response.body?.cancel().catch(() => undefined);
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        `Hugging Face Hub 요청이 실패했습니다 (HTTP ${response.status}).`,
        { statusCode: response.status },
      );
    }

    let body: unknown;
    try {
      body = await Promise.race<unknown>([
        read === 'json' ? response.json() : response.text(),
        abortPromise,
      ]);
    } catch (error: unknown) {
      // 파싱 오류의 원인 메시지에는 응답 본문 조각(서명된 다운로드 주소 등)이
      // 들어갈 수 있어 cause로 남기지 않는다.
      if (error instanceof HfHubError) {
        throw error;
      }
      if (controller.signal.aborted) {
        throw createAbortError(error);
      }
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        read === 'json'
          ? 'Hugging Face Hub 응답 JSON을 파싱할 수 없습니다.'
          : 'Hugging Face Hub 응답 본문을 읽을 수 없습니다.',
      );
    }
    return { headers: response.headers, body };
  } catch (error: unknown) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onExternalAbort);
  }
}

// ---------------------------------------------------------------------------
// 저장소 파일 목록
// ---------------------------------------------------------------------------

function readOptionalSize(value: unknown, detail: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw malformedResponse(detail);
  }
  return value;
}

// 파일이 아니면 null
function parseTreeEntry(raw: unknown): HfRepoFile | null {
  if (!isRecord(raw)) {
    throw malformedResponse('tree 항목이 객체가 아닙니다.');
  }
  if (typeof raw.type !== 'string') {
    throw malformedResponse('tree 항목에 type이 없습니다.');
  }
  if (raw.type !== 'file') {
    return null;
  }
  if (typeof raw.path !== 'string' || raw.path.length === 0) {
    throw malformedResponse('tree 항목에 path가 없습니다.');
  }

  let sha256: string | null = null;
  let lfsSize: number | undefined;
  if (raw.lfs !== undefined && raw.lfs !== null) {
    if (!isRecord(raw.lfs)) {
      throw malformedResponse('lfs 형식이 올바르지 않습니다.');
    }
    if (raw.lfs.oid !== undefined && raw.lfs.oid !== null) {
      if (typeof raw.lfs.oid !== 'string' || raw.lfs.oid.trim().length === 0) {
        throw malformedResponse('lfs.oid 값이 올바르지 않습니다.');
      }
      sha256 = raw.lfs.oid.trim().toLowerCase();
    }
    lfsSize = readOptionalSize(
      raw.lfs.size,
      'lfs.size 값이 올바르지 않습니다.',
    );
  }

  const entrySize = readOptionalSize(raw.size, 'size 값이 올바르지 않습니다.');
  const sizeBytes = lfsSize ?? entrySize;
  if (sizeBytes === undefined) {
    throw malformedResponse('tree 항목에 파일 크기가 없습니다.');
  }
  return { path: raw.path, sizeBytes, sha256 };
}

function parseTreePage(body: unknown): HfRepoFile[] {
  if (!Array.isArray(body)) {
    throw malformedResponse('tree 응답이 배열이 아닙니다.');
  }
  const files: HfRepoFile[] = [];
  for (const item of body) {
    const file = parseTreeEntry(item);
    if (file !== null) {
      files.push(file);
    }
  }
  return files;
}

type NextLink =
  | { kind: 'none' }
  | { kind: 'follow'; url: string }
  // 다음 쪽이 있다고 하지만 믿고 따라갈 수 없는 주소
  | { kind: 'foreign' };

/**
 * `Link` 헤더에서 `rel="next"` 주소를 찾습니다. 토큰을 실어 보내는 요청이라
 * 기본 주소와 출처가 다른 곳으로는 따라가지 않습니다.
 */
function findNextLink(
  headers: Headers,
  currentUrl: string,
  baseOrigin: string,
): NextLink {
  const raw = headers.get('link');
  if (raw === null) {
    return { kind: 'none' };
  }
  // 한 헤더에 쉼표로 여러 링크가 붙어 올 수 있다.
  for (const match of raw.matchAll(/<([^>]*)>([^<]*)/g)) {
    const [, href, params = ''] = match;
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i.exec(params);
    const relValue = rel?.[1] ?? rel?.[2];
    if (
      href === undefined ||
      relValue === undefined ||
      !relValue.toLowerCase().split(/\s+/).includes('next')
    ) {
      continue;
    }
    if (!URL.canParse(href, currentUrl)) {
      return { kind: 'foreign' };
    }
    const resolved = new URL(href, currentUrl);
    return resolved.origin === baseOrigin
      ? { kind: 'follow', url: resolved.href }
      : { kind: 'foreign' };
  }
  return { kind: 'none' };
}

/**
 * 저장소 `main`의 파일 목록을 읽습니다. `HF_TREE_MAX_PAGES`쪽까지만 따라가고,
 * 더 있으면 `truncated: true`로 알립니다.
 */
export async function listHfRepoFiles(
  repoId: string,
  options?: HfHubAdapterOptions,
): Promise<HfRepoFileList> {
  const validRepoId = validateRepoId(repoId);
  const ctx = createRequestContext(options);

  const files: HfRepoFile[] = [];
  let truncated = false;
  let pageCount = 0;
  let nextUrl: string | null =
    `${ctx.baseUrl}/api/models/${encodeRepoId(validRepoId)}/tree/${HF_TREE_REVISION}` +
    `?recursive=true&limit=${HF_TREE_PAGE_SIZE}`;

  while (nextUrl !== null) {
    if (pageCount >= HF_TREE_MAX_PAGES) {
      truncated = true;
      break;
    }
    const page = await requestJson(ctx, nextUrl, {
      method: 'GET',
      headers: buildHeaders(ctx.token),
    });
    pageCount += 1;
    files.push(...parseTreePage(page.body));

    const next = findNextLink(page.headers, nextUrl, ctx.baseOrigin);
    if (next.kind === 'follow') {
      nextUrl = next.url;
    } else {
      truncated = next.kind === 'foreign';
      nextUrl = null;
    }
  }

  return { files, truncated };
}

// ---------------------------------------------------------------------------
// LFS 객체 확인
// ---------------------------------------------------------------------------

const LFS_HEADERS: Record<string, string> = {
  Accept: 'application/vnd.git-lfs+json',
  'Content-Type': 'application/vnd.git-lfs+json',
};

// LFS batch API(Git LFS 명세)의 객체 오류 410: 소유자가 지운 객체. 지금은 받을 수 없지만
// 이 저장소에 올라온 적이 있다는 뜻이다.
const LFS_OBJECT_GONE = 410;

// 응답에는 서명된 다운로드 주소(href)가 들어 있어서, 어떤 오류 메시지에도 응답 내용을 싣지 않는다.
function parseLfsBatchResult(body: unknown, sha256: string): boolean {
  if (!isRecord(body) || !Array.isArray(body.objects)) {
    throw malformedResponse('LFS batch 응답에 objects가 없습니다.');
  }
  const entry = body.objects.find(
    (item): item is Record<string, unknown> =>
      isRecord(item) && item.oid === sha256,
  );
  if (entry === undefined) {
    throw malformedResponse('LFS batch 응답에 요청한 객체가 없습니다.');
  }
  if (isRecord(entry.actions) && isRecord(entry.actions.download)) {
    return true;
  }
  const code = isRecord(entry.error) ? entry.error.code : undefined;
  if (typeof code !== 'number' || !Number.isInteger(code)) {
    throw malformedResponse('LFS batch 응답의 객체 상태를 알 수 없습니다.');
  }
  if (code === LFS_OBJECT_GONE) {
    return true;
  }
  // 404(없음)·409(해시 알고리즘 불일치)·422(잘못된 객체) 같은 4xx는 다시 물어도 같으므로
  // 오류가 아니라 확인하지 못한 것으로 본다. 5xx만 일시적일 수 있어 다시 시도하게 한다.
  if (code >= 400 && code < 500) {
    return false;
  }
  if (code >= 500 && code < 600) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      `Hugging Face Hub가 LFS 객체를 확인하지 못했습니다 (객체 오류 ${code}).`,
    );
  }
  throw malformedResponse('LFS batch 응답의 객체 상태를 알 수 없습니다.');
}

/**
 * 이 sha256 파일이 한 번이라도 이 저장소에 올라온 적이 있는지 LFS batch로 확인합니다.
 * 지금 목록에서 사라진 옛 버전, 소유자가 지운 객체(410)도 true입니다. 같은 파일 이름이
 * 다른 저장소에 있는 것은 해당하지 않습니다. 없거나(404) 그 밖의 4xx 객체 오류로 확인하지
 * 못하면 false입니다.
 */
export async function hasHfLfsObject(
  repoId: string,
  sha256: string,
  sizeBytes: number,
  options?: HfHubAdapterOptions,
): Promise<boolean> {
  const validRepoId = validateRepoId(repoId);
  const oid = validateSha256(sha256);
  validateSizeBytes(sizeBytes);
  const ctx = createRequestContext(options);

  const { body } = await requestJson(
    ctx,
    `${ctx.baseUrl}/${encodeRepoId(validRepoId)}.git/info/lfs/objects/batch`,
    {
      method: 'POST',
      headers: buildHeaders(ctx.token, LFS_HEADERS),
      body: JSON.stringify({
        operation: 'download',
        transfers: ['basic'],
        objects: [{ oid, size: sizeBytes }],
      }),
    },
  );
  return parseLfsBatchResult(body, oid);
}

// ---------------------------------------------------------------------------
// 새 버전 확인
// ---------------------------------------------------------------------------

function isSourceMissingStatus(statusCode: number | undefined): boolean {
  // 없는 저장소와 비공개 저장소는 Hub가 구분해 주지 않고(401), 접근 제한(403)도 같게 다룬다.
  return statusCode === 401 || statusCode === 403 || statusCode === 404;
}

/**
 * 로컬 GGUF의 내용 해시를 Hugging Face 저장소와 맞춰 새 버전이 있는지 확인합니다.
 *
 * 해시가 저장소 파일 중 하나와 같으면 최신입니다. 아니면 같은 이름(또는 같은 양자화)의
 * 파일을 후계로 보되, 로컬 파일이 이 저장소에서 온 것임이 LFS 이력으로 확인될 때만
 * 새 버전으로 판정합니다. 증명하지 못하면 오류가 아니라 `undeterminedReason`을 돌려줍니다.
 */
export async function checkHfFileUpdate(
  input: HfFileUpdateInput,
  options?: HfHubAdapterOptions,
): Promise<UpdateCheckResponse> {
  const repoId = validateRepoId(input.repoId);
  const sha256 = validateSha256(input.sha256);
  validateSizeBytes(input.sizeBytes);
  const quantization = normalizeOptionalNonEmpty(input.quantization);
  const installedRevision = sha256.slice(0, REVISION_PREFIX_LENGTH);

  const undetermined = (
    reason: UpdateUndeterminedReason,
  ): UpdateCheckResponse => ({
    installedRevision,
    latestRevision: null,
    hasUpdate: false,
    changedFiles: [],
    downloadSizeBytes: 0,
    undeterminedReason: reason,
  });

  try {
    const { files, truncated } = await listHfRepoFiles(repoId, options);

    // 내용이 같은 파일을 찾았다면 목록을 다 못 봤어도 최신이라는 증거다.
    if (files.some((file) => file.sha256 === sha256)) {
      return {
        installedRevision,
        latestRevision: installedRevision,
        hasUpdate: false,
        changedFiles: [],
        downloadSizeBytes: 0,
        undeterminedReason: null,
      };
    }

    // 못 본 쪽에 후계 파일이 있을 수 있어 목록이 잘리면 판정하지 않는다.
    if (truncated) {
      return undetermined('file_not_matched');
    }

    const successor = selectSuccessorFile(files, input.fileName, quantization);
    if (successor === null || successor.sha256 === null) {
      return undetermined('file_not_matched');
    }

    // 이름이 같다는 것만으로는 로컬 파일이 이 저장소 출신이라는 증거가 못 된다.
    const cameFromRepo = await hasHfLfsObject(
      repoId,
      sha256,
      input.sizeBytes,
      options,
    );
    if (!cameFromRepo) {
      return undetermined('file_not_matched');
    }

    // 판정은 등록한 조각으로 하고, 받을 파일은 분할 GGUF면 조각 전체다(명세 F4-3).
    const changedFiles: UpdateChangedFile[] = collectSuccessorFiles(
      files,
      successor,
    ).map((file) => ({ fileName: file.path, sizeBytes: file.sizeBytes }));
    return {
      installedRevision,
      latestRevision: successor.sha256.slice(0, REVISION_PREFIX_LENGTH),
      hasUpdate: true,
      changedFiles,
      downloadSizeBytes: changedFiles.reduce(
        (total, file) => total + file.sizeBytes,
        0,
      ),
      undeterminedReason: null,
    };
  } catch (error: unknown) {
    if (
      error instanceof HfHubError &&
      isSourceMissingStatus(error.statusCode)
    ) {
      return undetermined('source_not_found');
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// 모델 카드 (F1-11)
// ---------------------------------------------------------------------------

/** 모델 카드에 쓰는 Hub 모델 정보. 저장소가 없거나 볼 수 없으면 모두 null입니다. */
export interface HfModelCardInfo {
  /** `config.architectures[0]`, 없으면 `config.model_type` */
  architecture: string | null;
  /** README.md 원문 그대로. 길이 제한은 호출자가 둡니다. */
  readme: string | null;
}

function readArchitecture(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.config)) {
    return null;
  }
  const { architectures, model_type: modelType } = body.config;
  if (Array.isArray(architectures)) {
    const first: unknown = architectures[0];
    const name = typeof first === 'string' ? first.trim() : '';
    if (name.length > 0) {
      return name;
    }
  }
  return typeof modelType === 'string'
    ? normalizeOptionalNonEmpty(modelType)
    : null;
}

// 저장소가 없거나 접근 제한이면 카드에서 그 부분만 비운다. 연결 실패·한도 초과는 던진다.
async function nullIfSourceMissing<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (error: unknown) {
    if (
      error instanceof HfHubError &&
      isSourceMissingStatus(error.statusCode)
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * 모델 카드용 정보(`/api/models/{repo}`의 구조)와 README 원문을 함께 받습니다.
 * 둘 중 하나라도 연결 실패·한도 초과면 `HfHubError`를 던집니다.
 */
export async function fetchHfModelCardInfo(
  repoId: string,
  options?: HfHubAdapterOptions,
): Promise<HfModelCardInfo> {
  const validRepoId = validateRepoId(repoId);
  const ctx = createRequestContext(options);
  const encoded = encodeRepoId(validRepoId);

  const [info, readme] = await Promise.all([
    nullIfSourceMissing(
      requestJson(ctx, `${ctx.baseUrl}/api/models/${encoded}`, {
        method: 'GET',
        headers: buildHeaders(ctx.token),
      }),
    ),
    nullIfSourceMissing(
      requestText(ctx, `${ctx.baseUrl}/${encoded}/raw/main/README.md`, {
        method: 'GET',
        headers: buildHeaders(ctx.token, { Accept: 'text/plain' }),
      }),
    ),
  ]);
  return {
    architecture: info === null ? null : readArchitecture(info.body),
    readme,
  };
}
