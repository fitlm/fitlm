import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PULL_IDLE_TIMEOUT_MS,
  PullError,
  PullManager,
  parseNdjsonStream,
  type PullNdjsonChunk,
  type PullProgressEvent,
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
    expect(events).toHaveLength(1);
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
