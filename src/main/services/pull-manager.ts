import { randomUUID } from 'node:crypto';
import { OllamaError } from '../adapters/ollama';
import { normalizeOllamaTag } from './installed-sync';

/** Ollama pull 스트림 청크 간 기본 유휴 타임아웃(밀리초). */
export const DEFAULT_PULL_IDLE_TIMEOUT_MS = 60_000;

/**
 * 해시 검증 단계의 유휴 상한 최소값(밀리초).
 * Ollama는 다운로드가 끝나면 `verifying sha256 digest` 줄을 보내고, 검증이 끝날
 * 때까지(모델 크기에 비례) 아무것도 보내지 않아 기본 상한으로는 끊기기 때문이다.
 */
export const VERIFY_IDLE_TIMEOUT_MIN_MS = 5 * 60_000;

/**
 * 해시 검증 속도 하한 가정(바이트/초). SSD는 약 1.1GB/s, HDD는 약 150MB/s이므로
 * 느린 디스크에도 여유가 있는 값이다. 검증 단계 상한은 총 크기를 이 값으로 나눠 구한다.
 */
export const VERIFY_MIN_THROUGHPUT_BYTES_PER_SEC = 50_000_000;

const VERIFYING_STATUS = 'verifying sha256 digest';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const FALLBACK_LAYER_KEY = '__default__';

/** `PullManager` 및 스트림 파서에서 사용하는 오류 코드. */
export type PullErrorCode =
  | 'OLLAMA_UNAVAILABLE'
  | 'OLLAMA_TIMEOUT'
  | 'NETWORK_UNAVAILABLE'
  | 'VALIDATION_ERROR'
  | 'INTERNAL_ERROR';

// Go net/http·net 패키지의 오류 문자열 기준이다. Ollama는 레지스트리 접속 실패를
// 이 문자열 그대로 스트림 error 줄에 싣는다. `timeout`, `connection`처럼 넓은 단어는
// 네트워크가 아닌 오류와 섞이므로 쓰지 않는다.
const NETWORK_ERROR_PATTERNS: readonly string[] = [
  'dial tcp',
  'no such host',
  'server misbehaving',
  'temporary failure in name resolution',
  'connection refused',
  'connection reset',
  'connection timed out',
  'network is unreachable',
  'no route to host',
  'i/o timeout',
  'tls handshake timeout',
  'context deadline exceeded',
  'client.timeout exceeded',
  'broken pipe',
];

/**
 * Ollama 스트림 `error` 줄이 레지스트리 접속 실패(네트워크 문제)인지 판정한다.
 * 없는 태그(`file does not exist`)처럼 네트워크와 무관한 오류는 `false`이다.
 */
export function isNetworkErrorMessage(message: string): boolean {
  const lowered = message.toLowerCase();
  return NETWORK_ERROR_PATTERNS.some((pattern) => lowered.includes(pattern));
}

/**
 * 오류 문구에서 URL의 쿼리 문자열을 잘라낸다. Ollama의 다운로드 실패 문구에는
 * 서명된 저장소 URL(`X-Amz-*` 쿼리)이 들어 있어 화면·로그로 보내면 안 된다.
 */
export function stripUrlQueries(message: string): string {
  return message.replace(/(https?:\/\/[^\s"'?]+)\?[^\s"']*/g, '$1');
}

/** 기능명세서 9장의 에러 코드를 보관하는 pull 전용 오류 클래스. */
export class PullError extends Error {
  readonly code: PullErrorCode;

  constructor(code: PullErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PullError';
    this.code = code;
  }
}

/** Ollama `/api/pull` NDJSON 스트림의 단일 청크 구조. */
export interface PullNdjsonChunk {
  status?: string;
  digest?: string;
  total?: number;
  completed?: number;
  error?: string;
}

/** 렌더러로 전달되는 모델 설치 진행률 이벤트. */
export interface PullProgressEvent {
  jobId: string;
  ollamaTag: string;
  completedBytes?: number;
  totalBytes?: number;
  /**
   * Ollama가 보낸 값 외에 끝 상태를 이 매니저가 한 번 더 보낸다(명세 10장 "받기 진행 이벤트").
   * 성공은 Ollama 마지막 줄 `success`, 취소는 `cancelled`, 실패는 `failed`(+`code`).
   */
  status: string;
  /** `status`가 `failed`일 때만 있다. */
  code?: PullErrorCode;
}

/** Ollama pull 스트림을 생성하는 어댑터 팩토리 함수 타입. */
export type PullStreamFactory = (
  ollamaTag: string,
  signal: AbortSignal,
) => Promise<AsyncIterable<Uint8Array | string>>;

/** pull 작업의 최종 완료 결과. */
export interface PullJobOutcome {
  status: 'completed' | 'cancelled';
  jobId: string;
  ollamaTag: string;
}

/** 시작된 pull 작업의 식별자와 완료 Promise 핸들. */
export interface PullJobHandle {
  jobId: string;
  ollamaTag: string;
  completion: Promise<PullJobOutcome>;
}

/** 받기가 끝난 뒤(성공) 매니저가 기다렸다 부르는 후처리. 실패해도 받기 결과는 바뀌지 않는다. */
export type PullCompletedHook = (info: {
  ollamaTag: string;
  sessionId?: number;
}) => Promise<void>;

/** 작업 하나가 끝난 결과. 창이 없을 때 받기 결과를 OS 알림으로 알리는 데 쓴다(명세 F4-4). */
export interface PullSettledInfo {
  jobId: string;
  ollamaTag: string;
  status: 'completed' | 'failed' | 'cancelled';
  /** `status`가 `failed`일 때만 있다. */
  code?: PullErrorCode;
}

/** 작업이 끝날 때마다(성공은 후처리 뒤) 부른다. 오류를 던져도 받기 결과는 바뀌지 않는다. */
export type PullSettledListener = (info: PullSettledInfo) => void;

/** `startPull` 옵션. */
export interface StartPullOptions {
  /** 비교 세션에서 받는 경우. 후처리가 받은 모델에 세션 표시를 남긴다. */
  sessionId?: number;
}

/** `PullManager` 생성 옵션. */
export interface PullManagerOptions {
  streamFactory: PullStreamFactory;
  idleTimeoutMs?: number;
  /** 해시 검증 단계의 유휴 상한 최소값. 기본 `VERIFY_IDLE_TIMEOUT_MIN_MS`. */
  verifyIdleTimeoutMinMs?: number;
  /** 상한을 구할 때 가정하는 검증 속도. 기본 `VERIFY_MIN_THROUGHPUT_BYTES_PER_SEC`. */
  verifyMinThroughputBytesPerSec?: number;
  generateJobId?: () => string;
}

interface LayerProgress {
  completed: bigint;
  total: bigint;
}

interface ActivePullJob {
  controller: AbortController;
  abortReason: 'cancelled' | 'timeout' | null;
  // 줄을 서 있는 동안 취소되면 바로 깨워 순서를 기다리지 않고 끝낸다.
  wakeOnCancel: () => void;
  cancelWake: Promise<void>;
}

function noop(): void {}

// 비교 키. 형식이 이상해 정규화에 실패하면 소문자 원문으로 비교한다.
function tagKey(ollamaTag: string): string {
  try {
    return normalizeOllamaTag(ollamaTag);
  } catch {
    return ollamaTag.trim().toLowerCase();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 어댑터·스트림이 던진 값을 `PullError`로 바꾼다. 어댑터가 구분해 준
 * `OLLAMA_TIMEOUT`은 살리고, 그 외는 `OLLAMA_UNAVAILABLE`로 본다.
 */
function toPullError(error: unknown, unavailableMessage: string): PullError {
  if (error instanceof PullError) {
    return error;
  }
  if (error instanceof OllamaError && error.code === 'OLLAMA_TIMEOUT') {
    return new PullError(
      'OLLAMA_TIMEOUT',
      'Ollama 서버가 모델 설치 요청에 응답하지 않습니다.',
      { cause: error },
    );
  }
  return new PullError('OLLAMA_UNAVAILABLE', unavailableMessage, {
    cause: error,
  });
}

function requirePositiveFinite(value: number, message: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new PullError('VALIDATION_ERROR', message);
  }
  return value;
}

function toPullNdjsonChunk(raw: unknown): PullNdjsonChunk {
  if (!isRecord(raw)) {
    throw new PullError(
      'INTERNAL_ERROR',
      'Ollama 스트림 청크가 유효한 JSON 객체가 아닙니다.',
    );
  }

  const chunk: PullNdjsonChunk = {};

  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string') {
      throw new PullError(
        'INTERNAL_ERROR',
        'Ollama 스트림 청크의 status 필드가 문자열이 아닙니다.',
      );
    }
    chunk.status = raw.status;
  }

  if (raw.digest !== undefined) {
    if (typeof raw.digest !== 'string') {
      throw new PullError(
        'INTERNAL_ERROR',
        'Ollama 스트림 청크의 digest 필드가 문자열이 아닙니다.',
      );
    }
    chunk.digest = raw.digest;
  }

  if (raw.total !== undefined) {
    if (typeof raw.total !== 'number' || !Number.isFinite(raw.total)) {
      throw new PullError(
        'INTERNAL_ERROR',
        'Ollama 스트림 청크의 total 필드가 유효한 숫자가 아닙니다.',
      );
    }
    chunk.total = raw.total;
  }

  if (raw.completed !== undefined) {
    if (typeof raw.completed !== 'number' || !Number.isFinite(raw.completed)) {
      throw new PullError(
        'INTERNAL_ERROR',
        'Ollama 스트림 청크의 completed 필드가 유효한 숫자가 아닙니다.',
      );
    }
    chunk.completed = raw.completed;
  }

  if (raw.error !== undefined) {
    if (typeof raw.error !== 'string') {
      throw new PullError(
        'INTERNAL_ERROR',
        'Ollama 스트림 청크의 error 필드가 문자열이 아닙니다.',
      );
    }
    chunk.error = raw.error;
  }

  return chunk;
}

function parseNdjsonLine(line: string): PullNdjsonChunk {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    throw new PullError(
      'INTERNAL_ERROR',
      'Ollama 스트림 청크 JSON 파싱에 실패했습니다.',
      { cause: error },
    );
  }

  return toPullNdjsonChunk(parsed);
}

/**
 * 바이트/문자열 스트림을 UTF-8 안전하게 디코딩하고 개행 단위로 분할해
 * `PullNdjsonChunk`를 순차 생성한다.
 */
export async function* parseNdjsonStream(
  source: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<PullNdjsonChunk> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  for await (const rawChunk of source) {
    // 문자열 청크 이전에 미완성 UTF-8 바이트가 남아있을 경우 먼저 flush한다.
    const textChunk =
      typeof rawChunk === 'string'
        ? decoder.decode() + rawChunk
        : decoder.decode(rawChunk, { stream: true });

    buffer += textChunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      yield parseNdjsonLine(trimmed);
    }
  }

  buffer += decoder.decode();
  const remaining = buffer.trim();
  if (remaining.length > 0) {
    yield parseNdjsonLine(remaining);
  }
}

async function ignoreRejection(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch {
    // Promise.race에서 탈락한 비동기 작업의 지연 거부로 프로세스가 종료되지 않게 막는다.
  }
}

async function* observeStreamActivity(
  source: AsyncIterable<Uint8Array | string>,
  signal: AbortSignal,
  onActivity: () => void,
  abortPromise: Promise<never>,
  abortOnEarlyExit: () => void,
): AsyncGenerator<Uint8Array | string> {
  const iterator = source[Symbol.asyncIterator]();
  let streamEndedNormally = false;

  try {
    while (true) {
      if (signal.aborted) {
        throw new Error('Pull stream aborted');
      }

      const nextPromise = iterator.next();
      void ignoreRejection(nextPromise);
      const result = await Promise.race([nextPromise, abortPromise]);

      if (result.done) {
        streamEndedNormally = true;
        break;
      }

      onActivity();
      yield result.value;
    }
  } finally {
    // 소비자 측 파싱/콜백 오류로 조기 이탈할 때도 abortReason을 덮지 않고 하위 스트림을 중단한다.
    if (!streamEndedNormally && !signal.aborted) {
      abortOnEarlyExit();
    }

    if (typeof iterator.return === 'function') {
      try {
        const returnPromise = iterator.return();
        void ignoreRejection(returnPromise);
        if (!signal.aborted) {
          await returnPromise;
        }
      } catch {
        // 스트림 종료 정리 오류가 원래 취소/타임아웃 원인을 덮지 않도록 무시한다.
      }
    }
  }
}

function toNonNegativeSafeBigInt(value: number, fieldName: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PullError(
      'INTERNAL_ERROR',
      `Ollama 스트림 청크의 ${fieldName} 값이 유효한 정수가 아닙니다.`,
    );
  }
  return BigInt(value);
}

/**
 * Ollama `POST /api/pull` 작업의 실행, 다중 레이어 진행률 집계,
 * 유휴 타임아웃 및 `AbortController` 기반 취소를 관리한다.
 */
export class PullManager {
  private readonly streamFactory: PullStreamFactory;
  private readonly idleTimeoutMs: number;
  private readonly verifyIdleTimeoutMinMs: number;
  private readonly verifyMinThroughputBytesPerSec: number;
  private readonly generateJobId: () => string;
  private readonly activeJobs = new Map<string, ActivePullJob>();
  // 줄 서 있거나 받는 중인 작업. 같은 태그를 다시 요청하면 이 핸들을 돌려준다.
  private readonly handlesByTag = new Map<string, PullJobHandle>();
  // 앞선 작업이 모두 끝나야 resolve된다. 받기는 한 번에 하나씩 한다(명세 F4-4, 12장).
  private queueTail: Promise<void> = Promise.resolve();
  // 줄 서 있거나 받는 중이거나 후처리 중인 작업 수. 0이면 새 작업은 기다리지 않고 바로 시작한다.
  private pendingJobs = 0;
  private completedHook: PullCompletedHook | null = null;
  private settledListener: PullSettledListener | null = null;
  // whenIdle()을 기다리는 쪽. 활성 작업이 0이 되는 순간 모두 깨운다.
  private idleWaiters: (() => void)[] = [];

  constructor(options: PullManagerOptions) {
    this.idleTimeoutMs = requirePositiveFinite(
      options.idleTimeoutMs ?? DEFAULT_PULL_IDLE_TIMEOUT_MS,
      '유휴 타임아웃(idleTimeoutMs)은 0보다 큰 유한한 숫자여야 합니다.',
    );
    this.verifyIdleTimeoutMinMs = requirePositiveFinite(
      options.verifyIdleTimeoutMinMs ?? VERIFY_IDLE_TIMEOUT_MIN_MS,
      '검증 단계 유휴 타임아웃(verifyIdleTimeoutMinMs)은 0보다 큰 유한한 숫자여야 합니다.',
    );
    this.verifyMinThroughputBytesPerSec = requirePositiveFinite(
      options.verifyMinThroughputBytesPerSec ??
        VERIFY_MIN_THROUGHPUT_BYTES_PER_SEC,
      '검증 속도(verifyMinThroughputBytesPerSec)는 0보다 큰 유한한 숫자여야 합니다.',
    );

    this.streamFactory = options.streamFactory;
    this.generateJobId = options.generateJobId ?? (() => randomUUID());
  }

  /** 받기가 성공한 뒤 부를 후처리를 정한다(설치 목록 스캔, 세션 표시). */
  setCompletedHook(hook: PullCompletedHook | null): void {
    this.completedHook = hook;
  }

  /** 작업이 끝날 때마다 부를 함수를 정한다(받기 완료 OS 알림). */
  setSettledListener(listener: PullSettledListener | null): void {
    this.settledListener = listener;
  }

  /**
   * 모델 설치 작업을 시작하고 작업 핸들(`jobId`, `completion`)을 즉시 반환한다.
   * 앞선 작업이 있으면 줄을 서서 순서대로 받는다. 같은 태그(대소문자·`:latest` 무시)가
   * 이미 줄 서 있거나 받는 중이면 새로 만들지 않고 그 핸들을 돌려준다.
   */
  startPull(
    ollamaTag: string,
    onProgress?: (event: PullProgressEvent) => void,
    options?: StartPullOptions,
  ): PullJobHandle {
    const trimmedTag = ollamaTag.trim();
    if (trimmedTag.length === 0) {
      throw new PullError(
        'VALIDATION_ERROR',
        '설치할 Ollama 모델 태그가 비어 있습니다.',
      );
    }

    const key = tagKey(trimmedTag);
    const existing = this.handlesByTag.get(key);
    if (existing) {
      return existing;
    }

    const jobId = this.generateJobId();
    if (jobId.trim().length === 0 || this.activeJobs.has(jobId)) {
      throw new PullError(
        'INTERNAL_ERROR',
        '유효하고 고유한 pull 작업 ID를 생성하지 못했습니다.',
      );
    }

    let wakeOnCancel = noop;
    const cancelWake = new Promise<void>((resolve) => {
      wakeOnCancel = resolve;
    });
    const job: ActivePullJob = {
      controller: new AbortController(),
      abortReason: null,
      wakeOnCancel,
      cancelWake,
    };
    this.activeJobs.set(jobId, job);

    const previous = this.queueTail;
    const startNow = this.pendingJobs === 0;
    this.pendingJobs += 1;
    const completion = this.runJob(
      startNow ? null : previous,
      jobId,
      trimmedTag,
      key,
      job,
      onProgress,
      options?.sessionId,
    );
    this.queueTail = Promise.all([previous, completion.then(noop, noop)]).then(
      noop,
    );

    const handle: PullJobHandle = {
      jobId,
      ollamaTag: trimmedTag,
      completion,
    };
    this.handlesByTag.set(key, handle);
    return handle;
  }

  /**
   * 실행 중인 pull 작업을 취소한다. 대상 작업이 없으면 `false`를 반환한다.
   */
  cancel(jobId: string): boolean {
    const job = this.activeJobs.get(jobId);
    if (!job) {
      return false;
    }

    // 타임아웃과 취소 원인을 분리해 완료 결과가 정확히 결정되도록 먼저 사유를 기록한다.
    if (job.abortReason === null) {
      job.abortReason = 'cancelled';
      job.controller.abort();
      job.wakeOnCancel();
    }

    return job.abortReason === 'cancelled';
  }

  /**
   * 이 태그(대소문자·`:latest` 무시)가 줄 서 있거나 받는 중이거나 받은 뒤 후처리 중이면 `true`.
   * 모델 삭제(F4-5)가 받는 중인 모델을 지우지 않으려고 확인한다.
   */
  isPulling(ollamaTag: string): boolean {
    return this.handlesByTag.has(tagKey(ollamaTag));
  }

  /** 현재 활성 상태인 pull 작업이 하나라도 있는지 반환한다. */
  hasActiveJobs(): boolean {
    return this.activeJobs.size > 0;
  }

  /** 현재 활성 상태인 pull 작업 ID 목록을 반환한다. */
  getActiveJobIds(): string[] {
    return Array.from(this.activeJobs.keys());
  }

  /**
   * 줄 서 있거나 받는 중인 작업을 모두 취소하고, 취소한 개수를 돌려준다.
   * 사용자가 앱을 직접 종료하면 받기를 멈춘다(명세 F4-4).
   */
  cancelAll(): number {
    let cancelled = 0;
    for (const jobId of this.getActiveJobIds()) {
      if (this.cancel(jobId)) {
        cancelled += 1;
      }
    }
    return cancelled;
  }

  /**
   * 활성 작업(줄 서 있음, 받는 중, 후처리 중)이 하나도 없을 때 resolve된다.
   * 창을 닫은 뒤 받기가 다 끝나면 앱을 끝내는 데 쓴다(명세 F4-4).
   */
  whenIdle(): Promise<void> {
    if (this.activeJobs.size === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  /**
   * 순서를 기다린 뒤 받고, 끝 상태 이벤트(`cancelled`·`failed`)와 성공 뒤 후처리를 맡는다.
   * 호출한 쪽(F4-4, F5-3)에 상관없이 같은 규칙이 적용된다.
   */
  private async runJob(
    previous: Promise<void> | null,
    jobId: string,
    ollamaTag: string,
    key: string,
    job: ActivePullJob,
    onProgress: ((event: PullProgressEvent) => void) | undefined,
    sessionId: number | undefined,
  ): Promise<PullJobOutcome> {
    try {
      // 앞선 작업이 없으면 기다림 없이 바로 시작한다(스트림 요청과 유휴 타이머도 즉시 시작).
      if (previous !== null) {
        await Promise.race([previous, job.cancelWake]);
      }

      const outcome: PullJobOutcome =
        job.abortReason === 'cancelled'
          ? { status: 'cancelled', jobId, ollamaTag }
          : await this.executePull(jobId, ollamaTag, job, onProgress);

      if (outcome.status === 'cancelled') {
        this.emitTerminal(onProgress, {
          jobId,
          ollamaTag,
          status: 'cancelled',
        });
      } else {
        await this.runCompletedHook(ollamaTag, sessionId);
      }
      this.notifySettled({ jobId, ollamaTag, status: outcome.status });
      return outcome;
    } catch (error) {
      const code = error instanceof PullError ? error.code : 'INTERNAL_ERROR';
      this.emitTerminal(onProgress, {
        jobId,
        ollamaTag,
        status: 'failed',
        code,
      });
      this.notifySettled({ jobId, ollamaTag, status: 'failed', code });
      throw error;
    } finally {
      this.pendingJobs -= 1;
      this.activeJobs.delete(jobId);
      if (this.handlesByTag.get(key)?.jobId === jobId) {
        this.handlesByTag.delete(key);
      }
      if (this.activeJobs.size === 0) {
        for (const wake of this.idleWaiters.splice(0)) {
          wake();
        }
      }
    }
  }

  // 알림을 못 띄워도 받기 결과는 그대로여야 하므로 오류는 삼킨다.
  private notifySettled(info: PullSettledInfo): void {
    try {
      this.settledListener?.(info);
    } catch {
      // 위 설명 참고
    }
  }

  private async runCompletedHook(
    ollamaTag: string,
    sessionId: number | undefined,
  ): Promise<void> {
    if (!this.completedHook) {
      return;
    }
    try {
      await this.completedHook(
        sessionId === undefined ? { ollamaTag } : { ollamaTag, sessionId },
      );
    } catch {
      // 모델은 이미 받았다. 후처리 실패가 받기 결과를 뒤집으면 안 된다(다음 스캔이 맞춘다).
    }
  }

  // 끝 이벤트를 못 보내도 작업 결과는 그대로여야 하므로 콜백 오류는 삼킨다.
  private emitTerminal(
    onProgress: ((event: PullProgressEvent) => void) | undefined,
    event: PullProgressEvent,
  ): void {
    try {
      onProgress?.(event);
    } catch {
      // 위 설명 참고
    }
  }

  private async executePull(
    jobId: string,
    ollamaTag: string,
    job: ActivePullJob,
    onProgress?: (event: PullProgressEvent) => void,
  ): Promise<PullJobOutcome> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    // verifying 줄을 받으면 이 작업에 한해 늘어난다. 이후에도 되돌리지 않는다.
    let currentIdleTimeoutMs = this.idleTimeoutMs;

    const clearIdleTimer = (): void => {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    const resetIdleTimer = (): void => {
      clearIdleTimer();
      if (job.abortReason !== null) {
        return;
      }
      timeoutId = setTimeout(() => {
        if (job.abortReason === null) {
          job.abortReason = 'timeout';
          job.controller.abort();
        }
      }, currentIdleTimeoutMs);
    };

    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (job.controller.signal.aborted) {
        reject(new Error('Pull operation aborted'));
        return;
      }
      abortListener = (): void => {
        reject(new Error('Pull operation aborted'));
      };
      job.controller.signal.addEventListener('abort', abortListener, {
        once: true,
      });
    });
    void ignoreRejection(abortPromise);

    try {
      resetIdleTimer();

      const invokeFactory = async (): Promise<
        AsyncIterable<Uint8Array | string>
      > => this.streamFactory(ollamaTag, job.controller.signal);

      let stream: AsyncIterable<Uint8Array | string>;
      try {
        const streamPromise = invokeFactory();
        void ignoreRejection(streamPromise);
        stream = await Promise.race([streamPromise, abortPromise]);
      } catch (error) {
        if (job.abortReason === 'cancelled') {
          return { status: 'cancelled', jobId, ollamaTag };
        }
        if (job.abortReason === 'timeout') {
          throw new PullError(
            'OLLAMA_TIMEOUT',
            'Ollama 모델 설치 응답 대기 시간이 초과되었습니다.',
            { cause: error },
          );
        }
        throw toPullError(error, 'Ollama 서버에 연결할 수 없습니다.');
      }

      if (job.abortReason === 'cancelled') {
        return { status: 'cancelled', jobId, ollamaTag };
      }
      if (job.abortReason === 'timeout') {
        throw new PullError(
          'OLLAMA_TIMEOUT',
          'Ollama 모델 설치 응답 대기 시간이 초과되었습니다.',
        );
      }

      resetIdleTimer();

      const layers = new Map<string, LayerProgress>();
      let maxCompleted = 0n;
      let hasAnyTotal = false;
      let completedSuccessfully = false;

      const abortStreamWithoutReason = (): void => {
        if (!job.controller.signal.aborted) {
          job.controller.abort();
        }
      };

      const observedStream = observeStreamActivity(
        stream,
        job.controller.signal,
        resetIdleTimer,
        abortPromise,
        abortStreamWithoutReason,
      );

      try {
        for await (const chunk of parseNdjsonStream(observedStream)) {
          if (job.abortReason === 'cancelled') {
            return { status: 'cancelled', jobId, ollamaTag };
          }

          if (chunk.status === VERIFYING_STATUS) {
            // 이 줄 뒤로 Ollama는 해시 검증이 끝날 때까지 아무것도 보내지 않는다.
            currentIdleTimeoutMs = this.verifyIdleTimeoutMsFor(layers);
          }
          resetIdleTimer();

          if (chunk.error !== undefined) {
            abortStreamWithoutReason();
            // 서명된 다운로드 URL의 쿼리는 화면·로그에 나가지 않게 여기서 자른다.
            const errorMessage =
              chunk.error.trim().length > 0
                ? stripUrlQueries(chunk.error)
                : 'Ollama 모델 설치 중 오류가 발생했습니다.';
            // 없는 태그 등 그 밖의 오류는 INTERNAL_ERROR로 두고 Ollama 원문을 남긴다.
            throw new PullError(
              isNetworkErrorMessage(errorMessage)
                ? 'NETWORK_UNAVAILABLE'
                : 'INTERNAL_ERROR',
              errorMessage,
            );
          }

          if (chunk.status === 'success') {
            completedSuccessfully = true;
          }

          const hasByteInfo =
            chunk.total !== undefined || chunk.completed !== undefined;

          if (!hasByteInfo) {
            this.emitProgress(onProgress, {
              jobId,
              ollamaTag,
              status: chunk.status ?? '',
            });
            if (job.abortReason === 'cancelled') {
              return { status: 'cancelled', jobId, ollamaTag };
            }
            continue;
          }

          const layerKey = chunk.digest ?? FALLBACK_LAYER_KEY;
          const prevLayer = layers.get(layerKey) ?? {
            completed: 0n,
            total: 0n,
          };

          const incomingTotal =
            chunk.total !== undefined
              ? toNonNegativeSafeBigInt(chunk.total, 'total')
              : prevLayer.total;
          // 레이어 총 크기는 단조 감소하지 않도록 유지한다.
          const nextTotal =
            incomingTotal > prevLayer.total ? incomingTotal : prevLayer.total;
          let nextCompleted =
            chunk.completed !== undefined
              ? toNonNegativeSafeBigInt(chunk.completed, 'completed')
              : prevLayer.completed;
          if (nextTotal > 0n && nextCompleted > nextTotal) {
            nextCompleted = nextTotal;
          }

          if (chunk.total !== undefined) {
            hasAnyTotal = true;
          }

          layers.set(layerKey, {
            completed: nextCompleted,
            total: nextTotal,
          });

          let sumCompleted = 0n;
          let sumTotal = 0n;
          for (const layer of layers.values()) {
            sumCompleted += layer.completed;
            sumTotal += layer.total;
          }

          // 레이어가 바뀌거나 재시도되어 합계가 일시 감소해도 진행률 역행을 방지한다.
          if (sumCompleted > maxCompleted) {
            maxCompleted = sumCompleted;
          }

          // total 정보가 있는 경우 합산 completedBytes가 sumTotal을 넘지 않도록 클램프한다.
          if (hasAnyTotal && sumTotal > 0n && maxCompleted > sumTotal) {
            maxCompleted = sumTotal;
          }

          if (maxCompleted > MAX_SAFE_BIGINT || sumTotal > MAX_SAFE_BIGINT) {
            throw new PullError(
              'INTERNAL_ERROR',
              '모델 설치 진행률 바이트 합계가 안전한 정수 범위를 초과했습니다.',
            );
          }

          const event: PullProgressEvent = {
            jobId,
            ollamaTag,
            status: chunk.status ?? '',
            completedBytes: Number(maxCompleted),
          };
          if (hasAnyTotal || sumTotal > 0n) {
            event.totalBytes = Number(sumTotal);
          }

          this.emitProgress(onProgress, event);
          if (job.abortReason === 'cancelled') {
            return { status: 'cancelled', jobId, ollamaTag };
          }
        }
      } catch (error) {
        if (job.abortReason === 'cancelled') {
          return { status: 'cancelled', jobId, ollamaTag };
        }
        if (job.abortReason === 'timeout') {
          throw new PullError(
            'OLLAMA_TIMEOUT',
            'Ollama 모델 설치 스트림 응답이 시간 내에 도착하지 않았습니다.',
            { cause: error },
          );
        }
        abortStreamWithoutReason();
        throw toPullError(
          error,
          'Ollama 모델 설치 스트림 수신 중 연결이 끊어졌습니다.',
        );
      }

      if (job.abortReason === 'cancelled') {
        return { status: 'cancelled', jobId, ollamaTag };
      }
      if (job.abortReason === 'timeout') {
        throw new PullError(
          'OLLAMA_TIMEOUT',
          'Ollama 모델 설치 스트림 응답이 시간 내에 도착하지 않았습니다.',
        );
      }

      if (!completedSuccessfully) {
        throw new PullError(
          'OLLAMA_UNAVAILABLE',
          'Ollama 모델 설치가 완료(success) 응답 없이 조기 종료되었습니다.',
        );
      }

      return {
        status: 'completed',
        jobId,
        ollamaTag,
      };
    } finally {
      clearIdleTimer();
      if (abortListener !== undefined) {
        job.controller.signal.removeEventListener('abort', abortListener);
      }
      this.activeJobs.delete(jobId);
    }
  }

  /**
   * 해시 검증 단계의 유휴 상한: 지금까지 본 레이어 total 합계를 검증 속도 하한으로
   * 나눈 시간과 최소값 중 큰 값. total을 못 봤으면 최소값(기본 5분)이다.
   * 평소 유휴 상한보다 짧아지지는 않는다.
   */
  private verifyIdleTimeoutMsFor(
    layers: ReadonlyMap<string, LayerProgress>,
  ): number {
    let totalBytes = 0n;
    for (const layer of layers.values()) {
      totalBytes += layer.total;
    }
    const estimatedMs = Math.ceil(
      (Number(totalBytes) * 1000) / this.verifyMinThroughputBytesPerSec,
    );
    return Math.max(
      this.idleTimeoutMs,
      this.verifyIdleTimeoutMinMs,
      estimatedMs,
    );
  }

  private emitProgress(
    onProgress: ((event: PullProgressEvent) => void) | undefined,
    event: PullProgressEvent,
  ): void {
    if (!onProgress) {
      return;
    }

    try {
      onProgress(event);
    } catch (error) {
      if (error instanceof PullError) {
        throw error;
      }
      throw new PullError(
        'INTERNAL_ERROR',
        '모델 설치 진행률 콜백 처리 중 오류가 발생했습니다.',
        { cause: error },
      );
    }
  }
}
