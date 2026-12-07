import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import {
  DEFAULT_PULL_IDLE_TIMEOUT_MS,
  PullError,
  PullManager,
  VERIFY_IDLE_TIMEOUT_MIN_MS,
  VERIFY_MIN_THROUGHPUT_BYTES_PER_SEC,
  isNetworkErrorMessage,
  parseNdjsonStream,
  stripUrlQueries,
  type PullNdjsonChunk,
  type PullProgressEvent,
  type PullSettledInfo,
  type PullStreamFactory,
} from './pull-manager';

async function* fromChunks(
  chunks: readonly (Uint8Array | string)[],
): AsyncGenerator<Uint8Array | string> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

async function collectParsedChunks(
  chunks: readonly (Uint8Array | string)[],
): Promise<PullNdjsonChunk[]> {
  const result: PullNdjsonChunk[] = [];
  for await (const parsed of parseNdjsonStream(fromChunks(chunks))) {
    result.push(parsed);
  }
  return result;
}

async function capturePullError(promise: Promise<unknown>): Promise<PullError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PullError);
    if (error instanceof PullError) {
      return error;
    }
    throw error;
  }
  throw new Error('예상한 PullError가 발생하지 않았습니다.');
}

interface ControlledStream {
  iterable: AsyncIterable<Uint8Array | string>;
  push: (chunk: Uint8Array | string) => void;
  end: () => void;
  fail: (error: Error) => void;
}

function createControlledStream(): ControlledStream {
  const queue: IteratorResult<Uint8Array | string>[] = [];
  let waitingResolve:
    | ((result: IteratorResult<Uint8Array | string>) => void)
    | undefined;
  let waitingReject: ((error: Error) => void) | undefined;
  let pendingError: Error | undefined;
  let closed = false;

  const iterable: AsyncIterable<Uint8Array | string> = {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array | string> {
      return {
        next(): Promise<IteratorResult<Uint8Array | string>> {
          const queued = queue.shift();
          if (queued !== undefined) {
            return Promise.resolve(queued);
          }
          if (pendingError !== undefined) {
            const error = pendingError;
            pendingError = undefined;
            return Promise.reject(error);
          }
          if (closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<IteratorResult<Uint8Array | string>>(
            (resolve, reject) => {
              waitingResolve = resolve;
              waitingReject = reject;
            },
          );
        },
        return(): Promise<IteratorResult<Uint8Array | string>> {
          closed = true;
          if (waitingResolve !== undefined) {
            const resolve = waitingResolve;
            waitingResolve = undefined;
            waitingReject = undefined;
            resolve({ value: undefined, done: true });
          }
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };

  return {
    iterable,
    push(chunk: Uint8Array | string): void {
      if (closed) {
        return;
      }
      const item: IteratorResult<Uint8Array | string> = {
        value: chunk,
        done: false,
      };
      if (waitingResolve !== undefined) {
        const resolve = waitingResolve;
        waitingResolve = undefined;
        waitingReject = undefined;
        resolve(item);
        return;
      }
      queue.push(item);
    },
    end(): void {
      if (closed) {
        return;
      }
      closed = true;
      if (waitingResolve !== undefined) {
        const resolve = waitingResolve;
        waitingResolve = undefined;
        waitingReject = undefined;
        resolve({ value: undefined, done: true });
      }
    },
    fail(error: Error): void {
      if (closed) {
        return;
      }
      closed = true;
      if (waitingReject !== undefined) {
        const reject = waitingReject;
        waitingResolve = undefined;
        waitingReject = undefined;
        reject(error);
        return;
      }
      pendingError = error;
    },
  };
}

describe('parseNdjsonStream', () => {
  it('청크 경계 분할, 멀티바이트 UTF-8 분할, CRLF 및 개행 없는 마지막 라인을 정확히 파싱한다', async () => {
    const encoder = new TextEncoder();
    // 3바이트 한글('설치')과 4바이트 이모지('🚀')가 바이트 청크 경계에 걸치도록 자른다.
    const line1 = '{"status":"모델 설치 중 🚀"}\r\n';
    const line2 = '\n   \r\n{"status":"pulling","total":100,"completed":50}\n';
    const line3WithoutNewline = '{"status":"success"}';
    const fullBytes = encoder.encode(`${line1}${line2}${line3WithoutNewline}`);

    const split1 = fullBytes.slice(0, 14);
    const split2 = fullBytes.slice(14, 29);
    const split3 = fullBytes.slice(29, 55);
    const split4 = fullBytes.slice(55);

    const parsed = await collectParsedChunks([split1, split2, split3, split4]);

    expect(parsed).toEqual([
      { status: '모델 설치 중 🚀' },
      { status: 'pulling', total: 100, completed: 50 },
      { status: 'success' },
    ]);
  });

  it('잘못된 JSON 구문이 들어오면 INTERNAL_ERROR PullError를 던진다', async () => {
    const error = await capturePullError(
      collectParsedChunks(['{"status":"ok"}\n', '{broken-json']),
    );
    expect(error.code).toBe('INTERNAL_ERROR');
  });

  it('JSON 객체가 아닌 null·숫자·배열·문자열이나 잘못된 필드 타입이면 INTERNAL_ERROR PullError를 던진다', async () => {
    const nullError = await capturePullError(collectParsedChunks(['null\n']));
    expect(nullError.code).toBe('INTERNAL_ERROR');

    const numberError = await capturePullError(collectParsedChunks(['42\n']));
    expect(numberError.code).toBe('INTERNAL_ERROR');

    const arrayError = await capturePullError(
      collectParsedChunks(['[1, 2]\n']),
    );
    expect(arrayError.code).toBe('INTERNAL_ERROR');

    const primitiveError = await capturePullError(
      collectParsedChunks(['"not-an-object"\n']),
    );
    expect(primitiveError.code).toBe('INTERNAL_ERROR');

    const badFieldError = await capturePullError(
      collectParsedChunks(['{"status": 123}\n']),
    );
    expect(badFieldError.code).toBe('INTERNAL_ERROR');
  });
});

describe('PullManager', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('기본 유휴 타임아웃 상수는 60,000ms이다', () => {
    expect(DEFAULT_PULL_IDLE_TIMEOUT_MS).toBe(60_000);
  });

  it('공백 ollamaTag를 전달하면 동기적으로 VALIDATION_ERROR를 던진다', () => {
    const streamFactory = vi.fn<PullStreamFactory>(async () => fromChunks([]));
    const manager = new PullManager({ streamFactory });

    let captured: unknown;
    try {
      manager.startPull('   ');
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(PullError);
    if (captured instanceof PullError) {
      expect(captured.code).toBe('VALIDATION_ERROR');
    }
    expect(streamFactory).not.toHaveBeenCalled();
    expect(manager.hasActiveJobs()).toBe(false);
    expect(manager.getActiveJobIds()).toEqual([]);
  });

  it('다중 레이어 digest별 진행률을 합산하고 레이어 전환·재시도 시에도 completedBytes 역행을 방지한다', async () => {
    const streamFactory = vi.fn<PullStreamFactory>(async () =>
      fromChunks([
        '{"status":"pulling manifest"}\n',
        '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":400}\n',
        '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":1000}\n',
        // 레이어 전환 및 기존 레이어 재전송으로 합산 바이트가 감소하는 상황을 시뮬레이션한다.
        '{"status":"pulling sha256:bbb","digest":"sha256:bbb","total":500,"completed":100}\n',
        '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":200}\n',
        '{"status":"pulling sha256:bbb","digest":"sha256:bbb","total":500,"completed":500}\n',
        '{"status":"verifying sha256 digest"}\n',
        '{"status":"success"}\n',
      ]),
    );

    const manager = new PullManager({
      streamFactory,
      generateJobId: () => 'job-layers',
    });

    const events: PullProgressEvent[] = [];
    const handle = manager.startPull('qwen2.5:7b', (event) => {
      events.push(event);
    });

    const outcome = await handle.completion;

    expect(outcome).toEqual({
      status: 'completed',
      jobId: 'job-layers',
      ollamaTag: 'qwen2.5:7b',
    });
    expect(manager.hasActiveJobs()).toBe(false);
    expect(manager.getActiveJobIds()).toEqual([]);

    expect(events).toStrictEqual([
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling manifest',
      },
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:aaa',
        completedBytes: 400,
        totalBytes: 1000,
      },
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:aaa',
        completedBytes: 1000,
        totalBytes: 1000,
      },
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:bbb',
        completedBytes: 1100,
        totalBytes: 1500,
      },
      {
        // sha256:aaa가 200으로 내려가 합계가 300이 되어도 직전 최대값 1100을 유지한다.
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:aaa',
        completedBytes: 1100,
        totalBytes: 1500,
      },
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:bbb',
        completedBytes: 1100,
        totalBytes: 1500,
      },
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'verifying sha256 digest',
      },
      {
        jobId: 'job-layers',
        ollamaTag: 'qwen2.5:7b',
        status: 'success',
      },
    ]);
  });

  it('completed가 생략된 시작 청크를 처리하고 단일 레이어에서 completed > total이면 클램프한다', async () => {
    const events: PullProgressEvent[] = [];
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([
          '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000}\n',
          '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":1250}\n',
          '{"status":"success"}\n',
        ]),
      generateJobId: () => 'job-clamp-single',
    });

    const handle = manager.startPull('qwen2.5:7b', (event) => {
      events.push(event);
    });
    const outcome = await handle.completion;

    expect(outcome.status).toBe('completed');
    expect(events).toStrictEqual([
      {
        jobId: 'job-clamp-single',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:aaa',
        completedBytes: 0,
        totalBytes: 1000,
      },
      {
        jobId: 'job-clamp-single',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling sha256:aaa',
        completedBytes: 1000,
        totalBytes: 1000,
      },
      {
        jobId: 'job-clamp-single',
        ollamaTag: 'qwen2.5:7b',
        status: 'success',
      },
    ]);
  });

  it('재시도로 total이 감소하거나 total 누락 레이어가 섞여도 합산 completedBytes <= totalBytes를 유지한다', async () => {
    const events: PullProgressEvent[] = [];
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([
          '{"status":"pulling a","digest":"sha256:a","completed":500}\n',
          '{"status":"pulling b","digest":"sha256:b","total":300,"completed":100}\n',
          // 레이어 b의 total이 재시도로 200으로 줄어들어도 이전 total(300)을 유지한다.
          '{"status":"pulling b","digest":"sha256:b","total":200,"completed":250}\n',
          '{"status":"pulling a","digest":"sha256:a","total":700,"completed":500}\n',
          '{"status":"success"}\n',
        ]),
      generateJobId: () => 'job-clamp-sum',
    });

    const handle = manager.startPull('qwen2.5:7b', (event) => {
      events.push(event);
    });
    await handle.completion;

    expect(events).toStrictEqual([
      {
        jobId: 'job-clamp-sum',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling a',
        completedBytes: 500,
      },
      {
        jobId: 'job-clamp-sum',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling b',
        completedBytes: 300,
        totalBytes: 300,
      },
      {
        jobId: 'job-clamp-sum',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling b',
        completedBytes: 300,
        totalBytes: 300,
      },
      {
        jobId: 'job-clamp-sum',
        ollamaTag: 'qwen2.5:7b',
        status: 'pulling a',
        completedBytes: 750,
        totalBytes: 1000,
      },
      {
        jobId: 'job-clamp-sum',
        ollamaTag: 'qwen2.5:7b',
        status: 'success',
      },
    ]);
  });

  it('진행률 바이트 합계가 Number.MAX_SAFE_INTEGER를 초과하면 INTERNAL_ERROR를 반환한다', async () => {
    const nearMax = Number.MAX_SAFE_INTEGER - 10;
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([
          `{"status":"pulling a","digest":"sha256:a","total":${nearMax},"completed":${nearMax}}\n`,
          '{"status":"pulling b","digest":"sha256:b","total":100,"completed":50}\n',
        ]),
    });

    const handle = manager.startPull('qwen2.5:7b');
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('INTERNAL_ERROR');
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('HTTP 200 스트림 내 error 청크를 감지하면 즉시 INTERNAL_ERROR로 실패하고 AbortSignal을 중단한다', async () => {
    const events: PullProgressEvent[] = [];
    let capturedSignal: AbortSignal | undefined;
    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return fromChunks([
          '{"status":"pulling manifest"}\n',
          '{"error":"pull model manifest: file does not exist"}\n',
          '{"status":"success"}\n',
        ]);
      },
    });

    const handle = manager.startPull('unknown:model', (event) => {
      events.push(event);
    });
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message).toContain('file does not exist');
    expect(capturedSignal?.aborted).toBe(true);
    // 스트림에서 온 한 줄과 매니저가 보내는 끝 이벤트(failed)
    expect(events).toStrictEqual([
      {
        jobId: handle.jobId,
        ollamaTag: 'unknown:model',
        status: 'pulling manifest',
      },
      {
        jobId: handle.jobId,
        ollamaTag: 'unknown:model',
        status: 'failed',
        code: 'INTERNAL_ERROR',
      },
    ]);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('cancel(jobId)로 중단하면 cancelled 결과를 반환하고 활성 작업 상태를 정리한다', async () => {
    const controlled = createControlledStream();
    let capturedSignal: AbortSignal | undefined;

    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return controlled.iterable;
      },
      generateJobId: () => 'job-cancel-1',
    });

    const handle = manager.startPull('llama3.1:8b');
    expect(handle.jobId).toBe('job-cancel-1');
    expect(manager.hasActiveJobs()).toBe(true);
    expect(manager.getActiveJobIds()).toEqual(['job-cancel-1']);
    expect(manager.cancel('non-existent')).toBe(false);

    controlled.push('{"status":"pulling manifest"}\n');
    await Promise.resolve();

    expect(manager.cancel('job-cancel-1')).toBe(true);
    expect(capturedSignal?.aborted).toBe(true);

    const outcome = await handle.completion;
    expect(outcome).toEqual({
      status: 'cancelled',
      jobId: 'job-cancel-1',
      ollamaTag: 'llama3.1:8b',
    });
    expect(manager.hasActiveJobs()).toBe(false);
    expect(manager.getActiveJobIds()).toEqual([]);
    expect(manager.cancel('job-cancel-1')).toBe(false);
  });

  it('스트림이 AbortSignal을 무시하고 대기 중이어도 cancel 호출 시 즉시 cancelled로 종료한다', async () => {
    const neverResolvingFactory: PullStreamFactory = () =>
      new Promise<AsyncIterable<Uint8Array | string>>(() => {
        // 테스트 목적상 의도적으로 응답하지 않는 스트림 팩토리
      });

    const manager = new PullManager({
      streamFactory: neverResolvingFactory,
      generateJobId: () => 'job-hanging-cancel',
    });

    const handle = manager.startPull('gemma2:9b');
    expect(manager.hasActiveJobs()).toBe(true);

    expect(manager.cancel('job-hanging-cancel')).toBe(true);
    const outcome = await handle.completion;

    expect(outcome).toEqual({
      status: 'cancelled',
      jobId: 'job-hanging-cancel',
      ollamaTag: 'gemma2:9b',
    });
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('onProgress 콜백 내에서 cancel을 호출하면 동일 청크 내 잔여 라인이 emit되지 않는다', async () => {
    const events: PullProgressEvent[] = [];
    let capturedSignal: AbortSignal | undefined;

    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return fromChunks([
          [
            '{"status":"pulling manifest"}',
            '{"status":"pulling","digest":"sha256:1","total":100,"completed":50}',
            '{"status":"success"}',
          ].join('\n'),
        ]);
      },
      generateJobId: () => 'job-cancel-in-cb',
    });

    const handle = manager.startPull('llama3.1:8b', (event) => {
      events.push(event);
      manager.cancel(event.jobId);
    });

    const outcome = await handle.completion;
    expect(outcome).toEqual({
      status: 'cancelled',
      jobId: 'job-cancel-in-cb',
      ollamaTag: 'llama3.1:8b',
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(events).toStrictEqual([
      {
        jobId: 'job-cancel-in-cb',
        ollamaTag: 'llama3.1:8b',
        status: 'pulling manifest',
      },
      {
        jobId: 'job-cancel-in-cb',
        ollamaTag: 'llama3.1:8b',
        status: 'cancelled',
      },
    ]);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('청크를 수신할 때마다 idle 타임아웃이 리셋되어 총 실행 시간이 타임아웃을 넘어도 완료된다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();

    const manager = new PullManager({
      streamFactory: async () => controlled.iterable,
      idleTimeoutMs: 1_000,
      generateJobId: () => 'job-idle-reset',
    });

    const handle = manager.startPull('mistral:7b');

    await vi.advanceTimersByTimeAsync(700);
    controlled.push('{"status":"pulling manifest"}\n');

    await vi.advanceTimersByTimeAsync(700);
    controlled.push(
      '{"status":"pulling","digest":"sha256:1","total":100,"completed":100}\n',
    );

    // 총 경과 시간은 2,100ms(> 1,000ms)이지만 청크 간 간격이 700ms이므로 타임아웃되지 않는다.
    await vi.advanceTimersByTimeAsync(700);
    controlled.push('{"status":"success"}\n');
    controlled.end();

    const outcome = await handle.completion;
    expect(outcome).toEqual({
      status: 'completed',
      jobId: 'job-idle-reset',
      ollamaTag: 'mistral:7b',
    });
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('청크 무응답 시간이 idleTimeoutMs를 초과하면 abort 후 OLLAMA_TIMEOUT으로 실패한다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    let capturedSignal: AbortSignal | undefined;

    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return controlled.iterable;
      },
      idleTimeoutMs: 1_000,
      generateJobId: () => 'job-timeout',
    });

    const handle = manager.startPull('qwen2.5:14b');
    const errorPromise = capturePullError(handle.completion);

    await vi.advanceTimersByTimeAsync(500);
    controlled.push('{"status":"pulling manifest"}\n');

    await vi.advanceTimersByTimeAsync(1_000);

    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(capturedSignal?.aborted).toBe(true);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('스트림 생성 대기 중 idleTimeoutMs가 만료되면 OLLAMA_TIMEOUT으로 실패한다', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;

    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return await new Promise<AsyncIterable<Uint8Array | string>>(() => {
          // 스트림 연결 지연 시뮬레이션
        });
      },
      idleTimeoutMs: 500,
    });

    const handle = manager.startPull('llama3.1:8b');
    const errorPromise = capturePullError(handle.completion);

    await vi.advanceTimersByTimeAsync(500);

    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(capturedSignal?.aborted).toBe(true);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('이미 타임아웃된 작업에 cancel을 호출하면 false를 반환한다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    let capturedSignal: AbortSignal | undefined;

    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return controlled.iterable;
      },
      idleTimeoutMs: 1_000,
      generateJobId: () => 'job-timeout-then-cancel',
    });

    const handle = manager.startPull('qwen2.5:14b');
    const errorPromise = capturePullError(handle.completion);

    // 정리 마이크로태스크가 돌기 전 timeout 타이머만 먼저 실행해 false 반환을 검증한다.
    vi.advanceTimersByTime(1_000);

    expect(capturedSignal?.aborted).toBe(true);
    expect(manager.cancel('job-timeout-then-cancel')).toBe(false);

    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(manager.cancel('job-timeout-then-cancel')).toBe(false);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('success 상태 없이 스트림이 조기 종료되면 OLLAMA_UNAVAILABLE로 실패한다', async () => {
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([
          '{"status":"pulling manifest"}\n',
          '{"status":"pulling","digest":"sha256:1","total":100,"completed":50}\n',
        ]),
    });

    const handle = manager.startPull('qwen2.5:7b');
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('OLLAMA_UNAVAILABLE');
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('streamFactory 연결 자체가 실패하면 OLLAMA_UNAVAILABLE로 실패한다', async () => {
    const manager = new PullManager({
      streamFactory: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
      },
    });

    const handle = manager.startPull('qwen2.5:7b');
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('OLLAMA_UNAVAILABLE');
    expect(manager.hasActiveJobs()).toBe(false);
  });
});

const PULLING_MANIFEST_LINE = '{"status":"pulling manifest"}\n';
const VERIFYING_LINE = '{"status":"verifying sha256 digest"}\n';

function layerLine(digest: string, total: number, completed: number): string {
  return `${JSON.stringify({
    status: `pulling ${digest.slice(7, 19)}`,
    digest,
    total,
    completed,
  })}\n`;
}

describe('PullManager verifying 단계 유휴 상한', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('상한 상수는 5분과 50MB/s이다', () => {
    expect(VERIFY_IDLE_TIMEOUT_MIN_MS).toBe(5 * 60_000);
    expect(VERIFY_MIN_THROUGHPUT_BYTES_PER_SEC).toBe(50_000_000);
  });

  it('verifying sha256 digest 이후에는 기본 60초를 넘겨 침묵해도 끊기지 않고 완료한다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    const manager = new PullManager({
      streamFactory: async () => controlled.iterable,
      generateJobId: () => 'job-verify-ok',
    });

    const handle = manager.startPull('qwen3:8b');
    controlled.push(PULLING_MANIFEST_LINE);
    controlled.push(layerLine('sha256:aaaaaaaaaaaa', 1_000, 1_000));
    controlled.push(VERIFYING_LINE);
    await vi.advanceTimersByTimeAsync(0);

    // 기본 유휴 상한 60초를 크게 넘기는 4분 침묵이다(느린 디스크의 해시 검증 시뮬레이션).
    await vi.advanceTimersByTimeAsync(240_000);
    expect(manager.hasActiveJobs()).toBe(true);

    controlled.push('{"status":"writing manifest"}\n');
    controlled.push('{"status":"success"}\n');
    controlled.end();

    await expect(handle.completion).resolves.toEqual({
      status: 'completed',
      jobId: 'job-verify-ok',
      ollamaTag: 'qwen3:8b',
    });
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('total을 하나도 못 본 채 verifying에 들어가면 상한은 5분이고, 넘기면 OLLAMA_TIMEOUT이다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    let capturedSignal: AbortSignal | undefined;
    const manager = new PullManager({
      streamFactory: async (_tag, signal) => {
        capturedSignal = signal;
        return controlled.iterable;
      },
    });

    const handle = manager.startPull('qwen3:8b');
    const errorPromise = capturePullError(handle.completion);
    controlled.push(PULLING_MANIFEST_LINE);
    controlled.push(VERIFYING_LINE);
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(VERIFY_IDLE_TIMEOUT_MIN_MS - 1);
    expect(manager.hasActiveJobs()).toBe(true);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(capturedSignal?.aborted).toBe(true);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('레이어 total 합계를 50MB/s로 나눈 시간이 5분보다 길면 그 시간까지 기다린다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    const manager = new PullManager({
      streamFactory: async () => controlled.iterable,
    });

    const handle = manager.startPull('llama3.3:70b');
    const errorPromise = capturePullError(handle.completion);
    // 합계 30GB는 50MB/s로 600초이다. 레이어가 둘이면 total을 합산한다.
    controlled.push(layerLine('sha256:aaaaaaaaaaaa', 29_000_000_000, 0));
    controlled.push(layerLine('sha256:bbbbbbbbbbbb', 1_000_000_000, 0));
    controlled.push(layerLine('sha256:aaaaaaaaaaaa', 29_000_000_000, 29e9));
    controlled.push(VERIFYING_LINE);
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(599_999);
    expect(manager.hasActiveJobs()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('verifying 줄을 받기 전의 60초 침묵은 기본 설정에서도 OLLAMA_TIMEOUT이다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    const manager = new PullManager({
      streamFactory: async () => controlled.iterable,
    });

    const handle = manager.startPull('qwen3:8b');
    const errorPromise = capturePullError(handle.completion);
    controlled.push(PULLING_MANIFEST_LINE);
    controlled.push(layerLine('sha256:aaaaaaaaaaaa', 20_000_000_000, 1_000));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(DEFAULT_PULL_IDLE_TIMEOUT_MS - 1);
    expect(manager.hasActiveJobs()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('한 작업의 verifying 상한은 다음 작업의 유휴 상한을 늘리지 않는다', async () => {
    vi.useFakeTimers();
    const first = createControlledStream();
    const second = createControlledStream();
    const streams = [first, second];
    const manager = new PullManager({
      streamFactory: async () => {
        const next = streams.shift();
        if (next === undefined) {
          throw new Error('예상보다 많은 pull 호출');
        }
        return next.iterable;
      },
      idleTimeoutMs: 1_000,
      verifyIdleTimeoutMinMs: 5_000,
    });

    const firstHandle = manager.startPull('first:1b');
    first.push(VERIFYING_LINE);
    await vi.advanceTimersByTimeAsync(0);
    first.push('{"status":"success"}\n');
    first.end();
    await firstHandle.completion;

    const secondHandle = manager.startPull('second:1b');
    const errorPromise = capturePullError(secondHandle.completion);
    second.push(PULLING_MANIFEST_LINE);
    await vi.advanceTimersByTimeAsync(1_000);

    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
  });

  it('verifyIdleTimeoutMinMs·verifyMinThroughputBytesPerSec 옵션으로 상한을 바꿀 수 있다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    const manager = new PullManager({
      streamFactory: async () => controlled.iterable,
      idleTimeoutMs: 1_000,
      verifyIdleTimeoutMinMs: 2_000,
      verifyMinThroughputBytesPerSec: 1_000,
    });

    const handle = manager.startPull('tiny:1b');
    const errorPromise = capturePullError(handle.completion);
    // 5,000바이트를 1,000B/s로 나누면 5초이고, 최소값 2초보다 길다.
    controlled.push(layerLine('sha256:aaaaaaaaaaaa', 5_000, 5_000));
    controlled.push(VERIFYING_LINE);
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(manager.hasActiveJobs()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
  });

  it('verifying 상한은 평소 유휴 상한(idleTimeoutMs)보다 짧아지지 않는다', async () => {
    vi.useFakeTimers();
    const controlled = createControlledStream();
    const manager = new PullManager({
      streamFactory: async () => controlled.iterable,
      idleTimeoutMs: 10_000,
      verifyIdleTimeoutMinMs: 2_000,
    });

    const handle = manager.startPull('tiny:1b');
    const errorPromise = capturePullError(handle.completion);
    controlled.push(VERIFYING_LINE);
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(manager.hasActiveJobs()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    const error = await errorPromise;
    expect(error.code).toBe('OLLAMA_TIMEOUT');
  });

  it('verifying 관련 옵션이 0 이하이거나 유한하지 않으면 VALIDATION_ERROR를 던진다', () => {
    const streamFactory: PullStreamFactory = async () => fromChunks([]);
    const invalidOptions = [
      { verifyIdleTimeoutMinMs: 0 },
      { verifyIdleTimeoutMinMs: Number.NaN },
      { verifyMinThroughputBytesPerSec: 0 },
      { verifyMinThroughputBytesPerSec: Number.POSITIVE_INFINITY },
    ];

    for (const options of invalidOptions) {
      let captured: unknown;
      try {
        new PullManager({ streamFactory, ...options });
      } catch (error) {
        captured = error;
      }
      expect(captured).toBeInstanceOf(PullError);
      if (captured instanceof PullError) {
        expect(captured.code).toBe('VALIDATION_ERROR');
      }
    }
  });
});

describe('PullManager 어댑터 오류 코드 보존', () => {
  it('streamFactory가 OllamaError(OLLAMA_TIMEOUT)을 던지면 OLLAMA_TIMEOUT으로 실패한다', async () => {
    const cause = new OllamaError('OLLAMA_TIMEOUT', '/api/pull 응답 없음');
    const manager = new PullManager({
      streamFactory: async () => {
        throw cause;
      },
    });

    const handle = manager.startPull('qwen3:8b');
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('OLLAMA_TIMEOUT');
    expect(error.cause).toBe(cause);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('streamFactory가 OllamaError(OLLAMA_UNAVAILABLE)을 던지면 OLLAMA_UNAVAILABLE로 실패한다', async () => {
    const manager = new PullManager({
      streamFactory: async () => {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/pull 연결 실패');
      },
    });

    const handle = manager.startPull('qwen3:8b');
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('OLLAMA_UNAVAILABLE');
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('스트림을 읽는 도중 OllamaError가 올라와도 코드를 그대로 살린다', async () => {
    const cases = ['OLLAMA_TIMEOUT', 'OLLAMA_UNAVAILABLE'] as const;

    for (const code of cases) {
      const controlled = createControlledStream();
      const manager = new PullManager({
        streamFactory: async () => controlled.iterable,
      });

      const handle = manager.startPull('qwen3:8b');
      const errorPromise = capturePullError(handle.completion);
      controlled.push(PULLING_MANIFEST_LINE);
      controlled.fail(new OllamaError(code, '/api/pull 스트림 읽기 실패'));

      const error = await errorPromise;
      expect(error.code).toBe(code);
      expect(manager.hasActiveJobs()).toBe(false);
    }
  });
});

describe('isNetworkErrorMessage', () => {
  it('Ollama가 레지스트리에 닿지 못할 때 실제로 받은 문구를 네트워크 오류로 판정한다', () => {
    // Ollama 0.40.20에서 접속 불가 프록시를 지정해 받은 실제 error 줄이다.
    expect(
      isNetworkErrorMessage(
        'pull model manifest: Get "https://registry.ollama.ai/v2/library/qwen3/manifests/0.6b": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused',
      ),
    ).toBe(true);
    expect(
      isNetworkErrorMessage(
        'pull model manifest: Get "https://registry.ollama.ai/v2/library/qwen3/manifests/0.6b": proxyconnect tcp: dial tcp: lookup nonexistent.invalid on 127.0.0.53:53: no such host',
      ),
    ).toBe(true);
    // 다운로드 도중 연결을 끊고 재시도가 모두 실패했을 때의 error 줄이다(서명 URL은 줄였다).
    expect(
      isNetworkErrorMessage(
        'max retries exceeded: Get "https://example.r2.cloudflarestorage.com/ollama/docker/registry/v2/blobs/sha256/74/74701a8c35f6/data?X-Amz-Algorithm=AWS4-HMAC-SHA256": proxyconnect tcp: dial tcp 127.0.0.1:18080: connect: connection refused',
      ),
    ).toBe(true);
  });

  it.each([
    'Get "https://registry.ollama.ai/v2/": dial tcp: lookup registry.ollama.ai: no such host',
    'Get "https://registry.ollama.ai/v2/": dial tcp 104.21.75.227:443: connect: network is unreachable',
    'Get "https://registry.ollama.ai/v2/": dial tcp 104.21.75.227:443: connect: no route to host',
    'Get "https://registry.ollama.ai/v2/": dial tcp 104.21.75.227:443: i/o timeout',
    'Get "https://registry.ollama.ai/v2/": net/http: TLS handshake timeout',
    'Get "https://registry.ollama.ai/v2/": read tcp 10.0.0.2:51234->104.21.75.227:443: read: connection reset by peer',
    'Get "https://registry.ollama.ai/v2/": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
    'Get "https://registry.ollama.ai/v2/": dial tcp: lookup registry.ollama.ai on 127.0.0.53:53: server misbehaving',
    'Get "https://registry.ollama.ai/v2/": dial tcp: lookup registry.ollama.ai: Temporary failure in name resolution',
    'Get "https://registry.ollama.ai/v2/": connect: connection timed out',
    'net/http: request canceled (Client.Timeout exceeded while reading body)',
    'write tcp 10.0.0.2:51234->104.21.75.227:443: write: broken pipe',
    'DIAL TCP 1.2.3.4:443: CONNECT: CONNECTION REFUSED',
  ])('네트워크 오류로 판정한다: %s', (message) => {
    expect(isNetworkErrorMessage(message)).toBe(true);
  });

  it.each([
    'pull model manifest: file does not exist',
    'pull model manifest: 401: access denied',
    'invalid model name',
    'digest mismatch, file must be downloaded again: want sha256:aaa, got sha256:bbb',
    'write /home/user/.ollama/models/blobs/sha256-aaa-partial: no space left on device',
    'unsupported model format',
    'timeout',
    'connection',
    'context canceled',
    '',
  ])('네트워크 오류로 보지 않는다: %s', (message) => {
    expect(isNetworkErrorMessage(message)).toBe(false);
  });
});

describe('PullManager 스트림 error 줄 분류', () => {
  function errorLine(message: string): string {
    return `${JSON.stringify({ error: message })}\n`;
  }

  async function pullWithErrorLine(message: string): Promise<PullError> {
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([PULLING_MANIFEST_LINE, errorLine(message)]),
    });
    const handle = manager.startPull('qwen3:0.6b');
    const error = await capturePullError(handle.completion);
    expect(manager.hasActiveJobs()).toBe(false);
    return error;
  }

  it('Ollama가 레지스트리에 닿지 못한 error 줄은 NETWORK_UNAVAILABLE이고 원문 메시지를 남긴다', async () => {
    const message =
      'pull model manifest: Get "https://registry.ollama.ai/v2/library/qwen3/manifests/0.6b": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused';

    const error = await pullWithErrorLine(message);

    expect(error.code).toBe('NETWORK_UNAVAILABLE');
    expect(error.message).toBe(message);
  });

  it('다운로드 도중 재시도 한도를 넘긴 error 줄도 원인이 네트워크면 NETWORK_UNAVAILABLE이다', async () => {
    const error = await pullWithErrorLine(
      'max retries exceeded: Get "https://example.r2.cloudflarestorage.com/ollama/data": dial tcp 127.0.0.1:18080: connect: connection refused',
    );

    expect(error.code).toBe('NETWORK_UNAVAILABLE');
  });

  it('DNS 실패 error 줄도 NETWORK_UNAVAILABLE이다', async () => {
    const error = await pullWithErrorLine(
      'pull model manifest: Get "https://registry.ollama.ai/v2/library/qwen3/manifests/0.6b": dial tcp: lookup registry.ollama.ai: no such host',
    );

    expect(error.code).toBe('NETWORK_UNAVAILABLE');
  });

  it('없는 태그의 error 줄은 INTERNAL_ERROR이고 Ollama 원문 메시지를 그대로 남긴다', async () => {
    const message = 'pull model manifest: file does not exist';

    const error = await pullWithErrorLine(message);

    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message).toBe(message);
  });

  it('빈 error 문자열은 기본 문구의 INTERNAL_ERROR이다', async () => {
    const error = await pullWithErrorLine('   ');

    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message.trim().length).toBeGreaterThan(0);
  });
});

describe('PullManager 줄 세우기·끝 이벤트·URL 쿼리 제거', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SUCCESS = '{"status":"success"}\n';

  it('다른 태그는 거절하지 않고 앞 작업이 끝난 뒤에 시작한다', async () => {
    const first = createControlledStream();
    const started: string[] = [];
    const ids = ['job-a', 'job-b'];
    const manager = new PullManager({
      streamFactory: async (tag) => {
        started.push(tag);
        return tag === 'a:1' ? first.iterable : fromChunks([SUCCESS]);
      },
      generateJobId: () => ids.shift() ?? 'extra',
    });

    const a = manager.startPull('a:1');
    const b = manager.startPull('b:1');
    await Promise.resolve();
    await Promise.resolve();

    expect(started).toEqual(['a:1']);
    expect(manager.getActiveJobIds()).toEqual(['job-a', 'job-b']);

    first.push(SUCCESS);
    first.end();
    expect((await a.completion).status).toBe('completed');
    expect((await b.completion).status).toBe('completed');
    expect(started).toEqual(['a:1', 'b:1']);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('줄 서 있는 작업을 취소하면 앞 작업을 기다리지 않고 cancelled로 끝나며 시작하지 않는다', async () => {
    const first = createControlledStream();
    const started: string[] = [];
    const events: PullProgressEvent[] = [];
    const ids = ['job-a', 'job-b'];
    const manager = new PullManager({
      streamFactory: async (tag) => {
        started.push(tag);
        return first.iterable;
      },
      generateJobId: () => ids.shift() ?? 'extra',
    });

    const a = manager.startPull('a:1');
    const b = manager.startPull('b:1', (event) => events.push(event));

    expect(manager.cancel('job-b')).toBe(true);
    expect(await b.completion).toEqual({
      status: 'cancelled',
      jobId: 'job-b',
      ollamaTag: 'b:1',
    });
    expect(events).toEqual([
      { jobId: 'job-b', ollamaTag: 'b:1', status: 'cancelled' },
    ]);
    expect(started).toEqual(['a:1']);

    first.push(SUCCESS);
    first.end();
    expect((await a.completion).status).toBe('completed');
  });

  it('앞 작업이 실패해도 줄 선 다음 작업은 이어서 받는다', async () => {
    const ids = ['job-a', 'job-b'];
    const manager = new PullManager({
      streamFactory: async (tag) =>
        fromChunks(
          tag === 'a:1'
            ? ['{"error":"pull model manifest: file does not exist"}\n']
            : [SUCCESS],
        ),
      generateJobId: () => ids.shift() ?? 'extra',
    });

    const a = manager.startPull('a:1');
    const b = manager.startPull('b:1');
    const aError = capturePullError(a.completion);

    expect((await aError).code).toBe('INTERNAL_ERROR');
    expect((await b.completion).status).toBe('completed');
  });

  it('같은 태그(대소문자·:latest 무시)를 다시 요청하면 기존 jobId를 돌려준다', async () => {
    const controlled = createControlledStream();
    let calls = 0;
    const manager = new PullManager({
      streamFactory: async () => {
        calls += 1;
        return controlled.iterable;
      },
    });

    const first = manager.startPull('Qwen3');
    const second = manager.startPull('qwen3:LATEST');

    expect(second.jobId).toBe(first.jobId);
    expect(second.completion).toBe(first.completion);
    expect(manager.getActiveJobIds()).toHaveLength(1);

    controlled.push(SUCCESS);
    controlled.end();
    await first.completion;
    expect(calls).toBe(1);

    // 끝난 뒤에는 새 작업이다.
    const third = manager.startPull('qwen3');
    expect(third.jobId).not.toBe(first.jobId);
    third.completion.catch(() => {});
    manager.cancel(third.jobId);
  });

  it('isPulling은 줄 서 있거나 받는 중이거나 후처리 중인 태그를 대소문자·:latest 무시로 알려 준다', async () => {
    const first = createControlledStream();
    let hookStarted = false;
    let releaseHook = () => {};
    const manager = new PullManager({
      streamFactory: async (tag) =>
        tag === 'a:1' ? first.iterable : fromChunks([SUCCESS]),
    });
    manager.setCompletedHook(
      (info) =>
        new Promise<void>((resolve) => {
          if (info.ollamaTag !== 'a:1') {
            resolve();
            return;
          }
          hookStarted = true;
          releaseHook = resolve;
        }),
    );

    const a = manager.startPull('a:1');
    const b = manager.startPull('Qwen3');

    expect(manager.isPulling('A:1')).toBe(true);
    // b는 a 뒤에 줄 서 있다
    expect(manager.isPulling('qwen3:latest')).toBe(true);
    expect(manager.isPulling('c:1')).toBe(false);

    first.push(SUCCESS);
    first.end();
    // 받기는 끝났지만 후처리(스캔)가 남아 있으면 아직 받는 중으로 본다
    await vi.waitFor(() => expect(hookStarted).toBe(true));
    expect(manager.isPulling('a:1')).toBe(true);

    releaseHook();
    await a.completion;
    await b.completion;
    expect(manager.isPulling('a:1')).toBe(false);
    expect(manager.isPulling('qwen3')).toBe(false);
  });

  it('모르는 jobId 취소는 false를 돌려주고 아무것도 하지 않는다', () => {
    const manager = new PullManager({
      streamFactory: async () => fromChunks([SUCCESS]),
    });

    expect(manager.cancel('없는-작업')).toBe(false);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('실패하면 failed 이벤트를 code와 함께 한 번 더 보낸다', async () => {
    const events: PullProgressEvent[] = [];
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([
          '{"error":"pull model manifest: dial tcp: lookup registry.ollama.ai: no such host"}\n',
        ]),
    });

    const handle = manager.startPull('qwen3:8b', (event) => events.push(event));
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('NETWORK_UNAVAILABLE');
    expect(events).toEqual([
      {
        jobId: handle.jobId,
        ollamaTag: 'qwen3:8b',
        status: 'failed',
        code: 'NETWORK_UNAVAILABLE',
      },
    ]);
  });

  it('정상 완료는 Ollama의 success 줄만 보내고 끝 이벤트를 따로 더하지 않는다', async () => {
    const events: PullProgressEvent[] = [];
    const manager = new PullManager({
      streamFactory: async () => fromChunks([SUCCESS]),
    });

    const handle = manager.startPull('qwen3:8b', (event) => events.push(event));
    await handle.completion;

    expect(events.map((e) => e.status)).toEqual(['success']);
  });

  it('끝 이벤트 콜백이 던져도 작업 결과는 그대로다', async () => {
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks(['{"status":"pulling manifest"}\n']),
    });
    const handle = manager.startPull('a:1', (event) => {
      if (event.status === 'pulling manifest') manager.cancel(event.jobId);
      if (event.status === 'cancelled') throw new Error('콜백 오류');
    });

    expect((await handle.completion).status).toBe('cancelled');
  });

  it('네트워크 오류 문구의 서명된 다운로드 URL에서 쿼리를 잘라낸다', async () => {
    const signed =
      'max retries exceeded: Get "https://abc.r2.cloudflarestorage.com/ollama/blobs/sha256-1?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=SECRET&X-Amz-Signature=deadbeef": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused';
    const events: PullProgressEvent[] = [];
    const manager = new PullManager({
      streamFactory: async () =>
        fromChunks([JSON.stringify({ error: signed }) + '\n']),
    });

    const handle = manager.startPull('qwen3:8b', (event) => events.push(event));
    const error = await capturePullError(handle.completion);

    expect(error.code).toBe('NETWORK_UNAVAILABLE');
    expect(error.message).toContain(
      'https://abc.r2.cloudflarestorage.com/ollama/blobs/sha256-1',
    );
    expect(error.message).not.toContain('X-Amz');
    expect(error.message).not.toContain('SECRET');
    expect(JSON.stringify(events)).not.toContain('X-Amz');
  });

  it('stripUrlQueries는 URL이 없는 문구와 쿼리 없는 URL은 그대로 둔다', () => {
    expect(stripUrlQueries('file does not exist')).toBe('file does not exist');
    expect(stripUrlQueries('Get "https://a.b/c": boom')).toBe(
      'Get "https://a.b/c": boom',
    );
    expect(stripUrlQueries('Get https://a.b/c?x=1 failed')).toBe(
      'Get https://a.b/c failed',
    );
  });

  it('받기가 성공하면 후처리를 기다린 뒤 completion이 끝나고 세션 id를 넘긴다', async () => {
    const calls: unknown[] = [];
    let hookFinished = false;
    const manager = new PullManager({
      streamFactory: async () => fromChunks([SUCCESS]),
    });
    manager.setCompletedHook(async (info) => {
      calls.push(info);
      await new Promise((resolve) => setTimeout(resolve, 5));
      hookFinished = true;
    });

    const handle = manager.startPull('qwen3:8b', undefined, { sessionId: 7 });
    await handle.completion;

    expect(calls).toEqual([{ ollamaTag: 'qwen3:8b', sessionId: 7 }]);
    expect(hookFinished).toBe(true);
  });

  it('후처리가 실패해도 받기는 성공으로 끝나고, 취소·실패에서는 후처리를 부르지 않는다', async () => {
    let hookCalls = 0;
    const manager = new PullManager({
      streamFactory: async (tag) =>
        fromChunks(tag === 'bad:1' ? ['{"error":"x"}\n'] : [SUCCESS]),
    });
    manager.setCompletedHook(async () => {
      hookCalls += 1;
      throw new Error('스캔 실패');
    });

    expect((await manager.startPull('ok:1').completion).status).toBe(
      'completed',
    );
    expect(hookCalls).toBe(1);

    await capturePullError(manager.startPull('bad:1').completion);
    expect(hookCalls).toBe(1);
  });
});

describe('PullManager 백그라운드 받기 지원(명세 F4-4)', () => {
  // 태그마다 따로 끝낼 수 있는 스트림을 준다.
  function createManager() {
    const streams = new Map<string, ControlledStream>();
    let nextId = 0;
    const manager = new PullManager({
      streamFactory: async (tag) => {
        const stream = createControlledStream();
        streams.set(tag, stream);
        return stream.iterable;
      },
      generateJobId: () => `job-${++nextId}`,
    });
    const finish = async (tag: string): Promise<void> => {
      await vi.waitFor(() => expect(streams.has(tag)).toBe(true));
      const stream = streams.get(tag);
      stream?.push('{"status":"success"}\n');
      stream?.end();
    };
    return { manager, streams, finish };
  }

  it('활성 작업이 없으면 whenIdle은 바로 resolve된다', async () => {
    const { manager } = createManager();
    await expect(manager.whenIdle()).resolves.toBeUndefined();
  });

  it('whenIdle은 줄 서 있던 작업까지 모두 끝난 뒤에 resolve된다', async () => {
    const { manager, finish } = createManager();
    const first = manager.startPull('a:1b');
    const second = manager.startPull('b:1b');
    let idle = false;
    const idlePromise = manager.whenIdle().then(() => {
      idle = true;
    });

    await finish('a:1b');
    await first.completion;
    await Promise.resolve();
    expect(idle).toBe(false);

    await finish('b:1b');
    await second.completion;
    await idlePromise;
    expect(idle).toBe(true);
    expect(manager.hasActiveJobs()).toBe(false);
  });

  it('cancelAll은 받는 중인 작업과 줄 선 작업을 모두 취소하고 개수를 돌려준다', async () => {
    const { manager, streams } = createManager();
    const first = manager.startPull('a:1b');
    const second = manager.startPull('b:1b');
    await vi.waitFor(() => expect(streams.has('a:1b')).toBe(true));

    expect(manager.cancelAll()).toBe(2);

    await expect(first.completion).resolves.toMatchObject({
      status: 'cancelled',
    });
    await expect(second.completion).resolves.toMatchObject({
      status: 'cancelled',
    });
    // 줄 서 있던 작업은 스트림을 열지 않고 끝난다
    expect(streams.has('b:1b')).toBe(false);
    await manager.whenIdle();
    expect(manager.cancelAll()).toBe(0);
  });

  it('끝난 작업마다 성공·취소·실패를 settled 리스너로 알린다', async () => {
    const { manager, streams, finish } = createManager();
    const settled: PullSettledInfo[] = [];
    manager.setSettledListener((info) => settled.push(info));

    const ok = manager.startPull('a:1b');
    await finish('a:1b');
    await ok.completion;

    const cancelled = manager.startPull('b:1b');
    manager.cancel(cancelled.jobId);
    await cancelled.completion;

    const failed = manager.startPull('c:1b');
    await vi.waitFor(() => expect(streams.has('c:1b')).toBe(true));
    streams
      .get('c:1b')
      ?.push('{"error":"pull model manifest: file does not exist"}\n');
    await expect(failed.completion).rejects.toBeInstanceOf(PullError);

    expect(settled).toEqual([
      { jobId: 'job-1', ollamaTag: 'a:1b', status: 'completed' },
      { jobId: 'job-2', ollamaTag: 'b:1b', status: 'cancelled' },
      {
        jobId: 'job-3',
        ollamaTag: 'c:1b',
        status: 'failed',
        code: 'INTERNAL_ERROR',
      },
    ]);
  });

  it('성공 알림은 후처리(스캔)가 끝난 뒤에 보낸다', async () => {
    const { manager, finish } = createManager();
    const order: string[] = [];
    manager.setCompletedHook(async () => {
      order.push('hook');
    });
    manager.setSettledListener(() => order.push('settled'));

    const handle = manager.startPull('a:1b');
    await finish('a:1b');
    await handle.completion;

    expect(order).toEqual(['hook', 'settled']);
  });

  it('settled 리스너가 오류를 던져도 받기 결과와 whenIdle은 그대로다', async () => {
    const { manager, finish } = createManager();
    manager.setSettledListener(() => {
      throw new Error('알림 실패');
    });

    const handle = manager.startPull('a:1b');
    await finish('a:1b');

    await expect(handle.completion).resolves.toMatchObject({
      status: 'completed',
    });
    await expect(manager.whenIdle()).resolves.toBeUndefined();
  });
});
