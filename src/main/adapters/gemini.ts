// Gemini API 클라이언트(기능명세 5장 "Gemini 연동"). 키는 URL이 아니라 x-goog-api-key 헤더로 보낸다.
// 키가 URL에 들어가면 프록시·로그에 남을 수 있기 때문이다.

export const GEMINI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_TIMEOUT_MS = 30_000;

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
  fetch?: FetchFn;
};

export type GeminiClient = {
  // 키가 쓸 수 있는지 가벼운 요청(모델 목록 1개)으로 확인한다. 실패하면 GeminiError.
  verifyKey: (apiKey: string) => Promise<void>;
};

// 잘못된 키는 400(API_KEY_INVALID)·401·403(PERMISSION_DENIED)으로 온다. 2026-12 확인 시 403이었다.
function failureForStatus(status: number): GeminiFailure | null {
  if (status === 400 || status === 401 || status === 403) return 'KEY_INVALID';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 200 && status < 300) return null;
  return 'BAD_RESPONSE';
}

export function createGeminiClient(
  options: GeminiClientOptions = {},
): GeminiClient {
  const baseUrl = options.baseUrl ?? GEMINI_BASE_URL;
  const timeoutMs = options.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const fetchFn = options.fetch ?? fetch;

  async function request(pathname: string, apiKey: string): Promise<Response> {
    try {
      return await fetchFn(`${baseUrl}${pathname}`, {
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e instanceof Error && e.name === 'TimeoutError') {
        throw new GeminiError('TIMEOUT', 'Gemini 응답 없음', { cause: e });
      }
      throw new GeminiError('OFFLINE', 'Gemini 연결 실패', { cause: e });
    }
  }

  return {
    async verifyKey(apiKey) {
      const res = await request('/models?pageSize=1', apiKey);
      const failure = failureForStatus(res.status);
      if (failure) {
        throw new GeminiError(failure, `Gemini HTTP ${res.status}`);
      }
    },
  };
}
