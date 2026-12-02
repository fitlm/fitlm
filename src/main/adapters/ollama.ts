import { access } from 'node:fs/promises';
import path from 'node:path';

export const OLLAMA_BASE_URL = 'http://localhost:11434';
export const OLLAMA_TIMEOUT_MS = 30_000;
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
  fetch?: FetchFn;
};

export type OllamaGenerateRequest = {
  model: string;
  prompt: string;
  signal?: AbortSignal;
};

export type OllamaGenerateResult = {
  response: string;
  // 생성 토큰 수와 생성 시간(나노초). 응답에 없으면 null.
  evalCount: number | null;
  evalDurationNs: number | null;
};

export type OllamaClient = {
  getVersion: () => Promise<string>;
  listModels: () => Promise<string[]>;
  generate: (request: OllamaGenerateRequest) => Promise<OllamaGenerateResult>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function createOllamaClient(
  options: OllamaClientOptions = {},
): OllamaClient {
  const baseUrl = options.baseUrl ?? OLLAMA_BASE_URL;
  const timeoutMs = options.timeoutMs ?? OLLAMA_TIMEOUT_MS;
  const fetchFn = options.fetch ?? fetch;

  async function requestJson(
    pathname: string,
    init: { body?: unknown; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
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
      return body.models.flatMap((m) =>
        isRecord(m) && typeof m.name === 'string' ? [m.name] : [],
      );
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
      };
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
