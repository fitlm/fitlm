// F1-3 후보 넓히기용 Hugging Face Hub 읽기. 모델 검색·파일 목록·원본 config.json만 받는다.
// 받은 값의 해석은 services/hf-candidates.ts가 한다. Hugging Face에는 검색어와 저장소 id만 보낸다.
// 설치·새 버전 확인용 hf-hub.ts(F4)와 요청 종류가 달라 따로 둔다.

export const HF_SEARCH_BASE_URL = 'https://huggingface.co';
// 요청 하나의 상한. 넓히기 전체 15초는 서비스가 AbortSignal로 건다.
export const HF_SEARCH_TIMEOUT_MS = 10_000;

export type HfSearchFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export class HfSearchError extends Error {
  // HTTP 응답을 받았으면 그 상태 코드(429면 요청 한도). 연결 실패면 null
  readonly status: number | null;

  constructor(
    message: string,
    options?: { cause?: unknown; status?: number | null },
  ) {
    super(message, options);
    this.name = 'HfSearchError';
    this.status = options?.status ?? null;
  }
}

export type HfModelSearch = {
  author: string;
  // 없으면 그 배포자의 텍스트 생성 GGUF를 다운로드 순으로 본다
  search: string | null;
  limit: number;
};

export type HfTreeEntry = { type: string; path: string; size: number };

export type HfSearchClient = {
  // 검색 결과 원본(배열). 형식 해석은 서비스가 한다.
  searchModels: (
    query: HfModelSearch,
    signal?: AbortSignal,
  ) => Promise<unknown[]>;
  // 저장소 하나의 정보(검색 결과 한 줄과 같은 모양). 없거나 접근할 수 없으면(401·403·404) null.
  getModelInfo: (repoId: string, signal?: AbortSignal) => Promise<unknown>;
  listFiles: (repoId: string, signal?: AbortSignal) => Promise<HfTreeEntry[]>;
  // 승인이 필요하거나(401·403) 없으면(404) null. 그 밖의 실패는 HfSearchError.
  getConfig: (repoId: string, signal?: AbortSignal) => Promise<unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 소유자/이름 두 부분만 받는다. 경로 조작(.., 슬래시 추가)을 막는다.
const REPO_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

function encodeRepoId(repoId: string): string {
  if (!REPO_ID.test(repoId) || repoId.includes('..')) {
    throw new HfSearchError(`저장소 id 형식이 아님: ${repoId}`);
  }
  return repoId.split('/').map(encodeURIComponent).join('/');
}

// 검색과 저장소 정보 모두 같은 필드를 받아 같은 규칙(readRepoSummary)으로 읽는다.
const EXPAND_FIELDS = [
  'gguf',
  'cardData',
  'gated',
  'private',
  'downloads',
  'tags',
] as const;

export function buildSearchUrl(baseUrl: string, query: HfModelSearch): string {
  const url = new URL('/api/models', baseUrl);
  url.searchParams.set('author', query.author);
  url.searchParams.set('filter', 'gguf');
  url.searchParams.set('pipeline_tag', 'text-generation');
  url.searchParams.set('sort', 'downloads');
  url.searchParams.set('direction', '-1');
  url.searchParams.set('limit', String(query.limit));
  if (query.search) url.searchParams.set('search', query.search);
  for (const field of EXPAND_FIELDS) {
    url.searchParams.append('expand[]', field);
  }
  return url.toString();
}

export function buildModelInfoUrl(baseUrl: string, repoId: string): string {
  const url = new URL(`/api/models/${encodeRepoId(repoId)}`, baseUrl);
  for (const field of EXPAND_FIELDS) {
    url.searchParams.append('expand[]', field);
  }
  return url.toString();
}

export function createHfSearchClient(
  options: {
    baseUrl?: string;
    timeoutMs?: number;
    fetch?: HfSearchFetch;
  } = {},
): HfSearchClient {
  const baseUrl = options.baseUrl ?? HF_SEARCH_BASE_URL;
  const timeoutMs = options.timeoutMs ?? HF_SEARCH_TIMEOUT_MS;
  const fetchFn = options.fetch ?? globalThis.fetch;

  async function get(url: string, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await fetchFn(url, {
        headers: { accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (e) {
      throw new HfSearchError('Hugging Face 요청 실패', { cause: e });
    }
  }

  async function readJson(res: Response, what: string): Promise<unknown> {
    if (!res.ok) {
      throw new HfSearchError(`${what} HTTP ${res.status}`, {
        status: res.status,
      });
    }
    try {
      return await res.json();
    } catch (e) {
      throw new HfSearchError(`${what} 응답이 JSON 아님`, { cause: e });
    }
  }

  return {
    async searchModels(query, signal) {
      const body = await readJson(
        await get(buildSearchUrl(baseUrl, query), signal),
        '모델 검색',
      );
      if (!Array.isArray(body)) throw new HfSearchError('모델 검색 형식 다름');
      return body;
    },

    async getModelInfo(repoId, signal) {
      const res = await get(buildModelInfoUrl(baseUrl, repoId), signal);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        return null;
      }
      return readJson(res, '모델 정보');
    },

    async listFiles(repoId, signal) {
      const url = `${baseUrl}/api/models/${encodeRepoId(repoId)}/tree/main?recursive=true`;
      const body = await readJson(await get(url, signal), '파일 목록');
      if (!Array.isArray(body)) throw new HfSearchError('파일 목록 형식 다름');
      return body.flatMap((e): HfTreeEntry[] =>
        isRecord(e) &&
        typeof e.type === 'string' &&
        typeof e.path === 'string' &&
        typeof e.size === 'number'
          ? [{ type: e.type, path: e.path, size: e.size }]
          : [],
      );
    },

    async getConfig(repoId, signal) {
      const url = `${baseUrl}/${encodeRepoId(repoId)}/resolve/main/config.json`;
      const res = await get(url, signal);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        return null;
      }
      return readJson(res, 'config.json');
    },
  };
}
