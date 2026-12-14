import { access } from 'node:fs/promises';
import path from 'node:path';

export const OLLAMA_BASE_URL = 'http://localhost:11434';
export const OLLAMA_TIMEOUT_MS = 30_000;
// 모델을 메모리에 올리는 동안은 첫 응답이 오지 않는다. Windows에서 CUDA를 처음 쓰면 1.7B 모델도
// 30초를 넘겼고(2026-12-06 실측 32초), 큰 모델을 느린 디스크에서 읽으면 더 걸리므로 따로 넉넉히 잡는다.
export const OLLAMA_LOAD_TIMEOUT_MS = 180_000;
export const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';

export type OllamaErrorCode = 'OLLAMA_UNAVAILABLE' | 'OLLAMA_TIMEOUT';

export class OllamaError extends Error {
  readonly code: OllamaErrorCode;

  constructor(code: OllamaErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OllamaError';
    this.code = code;
  }
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type OllamaClientOptions = {
  baseUrl?: string;
  timeoutMs?: number;
  // 첫 응답(모델 로딩 포함)까지 기다리는 시간. 기본값은 OLLAMA_LOAD_TIMEOUT_MS
  loadTimeoutMs?: number;
  fetch?: FetchFn;
};

export type OllamaGenerateRequest = {
  model: string;
  prompt: string;
  signal?: AbortSignal;
};

export type OllamaLoadRequest = {
  model: string;
  signal?: AbortSignal;
};

export type OllamaGenerateResult = {
  response: string;
  // 생성 토큰 수와 생성 시간(나노초). 응답에 없으면 null.
  evalCount: number | null;
  evalDurationNs: number | null;
  // 마지막 줄의 done_reason(stop, length 등). 없으면 null.
  doneReason: string | null;
};

export type OllamaModelInfo = {
  name: string;
  sizeBytes: number | null;
  digest: string | null;
  quantization: string | null;
};

// /api/ps. 지금 메모리에 올라간 모델(F6-2)
export type OllamaRunningModel = {
  name: string;
  sizeBytes: number | null;
  // GPU 메모리에 올라간 부분. 나머지는 CPU(RAM)에서 돈다
  sizeVramBytes: number | null;
  // 이 시각에 자동으로 내려간다(ISO 문자열)
  expiresAt: string | null;
};

// /api/show. 모델 카드(F1-11)와 실행 설정 상한(F4-6)에 쓰는 로컬 정보
export type OllamaShowResult = {
  parameterSize: string | null;
  quantization: string | null;
  template: string | null;
  // Modelfile PARAMETER 줄 원문("stop \"<|im_end|>\"\ntemperature 0.6")
  parameters: string | null;
  // 모델이 학습한 최대 문맥 길이(model_info의 {general.architecture}.context_length). 없으면 null
  contextLength: number | null;
};

export type OllamaGenerateStreamRequest = OllamaGenerateRequest & {
  onChunk: (text: string) => void;
};

export type OllamaChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

// /api/chat options에 그대로 넣는 값. 키는 Ollama 이름(num_ctx 등)이다.
export type OllamaChatOptions = Record<string, number | string>;

export type OllamaChatStreamRequest = {
  model: string;
  messages: OllamaChatMessage[];
  options?: OllamaChatOptions;
  signal?: AbortSignal;
  onChunk: (text: string) => void;
};

export type OllamaChatResult = {
  content: string;
  // 마지막 줄의 done_reason(stop, length 등). 없으면 null.
  doneReason: string | null;
  // 토큰 수와 시간(나노초). 응답에 없으면 null.
  promptEvalCount: number | null;
  evalCount: number | null;
  evalDurationNs: number | null;
  loadDurationNs: number | null;
};

export type OllamaPullStreamRequest = {
  model: string;
  signal?: AbortSignal;
};

export type OllamaClient = {
  getVersion: () => Promise<string>;
  listModels: () => Promise<OllamaModelInfo[]>;
  listRunning: () => Promise<OllamaRunningModel[]>;
  // 모델 정보(F1-11). Ollama에 없는 모델(404)이면 null.
  showModel: (model: string) => Promise<OllamaShowResult | null>;
  // 메모리에서 내린다(F6-2). 올라가 있지 않거나 없는 모델이어도 성공이다.
  unload: (model: string) => Promise<void>;
  // 모델을 지운다(F4-5). 지웠으면 true, Ollama에 없는 모델(404)이면 false.
  // Ollama는 메모리에 올라간 모델도 지우므로 사용 중인지는 호출자가 먼저 확인한다.
  deleteModel: (model: string) => Promise<boolean>;
  // 로컬 Ollama에 이 blob(레이어)이 있는지(F4-3 받을 크기). digest는 16진수 64자.
  // 있으면 true, 없으면(404) false. 그 밖의 응답이나 연결 실패는 던진다.
  hasBlob: (digest: string) => Promise<boolean>;
  // 생성 없이 메모리에 올린다. 제한 시간은 loadTimeoutMs. 측정 전에 로딩 시간을 빼려고 쓴다(F1-6).
  loadModel: (request: OllamaLoadRequest) => Promise<void>;
  // 전체 응답이 timeoutMs 안에 와야 한다. 모델이 올라가 있지 않으면 loadModel을 먼저 부른다.
  generate: (request: OllamaGenerateRequest) => Promise<OllamaGenerateResult>;
  // 첫 응답은 loadTimeoutMs, 그 뒤 토큰 사이 무응답은 timeoutMs를 넘으면 OLLAMA_TIMEOUT.
  // 전체 생성 시간에는 제한이 없다.
  generateStream: (
    request: OllamaGenerateStreamRequest,
  ) => Promise<OllamaGenerateResult>;
  // 해결 대화(F5-4). 무응답 제한은 generateStream과 같다.
  chatStream: (request: OllamaChatStreamRequest) => Promise<OllamaChatResult>;
  // 핸드셰이크만 timeoutMs로 제한하고, 이후 본문 스트림은 호출자가 제어한다.
  pullStream: (
    request: OllamaPullStreamRequest,
  ) => Promise<AsyncIterable<Uint8Array>>;
};

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// model_info 키는 아키텍처 이름이 앞에 붙는다("llama.context_length").
function readContextLength(modelInfo: unknown): number | null {
  if (!isRecord(modelInfo)) return null;
  const arch = stringOrNull(modelInfo['general.architecture']);
  if (!arch) return null;
  const value = modelInfo[`${arch}.context_length`];
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

async function* streamResponseBody(
  body: NonNullable<Response['body']>,
  pathname: string,
  signal?: AbortSignal,
): AsyncIterable<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  let onAbort: (() => void) | undefined;
  const abortPromise = signal
    ? new Promise<never>((_resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : null;
  // Promise.race에서 한쪽이 탈락해도 미처리 거부가 남지 않도록 막는다.
  abortPromise?.catch(() => {});

  try {
    for (;;) {
      if (signal?.aborted) {
        throw signal.reason;
      }
      let readResult: Awaited<ReturnType<typeof reader.read>>;
      try {
        const readPromise = reader.read();
        readPromise.catch(() => {});
        readResult = abortPromise
          ? await Promise.race([readPromise, abortPromise])
          : await readPromise;
      } catch (e) {
        if (signal?.aborted) {
          throw signal.reason;
        }
        throw new OllamaError(
          'OLLAMA_UNAVAILABLE',
          `${pathname} 스트림 읽기 실패`,
          { cause: e },
        );
      }
      if (signal?.aborted) {
        throw signal.reason;
      }
      if (readResult.done) {
        finished = true;
        break;
      }
      if (readResult.value) {
        yield readResult.value;
      }
    }
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
    if (!finished) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
}

export function createOllamaClient(
  options: OllamaClientOptions = {},
): OllamaClient {
  const baseUrl = options.baseUrl ?? OLLAMA_BASE_URL;
  const timeoutMs = options.timeoutMs ?? OLLAMA_TIMEOUT_MS;
  const loadTimeoutMs = options.loadTimeoutMs ?? OLLAMA_LOAD_TIMEOUT_MS;
  const fetchFn = options.fetch ?? fetch;

  async function requestJson(
    pathname: string,
    init: { body?: unknown; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(init.timeoutMs ?? timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(`${baseUrl}${pathname}`, {
        method: init.body === undefined ? 'GET' : 'POST',
        headers:
          init.body === undefined
            ? undefined
            : { 'content-type': 'application/json' },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: init.signal ? AbortSignal.any([timeout, init.signal]) : timeout,
      });
    } catch (e) {
      // 호출한 쪽이 취소한 것은 Ollama 오류가 아니므로 그대로 던진다.
      if (init.signal?.aborted) throw init.signal.reason;
      if (e instanceof Error && e.name === 'TimeoutError') {
        throw new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
          cause: e,
        });
      }
      throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
        cause: e,
      });
    }
    if (!res.ok) {
      throw new OllamaError(
        'OLLAMA_UNAVAILABLE',
        `${pathname} HTTP ${res.status}`,
      );
    }
    try {
      return await res.json();
    } catch (e) {
      throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} JSON 아님`, {
        cause: e,
      });
    }
  }

  // NDJSON 스트림을 POST로 받아 줄마다 onRecord를 부르고, done 줄을 돌려준다.
  // 첫 응답 전에는 모델 로딩 시간이 섞이므로 loadTimeoutMs, 그 뒤 토큰 사이 무응답은 timeoutMs를
  // 넘으면 OLLAMA_TIMEOUT. 호출자가 취소하면 취소 사유를 그대로 던진다.
  async function postStream(
    pathname: string,
    body: unknown,
    signal: AbortSignal | undefined,
    onRecord: (record: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> {
    const idle = new AbortController();
    const armIdleTimer = (ms: number) =>
      setTimeout(
        () => idle.abort(new DOMException('토큰 무응답', 'TimeoutError')),
        ms,
      );
    let timer = armIdleTimer(loadTimeoutMs);
    const combined = signal
      ? AbortSignal.any([idle.signal, signal])
      : idle.signal;

    const toError = (e: unknown): unknown => {
      if (e instanceof OllamaError) return e;
      if (signal?.aborted) return signal.reason;
      if (idle.signal.aborted) {
        return new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
          cause: e,
        });
      }
      return new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
        cause: e,
      });
    };

    // 클로저 안에서 바꾸는 값이라 객체에 담아 타입 좁힘이 풀리게 한다.
    const state: { final: Record<string, unknown> | null } = { final: null };
    const handleLine = (line: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} JSON 아님`, {
          cause: e,
        });
      }
      if (!isRecord(parsed)) {
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 형식 다름`);
      }
      if (typeof parsed.error === 'string') {
        throw new OllamaError('OLLAMA_UNAVAILABLE', parsed.error);
      }
      onRecord(parsed);
      if (parsed.done === true) state.final = parsed;
    };

    try {
      const res = await fetchFn(`${baseUrl}${pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: combined,
      });
      if (!res.ok || !res.body) {
        throw new OllamaError(
          'OLLAMA_UNAVAILABLE',
          `${pathname} HTTP ${res.status}`,
        );
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(timer);
        timer = armIdleTimer(timeoutMs);
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) handleLine(line);
          newline = buffer.indexOf('\n');
        }
      }
      const rest = (buffer + decoder.decode()).trim();
      if (rest) handleLine(rest);
    } catch (e) {
      throw toError(e);
    } finally {
      clearTimeout(timer);
    }

    if (!state.final) {
      throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 스트림 중단`);
    }
    return state.final;
  }

  return {
    async getVersion() {
      const body = await requestJson('/api/version');
      if (
        typeof body === 'object' &&
        body !== null &&
        'version' in body &&
        typeof body.version === 'string'
      ) {
        return body.version;
      }
      // 11434 포트에 Ollama가 아닌 다른 프로그램이 떠 있는 경우다.
      throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/version 형식 다름');
    },

    async listModels() {
      const body = await requestJson('/api/tags');
      if (!isRecord(body) || !Array.isArray(body.models)) {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/tags 형식 다름');
      }
      return body.models.flatMap((m): OllamaModelInfo[] => {
        if (!isRecord(m) || typeof m.name !== 'string') return [];
        const details = isRecord(m.details) ? m.details : {};
        return [
          {
            name: m.name,
            sizeBytes: numberOrNull(m.size),
            digest: stringOrNull(m.digest),
            quantization: stringOrNull(details.quantization_level),
          },
        ];
      });
    },

    async listRunning() {
      const body = await requestJson('/api/ps');
      if (!isRecord(body) || !Array.isArray(body.models)) {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/ps 형식 다름');
      }
      return body.models.flatMap((m): OllamaRunningModel[] => {
        if (!isRecord(m) || typeof m.name !== 'string') return [];
        return [
          {
            name: m.name,
            sizeBytes: numberOrNull(m.size),
            sizeVramBytes: numberOrNull(m.size_vram),
            expiresAt: stringOrNull(m.expires_at),
          },
        ];
      });
    },

    async unload(model) {
      const pathname = '/api/generate';
      let res: Response;
      try {
        res = await fetchFn(`${baseUrl}${pathname}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // prompt 없이 keep_alive 0을 보내면 생성하지 않고 바로 내린다
          body: JSON.stringify({ model, keep_alive: 0 }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (e instanceof Error && e.name === 'TimeoutError') {
          throw new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
            cause: e,
          });
        }
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
          cause: e,
        });
      }
      // 설치되지 않은 모델(404)은 메모리에도 없으므로 내릴 것이 없다
      if (!res.ok && res.status !== 404) {
        throw new OllamaError(
          'OLLAMA_UNAVAILABLE',
          `${pathname} HTTP ${res.status}`,
        );
      }
    },

    async showModel(model) {
      const pathname = '/api/show';
      let res: Response;
      try {
        res = await fetchFn(`${baseUrl}${pathname}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (e instanceof Error && e.name === 'TimeoutError') {
          throw new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
            cause: e,
          });
        }
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
          cause: e,
        });
      }
      // 목록을 읽은 뒤 지워진 모델은 404다. 연결 오류와 나눠 돌려준다(deleteModel과 같음).
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new OllamaError(
          'OLLAMA_UNAVAILABLE',
          `${pathname} HTTP ${res.status}`,
        );
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch (e) {
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} JSON 아님`, {
          cause: e,
        });
      }
      if (!isRecord(body) || Array.isArray(body)) {
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 형식 다름`);
      }
      const details = isRecord(body.details) ? body.details : {};
      return {
        parameterSize: stringOrNull(details.parameter_size),
        quantization: stringOrNull(details.quantization_level),
        template: stringOrNull(body.template),
        parameters: stringOrNull(body.parameters),
        contextLength: readContextLength(body.model_info),
      };
    },

    async deleteModel(model) {
      const pathname = '/api/delete';
      let res: Response;
      try {
        res = await fetchFn(`${baseUrl}${pathname}`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (e instanceof Error && e.name === 'TimeoutError') {
          throw new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
            cause: e,
          });
        }
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
          cause: e,
        });
      }
      // 없는 태그는 404 {"error":"model '<tag>' not found"}다. 호출자가 목록을 확인한 뒤
      // 지우는 사이에 사라진 경우라 연결 오류와 나눠 돌려준다.
      if (res.status === 404) return false;
      if (!res.ok) {
        throw new OllamaError(
          'OLLAMA_UNAVAILABLE',
          `${pathname} HTTP ${res.status}`,
        );
      }
      return true;
    },

    async hasBlob(digest) {
      // 공식 API "Check if a Blob Exists". pull도 레이어마다 이 blob이 있으면 받지 않는다.
      const pathname = '/api/blobs';
      let res: Response;
      try {
        res = await fetchFn(
          `${baseUrl}${pathname}/sha256:${encodeURIComponent(digest)}`,
          { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) },
        );
      } catch (e) {
        if (e instanceof Error && e.name === 'TimeoutError') {
          throw new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
            cause: e,
          });
        }
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
          cause: e,
        });
      }
      if (res.status === 200) return true;
      if (res.status === 404) return false;
      // 400(형식 오류)·500 등. 있는지 모르는 것을 없다고 하지 않는다
      throw new OllamaError(
        'OLLAMA_UNAVAILABLE',
        `${pathname} HTTP ${res.status}`,
      );
    },

    async generateStream({ model, prompt, signal, onChunk }) {
      let text = '';
      const last = await postStream(
        '/api/generate',
        { model, prompt, stream: true },
        signal,
        (record) => {
          if (typeof record.response === 'string' && record.response) {
            text += record.response;
            onChunk(record.response);
          }
        },
      );
      return {
        response: text,
        evalCount: numberOrNull(last.eval_count),
        evalDurationNs: numberOrNull(last.eval_duration),
        doneReason: stringOrNull(last.done_reason),
      };
    },

    async chatStream({
      model,
      messages,
      options: chatOptions,
      signal,
      onChunk,
    }) {
      let content = '';
      const last = await postStream(
        '/api/chat',
        {
          model,
          messages,
          stream: true,
          ...(chatOptions ? { options: chatOptions } : {}),
        },
        signal,
        (record) => {
          // 생각(thinking) 조각은 답이 아니므로 content만 모은다
          const message = record.message;
          if (
            isRecord(message) &&
            typeof message.content === 'string' &&
            message.content
          ) {
            content += message.content;
            onChunk(message.content);
          }
        },
      );
      return {
        content,
        doneReason: stringOrNull(last.done_reason),
        promptEvalCount: numberOrNull(last.prompt_eval_count),
        evalCount: numberOrNull(last.eval_count),
        evalDurationNs: numberOrNull(last.eval_duration),
        loadDurationNs: numberOrNull(last.load_duration),
      };
    },

    async loadModel({ model, signal }) {
      // prompt 없이 보내면 Ollama는 생성하지 않고 모델을 올린 뒤 done_reason "load"로 답한다
      await requestJson('/api/generate', {
        body: { model },
        signal,
        timeoutMs: loadTimeoutMs,
      });
    },

    async generate({ model, prompt, signal }) {
      const body = await requestJson('/api/generate', {
        // temperature 0으로 같은 모델·문항이면 같은 답이 나오게 해 실행 간 비교를 가능하게 한다.
        body: { model, prompt, stream: false, options: { temperature: 0 } },
        signal,
      });
      if (!isRecord(body) || typeof body.response !== 'string') {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/generate 형식 다름');
      }
      return {
        response: body.response,
        evalCount: numberOrNull(body.eval_count),
        evalDurationNs: numberOrNull(body.eval_duration),
        doneReason: stringOrNull(body.done_reason),
      };
    },

    async pullStream({ model, signal }) {
      const pathname = '/api/pull';
      if (signal?.aborted) {
        throw signal.reason;
      }

      // AbortSignal.timeout을 직접 넘기면 응답 본문 스트림 전체에 제한 시간이 걸려
      // 대용량 모델 pull이 중단되므로 핸드셰이크 구간만 타이머로 감시한다.
      const handshake = new AbortController();
      const timer = setTimeout(
        () =>
          handshake.abort(new DOMException('pull 연결 무응답', 'TimeoutError')),
        timeoutMs,
      );
      const combined = signal
        ? AbortSignal.any([handshake.signal, signal])
        : handshake.signal;

      let res: Response;
      try {
        res = await fetchFn(`${baseUrl}${pathname}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, stream: true }),
          signal: combined,
        });
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        if (handshake.signal.aborted) {
          throw new OllamaError('OLLAMA_TIMEOUT', `${pathname} 응답 없음`, {
            cause: e,
          });
        }
        throw new OllamaError('OLLAMA_UNAVAILABLE', `${pathname} 연결 실패`, {
          cause: e,
        });
      } finally {
        clearTimeout(timer);
      }

      if (signal?.aborted) {
        await res.body?.cancel().catch(() => {});
        throw signal.reason;
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw new OllamaError(
          'OLLAMA_UNAVAILABLE',
          `${pathname} HTTP ${res.status}`,
        );
      }

      return streamResponseBody(res.body, pathname, signal);
    },
  };
}

export type FindExecutableOptions = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (filePath: string) => Promise<boolean>;
};

async function defaultExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

// 패키징된 macOS 앱은 셸의 PATH를 물려받지 못하므로 PATH 외에
// OS별 기본 설치 위치도 함께 확인한다.
export function ollamaExecutableCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string[] {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const exe = platform === 'win32' ? 'ollama.exe' : 'ollama';
  const pathVar = env.PATH ?? env.Path ?? '';
  const fromPath = pathVar
    .split(p.delimiter)
    .filter((dir) => dir.length > 0)
    .map((dir) => p.join(dir, exe));

  const defaults: string[] = [];
  switch (platform) {
    case 'win32':
      // 공식 설치 프로그램은 사용자 단위로 %LOCALAPPDATA%\Programs\Ollama에 설치한다.
      if (env.LOCALAPPDATA) {
        defaults.push(p.join(env.LOCALAPPDATA, 'Programs', 'Ollama', exe));
      }
      break;
    case 'darwin':
      defaults.push(
        '/Applications/Ollama.app',
        '/usr/local/bin/ollama',
        '/opt/homebrew/bin/ollama',
      );
      if (env.HOME) defaults.push(p.join(env.HOME, 'Applications/Ollama.app'));
      break;
    default:
      // linux: 공식 설치 스크립트는 /usr/local/bin, 배포판 패키지·snap은 나머지 경로를 쓴다.
      defaults.push(
        '/usr/local/bin/ollama',
        '/usr/bin/ollama',
        '/snap/bin/ollama',
      );
  }
  return [...new Set([...fromPath, ...defaults])];
}

export async function findOllamaExecutable(
  options: FindExecutableOptions = {},
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? defaultExists;
  for (const candidate of ollamaExecutableCandidates(platform, env)) {
    if (await exists(candidate)) return candidate;
  }
  return null;
}
