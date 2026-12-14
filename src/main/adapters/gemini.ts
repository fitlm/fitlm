// Gemini API 클라이언트(기능명세 5장 "Gemini 연동"). 키는 URL이 아니라 x-goog-api-key 헤더로 보낸다.
// 키가 URL에 들어가면 프록시·로그에 남을 수 있기 때문이다.
//
// 생성은 Interactions API(POST /v1beta/interactions)를 쓴다. generateContent는 2026-12 기준 레거시 API다.
// Interactions API는 기본으로 요청·응답을 서버에 저장(store=true)하므로, PC 사양을 보내는 우리는 항상 store=false로 보낸다.

export const GEMINI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_TIMEOUT_MS = 30_000;
// 바꾸면 기능명세 5장도 고친다. 2026-12-06 실측: 3.5·3.7·3.8 flash는 생성에 20~60초가 걸리거나
// 30초 안에 답하지 못했고, 3.5 flash-lite는 1~5초에 답했다. 상담·추천은 짧은 구조화 출력이라 lite로 충분하다.
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
// 503(요청 몰림, 보통 잠깐)이면 이만큼 기다렸다가 다시 보내고, 다음에는 두 배씩 늘려 기다린다.
// 2026-12-08 실측: 몰릴 때는 1초 뒤 한 번으로는 4번 중 3번이 또 503이었고, 몇 초 사이에 성공이 섞였다.
// 서버는 Retry-After 30초를 주지만 상담 화면에서 30초를 더 기다리게 할 수 없어 따르지 않는다.
export const GEMINI_RETRY_DELAY_MS = 1_000;
export const GEMINI_MAX_RETRIES = 2;

// 명세의 fallbackReason 중 Gemini 호출에서 생기는 것(NO_KEY는 호출 전 판단).
export type GeminiFailure =
  | 'KEY_INVALID'
  | 'OFFLINE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'BAD_RESPONSE';

export class GeminiError extends Error {
  readonly reason: GeminiFailure;

  constructor(reason: GeminiFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GeminiError';
    this.reason = reason;
  }
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type GeminiClientOptions = {
  baseUrl?: string;
  timeoutMs?: number;
  model?: string;
  fetch?: FetchFn;
  // 테스트용. 기본값은 GEMINI_RETRY_DELAY_MS
  retryDelayMs?: number;
};

export type GeminiJsonRequest<T> = {
  apiKey: string;
  systemInstruction: string;
  input: string;
  // 응답이 따라야 할 JSON Schema. 서버가 강제하지 않는 키워드도 있어 parse로 다시 검증한다.
  schema: Record<string, unknown>;
  // 형식이 다르면 예외를 던진다. 예외는 BAD_RESPONSE로 바뀐다.
  parse: (value: unknown) => T;
  signal?: AbortSignal;
  // 응답에 토큰 사용량이 있으면 parse가 성공한 뒤 한 번 부른다(F5-5).
  onUsage?: (usage: GeminiUsage) => void;
};

// Interactions 응답 루트의 usage. 모르는 값은 null.
// Gemini는 생각 토큰(total_thought_tokens)을 생성 토큰과 따로 주는데, 요금은 둘 다 출력이라
// completionTokens에는 둘을 더한다(2026-12-12 결정).
export type GeminiUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
};

export type GeminiClient = {
  // 키가 쓸 수 있는지 가벼운 요청(모델 목록 1개)으로 확인한다. 실패하면 GeminiError.
  verifyKey: (apiKey: string) => Promise<void>;
  generateJson: <T>(request: GeminiJsonRequest<T>) => Promise<T>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 잘못된 키는 400(API_KEY_INVALID)·401·403(PERMISSION_DENIED)으로 온다. 2026-12 확인 시 403이었다.
// 생성 요청의 400은 요청 형식 문제일 수 있어 본문에 API_KEY_INVALID가 있을 때만 키 문제로 본다.
function failureForStatus(
  status: number,
  body: string,
  strict400: boolean,
): GeminiFailure | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) return 'KEY_INVALID';
  if (status === 400) {
    return !strict400 || body.includes('API_KEY_INVALID')
      ? 'KEY_INVALID'
      : 'BAD_RESPONSE';
  }
  // 503은 Gemini 쪽 요청 몰림이다. 한도 초과와 같이 "잠시 후 다시"로 안내한다.
  if (status === 429 || status === 503) return 'RATE_LIMITED';
  return 'BAD_RESPONSE';
}

// model_output 단계의 텍스트 조각을 이어 붙인다(2026-05 이후 Interactions 응답 형식).
function readTokenCount(usage: Record<string, unknown>, key: string) {
  const value = usage[key];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

export function readInteractionUsage(body: unknown): GeminiUsage | null {
  if (!isRecord(body) || !isRecord(body.usage)) return null;
  const promptTokens = readTokenCount(body.usage, 'total_input_tokens');
  const output = readTokenCount(body.usage, 'total_output_tokens');
  const thought = readTokenCount(body.usage, 'total_thought_tokens');
  const completionTokens =
    output === null && thought === null ? null : (output ?? 0) + (thought ?? 0);
  if (promptTokens === null && completionTokens === null) return null;
  return { promptTokens, completionTokens };
}

export function readInteractionText(body: unknown): string {
  if (!isRecord(body)) {
    throw new GeminiError('BAD_RESPONSE', 'Interaction 형식 다름');
  }
  if (body.status !== 'completed') {
    throw new GeminiError(
      'BAD_RESPONSE',
      `Interaction 상태 ${String(body.status)}`,
    );
  }
  if (!Array.isArray(body.steps)) {
    throw new GeminiError('BAD_RESPONSE', 'Interaction steps 없음');
  }
  const text = body.steps
    .filter((step) => isRecord(step) && step.type === 'model_output')
    .flatMap((step) =>
      isRecord(step) && Array.isArray(step.content) ? step.content : [],
    )
    .flatMap((part) =>
      isRecord(part) && part.type === 'text' && typeof part.text === 'string'
        ? [part.text]
        : [],
    )
    .join('');
  if (!text.trim()) {
    throw new GeminiError('BAD_RESPONSE', 'Interaction 텍스트 없음');
  }
  return text;
}

export function createGeminiClient(
  options: GeminiClientOptions = {},
): GeminiClient {
  const baseUrl = options.baseUrl ?? GEMINI_BASE_URL;
  const timeoutMs = options.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const model = options.model ?? GEMINI_DEFAULT_MODEL;
  const fetchFn = options.fetch ?? fetch;
  const retryDelayMs = options.retryDelayMs ?? GEMINI_RETRY_DELAY_MS;

  async function request(
    pathname: string,
    apiKey: string,
    init: { body?: unknown; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await fetchFn(`${baseUrl}${pathname}`, {
        method: init.body === undefined ? 'GET' : 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          ...(init.body === undefined
            ? {}
            : { 'content-type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: init.signal ? AbortSignal.any([timeout, init.signal]) : timeout,
      });
    } catch (e) {
      if (init.signal?.aborted) throw init.signal.reason;
      if (e instanceof Error && e.name === 'TimeoutError') {
        throw new GeminiError('TIMEOUT', 'Gemini 응답 없음', { cause: e });
      }
      throw new GeminiError('OFFLINE', 'Gemini 연결 실패', { cause: e });
    }
  }

  async function checkStatus(res: Response, strict400: boolean) {
    if (res.ok) return;
    const body = await res.text().catch(() => '');
    const failure = failureForStatus(res.status, body, strict400);
    if (failure) {
      throw new GeminiError(failure, `Gemini HTTP ${res.status}`);
    }
  }

  return {
    async verifyKey(apiKey) {
      const res = await request('/models?pageSize=1', apiKey);
      await checkStatus(res, false);
    },

    async generateJson({
      apiKey,
      systemInstruction,
      input,
      schema,
      parse,
      signal,
      onUsage,
    }) {
      const body = {
        model,
        system_instruction: systemInstruction,
        input,
        // 추천 판단에 긴 추론은 필요 없고 30초 안에 끝나야 한다.
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema,
        },
        store: false,
      };
      const send = () => request('/interactions', apiKey, { body, signal });
      let res = await send();
      for (
        let attempt = 0;
        res.status === 503 && attempt < GEMINI_MAX_RETRIES;
        attempt++
      ) {
        if (signal?.aborted) throw signal.reason;
        const delay = retryDelayMs * 2 ** attempt;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, delay);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(signal.reason);
            },
            { once: true },
          );
        });
        res = await send();
      }
      await checkStatus(res, true);
      let text: string;
      let usage: GeminiUsage | null;
      try {
        const json: unknown = await res.json();
        text = readInteractionText(json);
        usage = readInteractionUsage(json);
      } catch (e) {
        if (e instanceof GeminiError) throw e;
        throw new GeminiError('BAD_RESPONSE', 'Gemini 응답이 JSON 아님', {
          cause: e,
        });
      }
      let parsed: ReturnType<typeof parse>;
      try {
        parsed = parse(JSON.parse(text));
      } catch (e) {
        throw new GeminiError('BAD_RESPONSE', 'Gemini 응답 형식 다름', {
          cause: e,
        });
      }
      if (usage) onUsage?.(usage);
      return parsed;
    },
  };
}
