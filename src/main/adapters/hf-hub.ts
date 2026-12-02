/** Hugging Face Hub 기본 엔드포인트 주소 */
export const HF_HUB_BASE_URL = 'https://huggingface.co';

/** Hugging Face Hub API 요청 기본 타임아웃(밀리초) */
export const HF_HUB_TIMEOUT_MS = 30_000;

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

/** 업데이트로 인해 다운로드가 필요한 파일 정보 */
export interface ChangedFileInfo {
  fileName: string;
  sizeBytes: number;
}

/** 모델 새 버전 확인 결과 (`installed:checkUpdate` 응답 형식) */
export interface UpdateCheckResponse {
  installedRevision: string | null;
  latestRevision: string | null;
  hasUpdate: boolean;
  changedFiles: ChangedFileInfo[];
  downloadSizeBytes: number;
}

/** Hugging Face Hub 모델 업데이트 확인 입력 */
export interface HfUpdateCheckInput {
  repoId: string;
  installedRevision: string | null;
  filePath?: string | null;
  quantization?: string | null;
}

/** 테스트·주입을 위한 HTTP `fetch` 함수 시그니처 */
export type HfFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Hugging Face Hub 어댑터 옵션 */
export interface HfHubAdapterOptions {
  fetchFn?: HfFetchFn;
  token?: string;
  baseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface HfHubFileEntry {
  path: string;
  oid: string;
  sizeBytes: number;
}

const VALID_REPO_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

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

function validateRepoId(repoId: string): string {
  if (
    repoId.length === 0 ||
    repoId !== repoId.trim() ||
    /\s/.test(repoId) ||
    repoId.includes('..')
  ) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      '유효하지 않은 Hugging Face 저장소 ID(repoId) 형식입니다.',
    );
  }

  const segments = repoId.split('/');
  if (segments.length !== 2) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      '저장소 ID(repoId)는 owner/repo 형식이어야 합니다.',
    );
  }

  const [owner, repo] = segments;
  if (
    !owner ||
    !repo ||
    owner === '.' ||
    repo === '.' ||
    !VALID_REPO_SEGMENT_REGEX.test(owner) ||
    !VALID_REPO_SEGMENT_REGEX.test(repo)
  ) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      '유효하지 않은 Hugging Face 저장소 ID(repoId) 형식입니다.',
    );
  }

  return repoId;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isValidRevision(revision: string): boolean {
  if (
    revision.length === 0 ||
    revision === '.' ||
    revision.includes('..') ||
    revision.includes('/') ||
    revision.includes('\\') ||
    /\s/.test(revision) ||
    hasControlChar(revision)
  ) {
    return false;
  }
  return true;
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
  return trimmed.replace(/\/+$/, '');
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
  includeJsonContentType: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const normalizedToken = normalizeOptionalNonEmpty(token);
  if (normalizedToken !== null) {
    headers.Authorization = `Bearer ${normalizedToken}`;
  }
  return headers;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createQuantizationMatcher(quantization: string): RegExp {
  // 앞쪽은 영숫자 경계, 뒤쪽은 영숫자와 `_[A-Za-z]`를 배제해 분할 숫자 접미사는 허용하고 `_XL`·`M2` 오매칭은 막는다.
  const escaped = escapeRegExp(quantization);
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9]|_[A-Za-z])`, 'i');
}

function isMatchingQuantizedGguf(filePath: string, matcher: RegExp): boolean {
  if (!filePath.toLowerCase().endsWith('.gguf')) {
    return false;
  }
  return matcher.test(filePath);
}

function parseHfFileEntry(
  raw: unknown,
  fallbackPath?: string,
): HfHubFileEntry | null {
  if (!isRecord(raw)) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub 응답 항목 형식이 올바르지 않습니다.',
    );
  }

  if (typeof raw.type === 'string' && raw.type !== 'file') {
    return null;
  }

  const entryPath = typeof raw.path === 'string' ? raw.path : fallbackPath;
  if (typeof entryPath !== 'string' || entryPath.length === 0) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub 응답에 파일 경로가 없습니다.',
    );
  }

  let lfsOid: string | undefined;
  let lfsSize: number | undefined;
  if (raw.lfs !== undefined && raw.lfs !== null) {
    if (!isRecord(raw.lfs)) {
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub 응답의 lfs 형식이 올바르지 않습니다.',
      );
    }
    if (raw.lfs.oid !== undefined && raw.lfs.oid !== null) {
      if (typeof raw.lfs.oid !== 'string' || raw.lfs.oid.trim().length === 0) {
        throw new HfHubError(
          'NETWORK_UNAVAILABLE',
          'Hugging Face Hub 응답의 lfs.oid 값이 올바르지 않습니다.',
        );
      }
      lfsOid = raw.lfs.oid.trim();
    }
    if (raw.lfs.size !== undefined && raw.lfs.size !== null) {
      if (
        typeof raw.lfs.size !== 'number' ||
        !Number.isSafeInteger(raw.lfs.size) ||
        raw.lfs.size < 0
      ) {
        throw new HfHubError(
          'NETWORK_UNAVAILABLE',
          'Hugging Face Hub 응답의 lfs.size 값이 올바르지 않습니다.',
        );
      }
      lfsSize = raw.lfs.size;
    }
  }

  let rawOid: string | undefined;
  if (raw.oid !== undefined && raw.oid !== null) {
    if (typeof raw.oid === 'string') {
      const trimmedOid = raw.oid.trim();
      if (trimmedOid.length > 0) {
        rawOid = trimmedOid;
      }
    }
  }
  // 대용량 GGUF 파일은 git 포인터 oid 대신 실제 콘텐츠 해시인 lfs.oid로 변경 여부를 판정한다.
  const oid = lfsOid ?? rawOid;
  if (oid === undefined) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub 응답에 파일 oid가 없습니다.',
    );
  }

  let entrySize: number | undefined;
  if (raw.size !== undefined && raw.size !== null) {
    if (
      typeof raw.size !== 'number' ||
      !Number.isSafeInteger(raw.size) ||
      raw.size < 0
    ) {
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub 응답의 size 값이 올바르지 않습니다.',
      );
    }
    entrySize = raw.size;
  }

  const sizeBytes = lfsSize ?? entrySize;
  if (sizeBytes === undefined) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub 응답에 파일 크기가 없습니다.',
    );
  }

  return {
    path: entryPath,
    oid,
    sizeBytes,
  };
}

function sumChangedFileSizes(changedFiles: ChangedFileInfo[]): number {
  let totalBytes = 0n;
  for (const file of changedFiles) {
    totalBytes += BigInt(file.sizeBytes);
  }
  if (totalBytes > MAX_SAFE_INTEGER_BIGINT) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      '다운로드 크기 합계가 안전 정수 범위를 초과했습니다.',
    );
  }
  return Number(totalBytes);
}

interface RequestContext {
  fetchFn: HfFetchFn;
  signal: AbortSignal;
  isTimedOut: () => boolean;
}

function createSignalAbortError(
  ctx: RequestContext,
  cause?: unknown,
): HfHubError {
  return new HfHubError(
    'NETWORK_UNAVAILABLE',
    ctx.isTimedOut()
      ? 'Hugging Face Hub 요청 시간이 초과되었습니다.'
      : 'Hugging Face Hub 요청이 중단되었습니다.',
    cause !== undefined ? { cause } : undefined,
  );
}

async function fetchJsonWithGuard(
  ctx: RequestContext,
  url: string,
  init: RequestInit,
): Promise<unknown> {
  if (ctx.signal.aborted) {
    throw createSignalAbortError(ctx);
  }

  let removeAbortListener: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    const onAbort = (): void => {
      reject(createSignalAbortError(ctx));
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    removeAbortListener = () => {
      ctx.signal.removeEventListener('abort', onAbort);
    };
  });

  // 헤더 수신 이후 본문 읽기(response.json)가 지연·중단될 때도 동일 타임아웃과 취소를 적용한다.
  try {
    let response: Response;
    try {
      response = await Promise.race([ctx.fetchFn(url, init), abortPromise]);
    } catch (error: unknown) {
      if (error instanceof HfHubError) {
        throw error;
      }
      if (ctx.isTimedOut() || ctx.signal.aborted) {
        throw createSignalAbortError(ctx, error);
      }
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub에 연결할 수 없습니다.',
        { cause: error },
      );
    }

    if (response.status === 429) {
      const retryAfterSec = parseRetryAfterSec(response.headers);
      throw new HfHubError(
        'UPSTREAM_RATE_LIMITED',
        'Hugging Face Hub 요청 한도를 초과했습니다.',
        {
          statusCode: 429,
          retryAfterSec,
        },
      );
    }

    if (!response.ok) {
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        `Hugging Face Hub 요청이 실패했습니다 (HTTP ${response.status}).`,
        {
          statusCode: response.status,
        },
      );
    }

    if (ctx.signal.aborted) {
      throw createSignalAbortError(ctx);
    }

    try {
      const parsed: unknown = await Promise.race<unknown>([
        response.json(),
        abortPromise,
      ]);
      return parsed;
    } catch (error: unknown) {
      if (error instanceof HfHubError) {
        throw error;
      }
      if (ctx.isTimedOut() || ctx.signal.aborted) {
        throw createSignalAbortError(ctx, error);
      }
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub 응답 JSON을 파싱할 수 없습니다.',
        { cause: error },
      );
    }
  } finally {
    removeAbortListener?.();
  }
}

async function fetchLatestModelSha(
  ctx: RequestContext,
  baseUrl: string,
  encodedRepoId: string,
  token: string | undefined,
): Promise<string> {
  const url = `${baseUrl}/api/models/${encodedRepoId}`;
  const data = await fetchJsonWithGuard(ctx, url, {
    method: 'GET',
    headers: buildHeaders(token, false),
    signal: ctx.signal,
  });

  if (!isRecord(data) || typeof data.sha !== 'string') {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub 모델 정보에 sha 필드가 없습니다.',
    );
  }
  if (!isValidRevision(data.sha)) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub 모델 정보의 sha 값이 유효하지 않습니다.',
    );
  }
  return data.sha;
}

async function fetchPathInfoForRevision(
  ctx: RequestContext,
  baseUrl: string,
  encodedRepoId: string,
  revision: string,
  filePath: string,
  token: string | undefined,
): Promise<HfHubFileEntry | null> {
  const url = `${baseUrl}/api/models/${encodedRepoId}/paths-info/${encodeURIComponent(revision)}`;
  const data = await fetchJsonWithGuard(ctx, url, {
    method: 'POST',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ paths: [filePath] }),
    signal: ctx.signal,
  });

  if (!Array.isArray(data)) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub paths-info 응답이 배열 형식이 아닙니다.',
    );
  }

  for (const item of data) {
    if (!isRecord(item)) {
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub paths-info 항목 형식이 올바르지 않습니다.',
      );
    }
    const matchesTarget =
      typeof item.path === 'string'
        ? item.path === filePath
        : data.length === 1;
    if (matchesTarget) {
      return parseHfFileEntry(item, filePath);
    }
  }

  return null;
}

async function fetchMatchingQuantFilesForRevision(
  ctx: RequestContext,
  baseUrl: string,
  encodedRepoId: string,
  revision: string,
  matcher: RegExp,
  token: string | undefined,
): Promise<HfHubFileEntry[]> {
  const url = `${baseUrl}/api/models/${encodedRepoId}/tree/${encodeURIComponent(revision)}?recursive=true`;
  const data = await fetchJsonWithGuard(ctx, url, {
    method: 'GET',
    headers: buildHeaders(token, false),
    signal: ctx.signal,
  });

  if (!Array.isArray(data)) {
    throw new HfHubError(
      'NETWORK_UNAVAILABLE',
      'Hugging Face Hub tree 응답이 배열 형식이 아닙니다.',
    );
  }

  const matched: HfHubFileEntry[] = [];
  for (const item of data) {
    if (!isRecord(item)) {
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub tree 항목 형식이 올바르지 않습니다.',
      );
    }
    if (typeof item.type === 'string' && item.type !== 'file') {
      continue;
    }
    if (typeof item.path !== 'string' || item.path.length === 0) {
      throw new HfHubError(
        'NETWORK_UNAVAILABLE',
        'Hugging Face Hub tree 항목에 path가 없습니다.',
      );
    }
    if (!isMatchingQuantizedGguf(item.path, matcher)) {
      continue;
    }
    const parsed = parseHfFileEntry(item);
    if (parsed !== null) {
      matched.push(parsed);
    }
  }

  return matched;
}

/**
 * Hugging Face Hub API를 조회해 설치된 모델의 새 버전 존재 여부와 변경 파일 목록을 확인합니다.
 */
export async function checkHfModelUpdate(
  input: HfUpdateCheckInput,
  options?: HfHubAdapterOptions,
): Promise<UpdateCheckResponse> {
  const repoId = validateRepoId(input.repoId);

  if (input.installedRevision === null) {
    // 설치 시점 리비전이 기록되지 않은 수동 등록 모델은 외부 조회 없이 즉시 비교 불가로 반환한다.
    return {
      installedRevision: null,
      latestRevision: null,
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
    };
  }

  if (!isValidRevision(input.installedRevision)) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'installedRevision 형식이 유효하지 않습니다.',
    );
  }
  const installedRevision = input.installedRevision;

  const normalizedFilePath = normalizeOptionalNonEmpty(input.filePath);
  const normalizedQuantization = normalizeOptionalNonEmpty(input.quantization);
  if (normalizedFilePath === null && normalizedQuantization === null) {
    throw new HfHubError(
      'VALIDATION_ERROR',
      'filePath 또는 quantization 중 하나 이상이 필요합니다.',
    );
  }

  const baseUrl = normalizeBaseUrl(options?.baseUrl);
  const timeoutMs = resolveTimeoutMs(options?.timeoutMs);
  const fetchFn = options?.fetchFn ?? defaultFetch;
  const externalSignal = options?.signal;
  const encodedRepoId = encodeRepoId(repoId);

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Request timed out'));
  }, timeoutMs);

  const ctx: RequestContext = {
    fetchFn,
    signal: controller.signal,
    isTimedOut: () => timedOut,
  };

  try {
    const latestRevision = await fetchLatestModelSha(
      ctx,
      baseUrl,
      encodedRepoId,
      options?.token,
    );

    if (latestRevision === installedRevision) {
      return {
        installedRevision,
        latestRevision,
        hasUpdate: false,
        changedFiles: [],
        downloadSizeBytes: 0,
      };
    }

    if (normalizedFilePath !== null) {
      const [installedEntry, latestEntry] = await Promise.all([
        fetchPathInfoForRevision(
          ctx,
          baseUrl,
          encodedRepoId,
          installedRevision,
          normalizedFilePath,
          options?.token,
        ),
        fetchPathInfoForRevision(
          ctx,
          baseUrl,
          encodedRepoId,
          latestRevision,
          normalizedFilePath,
          options?.token,
        ),
      ]);

      if (
        latestEntry === null ||
        (installedEntry !== null && installedEntry.oid === latestEntry.oid)
      ) {
        return {
          installedRevision,
          latestRevision,
          hasUpdate: false,
          changedFiles: [],
          downloadSizeBytes: 0,
        };
      }

      const changedFiles: ChangedFileInfo[] = [
        {
          fileName: latestEntry.path,
          sizeBytes: latestEntry.sizeBytes,
        },
      ];
      return {
        installedRevision,
        latestRevision,
        hasUpdate: true,
        changedFiles,
        downloadSizeBytes: sumChangedFileSizes(changedFiles),
      };
    }

    // normalizedFilePath === null이면 앞단 검증으로 normalizedQuantization은 항상 존재한다.
    const quantMatcher = createQuantizationMatcher(
      normalizedQuantization ?? '',
    );
    const [installedFiles, latestFiles] = await Promise.all([
      fetchMatchingQuantFilesForRevision(
        ctx,
        baseUrl,
        encodedRepoId,
        installedRevision,
        quantMatcher,
        options?.token,
      ),
      fetchMatchingQuantFilesForRevision(
        ctx,
        baseUrl,
        encodedRepoId,
        latestRevision,
        quantMatcher,
        options?.token,
      ),
    ]);

    const installedOidByPath = new Map<string, string>();
    for (const file of installedFiles) {
      installedOidByPath.set(file.path, file.oid);
    }

    const changedFiles: ChangedFileInfo[] = [];
    for (const latestFile of latestFiles) {
      const prevOid = installedOidByPath.get(latestFile.path);
      if (prevOid === undefined || prevOid !== latestFile.oid) {
        changedFiles.push({
          fileName: latestFile.path,
          sizeBytes: latestFile.sizeBytes,
        });
      }
    }

    if (changedFiles.length === 0) {
      return {
        installedRevision,
        latestRevision,
        hasUpdate: false,
        changedFiles: [],
        downloadSizeBytes: 0,
      };
    }

    return {
      installedRevision,
      latestRevision,
      hasUpdate: true,
      changedFiles,
      downloadSizeBytes: sumChangedFileSizes(changedFiles),
    };
  } catch (error: unknown) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
