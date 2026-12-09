// Ollama 공개 레지스트리 조회(F4-3 ollama 행 새 버전 확인).
// 로컬 Ollama 서버(adapters/ollama.ts)와 다른 외부 서비스라 오류도 외부 요청 코드(명세 11장)로 낸다.
// manifest 본문의 layers[].from에는 모델을 만든 사람의 로컬 경로가 들어 있어 본문을 로그·응답·오류에 싣지 않는다.

export const OLLAMA_REGISTRY_URL = 'https://registry.ollama.ai';
// 이름에 이 호스트가 붙었거나 호스트가 없을 때만 공개 레지스트리에서 찾는다
export const OLLAMA_REGISTRY_HOST = 'registry.ollama.ai';
// 요청 하나(헤더와 본문)마다 적용한다(명세 F4-3 "요청당 30초")
export const OLLAMA_REGISTRY_TIMEOUT_MS = 30_000;

const MANIFEST_LIST_MEDIA_TYPE = 'application/vnd.ollama.manifest.list.v2+json';
const MANIFEST_MEDIA_TYPE =
  'application/vnd.docker.distribution.manifest.v2+json';
// HEAD 응답에만 온다. GET 본문의 sha256과 같고 /api/tags의 digest와 같은 값이다.
const CONTENT_DIGEST_HEADER = 'ollama-content-digest';

const DEFAULT_NAMESPACE = 'library';
const DEFAULT_TAG = 'latest';
// Ollama 이름의 이름공간·모델·태그 한 구간. 주소에 그대로 넣을 수 있는 글자만 받는다.
const NAME_PART_REGEX = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const DIGEST_REGEX = /^[0-9a-f]{64}$/;

export type OllamaRegistryErrorCode =
  | 'NETWORK_UNAVAILABLE'
  | 'UPSTREAM_RATE_LIMITED';

export class OllamaRegistryError extends Error {
  readonly code: OllamaRegistryErrorCode;
  readonly statusCode: number | null;

  constructor(
    code: OllamaRegistryErrorCode,
    message: string,
    options?: { statusCode?: number; cause?: unknown },
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'OllamaRegistryError';
    this.code = code;
    this.statusCode = options?.statusCode ?? null;
  }
}

// 공개 레지스트리의 태그 하나. 대소문자는 원문 그대로다(레지스트리가 대소문자를 무시한다).
export type OllamaRegistryRef = {
  namespace: string;
  model: string;
  tag: string;
};

export type OllamaRegistryLayer = {
  // application/vnd.ollama.image.model 등. 종류는 고정 목록이 아니다(draft, projector 등이 더해진다)
  mediaType: string;
  // 16진수 64자(sha256: 접두어 없음)
  digest: string;
  sizeBytes: number;
};

// 일반 manifest. config는 받을 크기 계산에 쓰지 않아 읽지 않는다.
export type OllamaRegistryManifest = {
  kind: 'manifest';
  layers: OllamaRegistryLayer[];
};

// llamacpp·mlx처럼 실행기별 자식 manifest를 묶은 list. 자식 digest는 이 본문에만 있다.
export type OllamaRegistryManifestList = {
  kind: 'list';
  childDigests: string[];
};

export type OllamaRegistryClient = {
  // Accept 없이(기본 */*) 본 태그의 digest. list 태그면 llamacpp 자식의 digest다.
  // 태그가 없거나 접근할 수 없으면(401·403·404) null
  headDigest: (ref: OllamaRegistryRef) => Promise<string | null>;
  // list Accept로 받는다. list 태그면 list, 아니면 일반 manifest. 없으면 null
  getManifestOrList: (
    ref: OllamaRegistryRef,
  ) => Promise<OllamaRegistryManifest | OllamaRegistryManifestList | null>;
  // Accept 없이 받은 일반 manifest. 없으면 null
  getManifest: (
    ref: OllamaRegistryRef,
  ) => Promise<OllamaRegistryManifest | null>;
};

export type OllamaRegistryClientOptions = {
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
};

/**
 * Ollama 모델 이름(`[호스트/][이름공간/]모델[:태그]`)을 공개 레지스트리 주소로 바꾼다.
 * 호스트가 다르거나(`hf.co/…`, 개인 레지스트리) 형식이 맞지 않으면 null이다. 이런 이름은 공개
 * 레지스트리에 없고, 개인 레지스트리 이름을 공개 레지스트리에 보내지 않기 위해 요청하지 않는다.
 */
export function parseOllamaRegistryRef(name: string): OllamaRegistryRef | null {
  const trimmed = name.trim();
  // 호스트에 포트가 붙을 수 있어(host:5000/ns/model) 마지막 / 뒤의 콜론만 태그로 본다
  const colon = trimmed.lastIndexOf(':');
  const hasTag = colon > trimmed.lastIndexOf('/');
  const path = hasTag ? trimmed.slice(0, colon) : trimmed;
  const tag = hasTag ? trimmed.slice(colon + 1) : DEFAULT_TAG;

  const parts = path.split('/');
  let host = OLLAMA_REGISTRY_HOST;
  let namespace = DEFAULT_NAMESPACE;
  let model: string;
  if (parts.length === 1) {
    [model] = parts;
  } else if (parts.length === 2) {
    [namespace, model] = parts;
  } else if (parts.length === 3) {
    [host, namespace, model] = parts;
  } else {
    return null;
  }
  if (host.toLowerCase() !== OLLAMA_REGISTRY_HOST) return null;
  if (![namespace, model, tag].every((part) => NAME_PART_REGEX.test(part))) {
    return null;
  }
  return { namespace, model, tag };
}

/** `sha256:`·`sha256-` 접두어와 대소문자를 정리한 16진수 64자. 형식이 다르면 null */
export function normalizeOllamaDigest(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hex = value
    .trim()
    .toLowerCase()
    .replace(/^sha256[:-]/, '');
  return DIGEST_REGEX.test(hex) ? hex : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// fetch나 본문 읽기가 신호를 무시하고 멈춰도 제한 시간에 끝내려고 직접 경주시킨다
function untilAborted(signal: AbortSignal): Promise<never> {
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
  });
  // 경주가 끝난 뒤의 거부가 처리되지 않은 거부로 남지 않게 한다
  aborted.catch(() => {});
  return aborted;
}

function noResponse(cause?: unknown): OllamaRegistryError {
  return new OllamaRegistryError(
    'NETWORK_UNAVAILABLE',
    'Ollama 레지스트리가 응답하지 않습니다',
    cause !== undefined ? { cause } : undefined,
  );
}

function malformed(): OllamaRegistryError {
  return new OllamaRegistryError(
    'NETWORK_UNAVAILABLE',
    'Ollama 레지스트리 응답 형식이 올바르지 않습니다',
  );
}

function parseLayer(value: unknown): OllamaRegistryLayer {
  if (!isRecord(value) || typeof value.mediaType !== 'string') {
    throw malformed();
  }
  const digest = normalizeOllamaDigest(value.digest);
  const size = value.size;
  if (
    digest === null ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0
  ) {
    throw malformed();
  }
  return { mediaType: value.mediaType, digest, sizeBytes: size };
}

function parseManifestBody(
  body: unknown,
): OllamaRegistryManifest | OllamaRegistryManifestList {
  if (!isRecord(body)) throw malformed();
  if (body.mediaType === MANIFEST_LIST_MEDIA_TYPE) {
    if (!Array.isArray(body.manifests)) throw malformed();
    return {
      kind: 'list',
      childDigests: body.manifests.map((child: unknown) => {
        const digest = isRecord(child)
          ? normalizeOllamaDigest(child.digest)
          : null;
        if (digest === null) throw malformed();
        return digest;
      }),
    };
  }
  if (!Array.isArray(body.layers)) throw malformed();
  return { kind: 'manifest', layers: body.layers.map(parseLayer) };
}

export function createOllamaRegistryClient(
  options: OllamaRegistryClientOptions = {},
): OllamaRegistryClient {
  const baseUrl = (options.baseUrl ?? OLLAMA_REGISTRY_URL).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? OLLAMA_REGISTRY_TIMEOUT_MS;
  const fetchFn = options.fetch ?? fetch;

  function manifestUrl(ref: OllamaRegistryRef): string {
    const parts = [ref.namespace, ref.model].map(encodeURIComponent).join('/');
    return `${baseUrl}/v2/${parts}/manifests/${encodeURIComponent(ref.tag)}`;
  }

  // 200대면 응답을, 태그가 없거나 접근할 수 없으면(401·403·404) null을 돌려준다.
  // 404 본문은 경우마다 형식이 달라(JSON MANIFEST_UNKNOWN, hf.co 경로는 text/plain) 상태 코드만 본다.
  async function send(
    ref: OllamaRegistryRef,
    method: 'HEAD' | 'GET',
    signal: AbortSignal,
    accept?: string,
  ): Promise<Response | null> {
    let res: Response;
    try {
      // User-Agent는 정하지 않는다. ollama/로 시작하면 레지스트리가 GET에 401을 준다.
      res = await Promise.race([
        fetchFn(manifestUrl(ref), {
          method,
          headers: accept === undefined ? undefined : { accept },
          signal,
        }),
        untilAborted(signal),
      ]);
    } catch (e) {
      if (signal.aborted) throw noResponse(e);
      throw new OllamaRegistryError(
        'NETWORK_UNAVAILABLE',
        'Ollama 레지스트리에 연결할 수 없습니다',
        { cause: e },
      );
    }
    if (res.ok) return res;
    // 읽지 않는 본문을 붙잡고 있지 않게 닫는다
    void res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return null;
    }
    if (res.status === 429) {
      throw new OllamaRegistryError(
        'UPSTREAM_RATE_LIMITED',
        'Ollama 레지스트리 요청 한도를 넘었습니다',
        { statusCode: 429 },
      );
    }
    throw new OllamaRegistryError(
      'NETWORK_UNAVAILABLE',
      `Ollama 레지스트리 요청이 실패했습니다 (HTTP ${res.status})`,
      { statusCode: res.status },
    );
  }

  async function getBody(
    ref: OllamaRegistryRef,
    accept?: string,
  ): Promise<OllamaRegistryManifest | OllamaRegistryManifestList | null> {
    // 같은 신호를 본문 읽기까지 넘겨 본문이 멈춰도 제한 시간에 끝낸다
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await send(ref, 'GET', signal, accept);
    if (res === null) return null;
    let body: unknown;
    try {
      body = await Promise.race([res.json(), untilAborted(signal)]);
    } catch {
      void res.body?.cancel().catch(() => {});
      if (signal.aborted) throw noResponse();
      // 파싱 오류 메시지에는 본문 조각이 들어갈 수 있어 cause로 남기지 않는다
      throw malformed();
    }
    return parseManifestBody(body);
  }

  return {
    async headDigest(ref) {
      const res = await send(ref, 'HEAD', AbortSignal.timeout(timeoutMs));
      if (res === null) return null;
      const digest = normalizeOllamaDigest(
        res.headers.get(CONTENT_DIGEST_HEADER),
      );
      if (digest === null) throw malformed();
      return digest;
    },

    getManifestOrList(ref) {
      return getBody(
        ref,
        `${MANIFEST_LIST_MEDIA_TYPE}, ${MANIFEST_MEDIA_TYPE}`,
      );
    },

    async getManifest(ref) {
      const result = await getBody(ref);
      // Accept 없이는 list 태그도 llamacpp 자식 manifest를 준다(2026-12 확인). list가 오면 형식이 바뀐 것이다.
      if (result !== null && result.kind === 'list') throw malformed();
      return result;
    },
  };
}
