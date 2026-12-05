import { randomUUID } from 'node:crypto';
import { OllamaError } from '../adapters/ollama';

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
  status: string;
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

  /**
   * 모델 설치 작업을 시작하고 작업 핸들(`jobId`, `completion`)을 즉시 반환한다.
   */
  startPull(
    ollamaTag: string,
    onProgress?: (event: PullProgressEvent) => void,
  ): PullJobHandle {
    const trimmedTag = ollamaTag.trim();
    if (trimmedTag.length === 0) {
      throw new PullError(
        'VALIDATION_ERROR',
        '설치할 Ollama 모델 태그가 비어 있습니다.',
      );
    }

    const jobId = this.generateJobId();
    if (jobId.trim().length === 0 || this.activeJobs.has(jobId)) {
      throw new PullError(
        'INTERNAL_ERROR',
        '유효하고 고유한 pull 작업 ID를 생성하지 못했습니다.',
      );
    }

    const job: ActivePullJob = {
      controller: new AbortController(),
      abortReason: null,
    };
    this.activeJobs.set(jobId, job);

    const completion = this.executePull(jobId, trimmedTag, job, onProgress);

    return {
      jobId,
      ollamaTag: trimmedTag,
      completion,
    };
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
    }

    return job.abortReason === 'cancelled';
  }

  /** 현재 활성 상태인 pull 작업이 하나라도 있는지 반환한다. */
  hasActiveJobs(): boolean {
    return this.activeJobs.size > 0;
  }

  /** 현재 활성 상태인 pull 작업 ID 목록을 반환한다. */
  getActiveJobIds(): string[] {
    return Array.from(this.activeJobs.keys());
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
            const errorMessage =
              chunk.error.trim().length > 0
                ? chunk.error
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
