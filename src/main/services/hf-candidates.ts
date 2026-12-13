// F1-3 "후보 넓히기". Hugging Face에서 텍스트 생성용 GGUF 저장소를 찾아 추천 후보로 더한다.
// 검색·파일 목록·config.json 받기와 캐시는 주입받아 네트워크·파일 없이 테스트한다.
// 결정(2026-12-12): 믿을 만한 배포자만 보고, 검색어는 앱 규칙(purpose)으로만 만든다.
// 언어 정보가 있는데 요청 언어가 없으면 빼고, 언어 정보가 없으면 모름([])으로 통과시킨다.
import type {
  HfCandidateCache,
  HfRepoSpec,
  HfRepoSummary,
} from '../adapters/hf-candidate-cache';
import type { HfModelSearch, HfTreeEntry } from '../adapters/hf-search';
import { log } from '../logger';
import type { SeedModel } from '../seed/models';

export const HF_ID_PREFIX = 'hf:';
// 받는 후보 수 상한(명세 "최대 20개")
export const HF_MAX_CANDIDATES = 20;
// 넓히기 전체 시간 제한. 넘으면 그때까지 받은 후보만 쓴다.
export const HF_EXPAND_TIMEOUT_MS = 15_000;
export const HF_SEARCH_TTL_MS = 24 * 60 * 60 * 1000;
export const HF_REPO_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PER_AUTHOR_LIMIT = 10;
const REPO_CONCURRENCY = 6;

// 양자화 품질을 꾸준히 지키는 GGUF 배포자와 제작사 공식 GGUF 계정
export const TRUSTED_GGUF_AUTHORS = [
  'bartowski',
  'unsloth',
  'lmstudio-community',
  'ggml-org',
  'Qwen',
] as const;

// 검열을 푼 병합 모델 등. 상담 도우미 추천에 넣지 않는다.
const EXCLUDED_NAME = /uncensored|abliterat|heretic|nsfw|erotic/i;

// 메모리 판정에 쓸 양자화만 본다. 너무 낮은 양자화(Q2 등)는 품질이 떨어져 추천하지 않는다.
// 값은 llama.cpp 기준 대략의 가중치당 비트 수로, 파일 크기가 맞는지 확인하는 데 쓴다.
const BITS_PER_WEIGHT = {
  Q3_K_M: 3.9,
  Q4_K_M: 4.85,
  Q5_K_M: 5.7,
  Q6_K: 6.6,
  Q8_0: 8.5,
} as const;

export const HF_QUANTIZATIONS = Object.keys(
  BITS_PER_WEIGHT,
) as (keyof typeof BITS_PER_WEIGHT)[];

// 파일 크기 ÷ (파라미터 수 × 비트 수 ÷ 8)가 이 범위를 벗어나면 다른 파일을 잘못 짚은 것으로 본다.
// 작은 모델은 임베딩을 높은 비트로 두어 1을 넘고, 큰 모델은 1 근처다(2026-12-12 실측 0.95~1.35).
const SIZE_RATIO_MIN = 0.6;
const SIZE_RATIO_MAX = 1.6;

// 모델 본체가 아닌 GGUF: 추측 디코딩용 초안 모델(eagle·dflash·draft·mtp), 비전 인코더, imatrix 보정 데이터.
// 2026-12-12 실측: ggml-org/gpt-oss-120b-GGUF의 Q8_0은 0.85GB짜리 eagle3 초안 모델뿐이었다.
const AUXILIARY_GGUF =
  /mmproj|imatrix|eagle|dflash|draft|(^|[-_.])mtp([-_.]|$)/i;

export function isHfModelId(modelId: string): boolean {
  return modelId.startsWith(HF_ID_PREFIX);
}

// 앱 규칙 검색어. 언어로는 검색하지 않는다(믿을 만한 배포자는 언어별 모델이 드물다).
export function buildSearches(purpose: string): HfModelSearch[] {
  const search = purpose === 'coding' ? 'coder' : null;
  return TRUSTED_GGUF_AUTHORS.map((author) => ({
    author,
    search,
    limit: PER_AUTHOR_LIMIT,
  }));
}

export function searchCacheKey(query: HfModelSearch): string {
  return `${query.author}|${query.search ?? ''}|${query.limit}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function firstString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const first: unknown = value.find((v) => typeof v === 'string' && v.trim());
    return typeof first === 'string' ? first.trim() : null;
  }
  return null;
}

function readLanguages(value: unknown): string[] | null {
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list)) return null;
  const languages = list.flatMap((v) =>
    typeof v === 'string' && v.trim() ? [v.trim().toLowerCase()] : [],
  );
  return languages.length > 0 ? [...new Set(languages)] : null;
}

// 검색 결과 한 줄을 읽는다. 후보로 쓸 수 없는 저장소는 rejected에 이유를 남긴다.
export function readRepoSummary(raw: unknown): HfRepoSummary | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const card = isRecord(raw.cardData) ? raw.cardData : {};
  const gguf = isRecord(raw.gguf) ? raw.gguf : {};
  // license가 "other"면 실제 이름은 license_name에 있다(seed-models와 같은 규칙).
  const license =
    firstString(card.license_name) ?? firstString(card.license) ?? null;
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === 'string')
    : [];
  const summary: HfRepoSummary = {
    repoId: raw.id,
    downloads: positiveInt(raw.downloads) ?? 0,
    baseModel: firstString(card.base_model),
    license,
    languages: readLanguages(card.language),
    paramCount: positiveInt(gguf.total),
    contextLength: positiveInt(gguf.context_length),
    rejected: null,
  };
  // HF는 gated를 false 또는 "auto"/"manual"로 준다
  if (raw.gated !== false) summary.rejected = 'gated';
  else if (raw.private !== false) summary.rejected = 'private';
  else if (!license) summary.rejected = 'no-license';
  else if (!summary.baseModel) summary.rejected = 'no-base-model';
  else if ([raw.id, ...tags].some((t) => EXCLUDED_NAME.test(t))) {
    summary.rejected = 'excluded-name';
  }
  return summary;
}

// 검색 결과를 요청 조건으로 거르고, 같은 원본 모델은 다운로드가 가장 많은 저장소 하나만 남긴다.
export function selectRepos(
  summaries: HfRepoSummary[],
  request: { language: string | null; contextLength: number },
  catalog: SeedModel[],
): HfRepoSummary[] {
  const catalogBases = new Set(
    catalog.flatMap((m) => (m.hfRepoId ? [m.hfRepoId.toLowerCase()] : [])),
  );
  const byBase = new Map<string, HfRepoSummary>();
  for (const s of summaries) {
    if (s.rejected || !s.baseModel) continue;
    const base = s.baseModel.toLowerCase();
    if (catalogBases.has(base)) continue;
    if (
      request.language &&
      s.languages !== null &&
      !s.languages.includes(request.language)
    ) {
      continue;
    }
    if (s.contextLength !== null && s.contextLength < request.contextLength) {
      continue;
    }
    const kept = byBase.get(base);
    if (!kept || s.downloads > kept.downloads) byBase.set(base, s);
  }
  return [...byBase.values()]
    .sort(
      (a, b) => b.downloads - a.downloads || a.repoId.localeCompare(b.repoId),
    )
    .slice(0, HF_MAX_CANDIDATES);
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SPLIT_SUFFIX = /-\d{5}-of-\d{5}\.gguf$/i;

// 양자화별 GGUF 파일 크기. 분할 파일은 합친다. 같은 양자화 파일 묶음이 여럿이면(폴더별 변형 등)
// 어느 것을 Ollama가 받을지 알 수 없어 그 양자화는 뺀다. 본체가 아닌 파일(초안 모델 등)이
// 같은 양자화 이름을 쓰면 Ollama가 그것을 받을 수 있어 그 양자화도 뺀다.
export function readQuantizationSizes(
  tree: HfTreeEntry[],
): { quantization: string; fileSizeBytes: number }[] {
  const ggufFiles = tree.filter(
    (e) =>
      e.type === 'file' && e.size > 0 && e.path.toLowerCase().endsWith('.gguf'),
  );
  return HF_QUANTIZATIONS.flatMap((quantization) => {
    const pattern = new RegExp(
      `[-._]${escapeRegExp(quantization)}(?:-\\d{5}-of-\\d{5})?\\.gguf$`,
      'i',
    );
    const groups = new Map<string, number>();
    let auxiliary = false;
    for (const entry of ggufFiles) {
      const base = entry.path.slice(entry.path.lastIndexOf('/') + 1);
      if (!pattern.test(base)) continue;
      // 비전 인코더는 Ollama가 따로 다루므로 본체 선택을 흐리지 않는다
      if (/mmproj/i.test(entry.path)) continue;
      if (AUXILIARY_GGUF.test(base)) {
        auxiliary = true;
        continue;
      }
      const key = entry.path.replace(SPLIT_SUFFIX, '').toLowerCase();
      groups.set(key, (groups.get(key) ?? 0) + entry.size);
    }
    if (auxiliary || groups.size !== 1) return [];
    const fileSizeBytes = [...groups.values()][0] ?? 0;
    return fileSizeBytes > 0 ? [{ quantization, fileSizeBytes }] : [];
  });
}

type Architecture = {
  numLayers: number | null;
  numKvHeads: number | null;
  headDim: number | null;
  maxContext: number | null;
};

// 원본 모델 config.json에서 KV 캐시 계산 값을 읽는다(scripts/seed-models.ts readArchitecture와 같은 규칙).
// 멀티모달 모델은 언어 모델 설정이 text_config 안에 있다.
export function readArchitecture(config: unknown): Architecture {
  if (!isRecord(config)) {
    return {
      numLayers: null,
      numKvHeads: null,
      headDim: null,
      maxContext: null,
    };
  }
  const c = isRecord(config.text_config)
    ? { ...config, ...config.text_config }
    : config;
  const heads = positiveInt(c.num_attention_heads);
  const hidden = positiveInt(c.hidden_size);
  return {
    numLayers: positiveInt(c.num_hidden_layers) ?? positiveInt(c.num_layers),
    // GQA가 아니면 KV 헤드 수가 어텐션 헤드 수와 같다
    numKvHeads: positiveInt(c.num_key_value_heads) ?? heads,
    headDim:
      positiveInt(c.head_dim) ??
      (heads && hidden && hidden % heads === 0 ? hidden / heads : null),
    maxContext: positiveInt(c.max_position_embeddings),
  };
}

// 파라미터 수를 모르면 판정할 수 없지만, 그 경우는 buildRepoSpec이 paramCount 없음으로 뺀다.
export function isPlausibleSize(
  variant: { quantization: string; fileSizeBytes: number },
  paramCount: number | null,
): boolean {
  const bits =
    BITS_PER_WEIGHT[variant.quantization as keyof typeof BITS_PER_WEIGHT];
  if (!paramCount || !bits) return false;
  const ratio = variant.fileSizeBytes / ((paramCount * bits) / 8);
  return ratio >= SIZE_RATIO_MIN && ratio <= SIZE_RATIO_MAX;
}

function displayName(repoId: string): string {
  const [owner = '', name = repoId] = repoId.split('/');
  return `${name.replace(/[-_.]?gguf$/i, '')} (${owner})`;
}

// 판정에 필요한 값이 하나라도 없으면 null(명세: 판정을 할 수 없으면 추천하지 않는다)
export function buildRepoSpec(
  summary: HfRepoSummary,
  tree: HfTreeEntry[],
  config: unknown,
): { spec: HfRepoSpec | null; reason: string | null } {
  const arch = readArchitecture(config);
  const variants = readQuantizationSizes(tree)
    .filter((v) => isPlausibleSize(v, summary.paramCount))
    .map((v) => ({
      ...v,
      ollamaTag: `hf.co/${summary.repoId}:${v.quantization}`,
    }));
  const maxContext = summary.contextLength ?? arch.maxContext;
  const missing = [
    [config === null, 'config.json'],
    [arch.numLayers === null, 'numLayers'],
    [arch.numKvHeads === null, 'numKvHeads'],
    [arch.headDim === null, 'headDim'],
    [maxContext === null, 'maxContext'],
    [summary.paramCount === null, 'paramCount'],
    [!summary.license, 'license'],
    [!summary.baseModel, 'baseModel'],
    [variants.length === 0, 'variants'],
  ].flatMap(([lacks, name]) => (lacks ? [name as string] : []));
  if (missing.length > 0) {
    return { spec: null, reason: `없음: ${missing.join(', ')}` };
  }
  return {
    spec: {
      repoId: summary.repoId,
      name: displayName(summary.repoId),
      baseModel: summary.baseModel!,
      paramsB: Math.max(0.1, Math.round((summary.paramCount ?? 0) / 1e8) / 10),
      languages: summary.languages ?? [],
      maxContext: maxContext!,
      license: summary.license!,
      numLayers: arch.numLayers!,
      numKvHeads: arch.numKvHeads!,
      headDim: arch.headDim!,
      variants,
    },
    reason: null,
  };
}

// 추천 후보 계산(recommend-create)·모델 상세·카드가 기준 데이터와 같은 모양으로 쓰게 바꾼다.
// 용도는 검색할 때만 안다. 상세·카드에서 다시 읽을 때는 모르므로 빈 배열이다.
export function toSeedModel(
  spec: HfRepoSpec,
  purpose: string | null,
): SeedModel {
  return {
    id: `${HF_ID_PREFIX}${spec.repoId}`,
    name: spec.name,
    hfRepoId: spec.baseModel,
    paramsB: spec.paramsB,
    languages: spec.languages,
    purposes: purpose ? [purpose] : [],
    maxContext: spec.maxContext,
    license: spec.license,
    numLayers: spec.numLayers,
    numKvHeads: spec.numKvHeads,
    headDim: spec.headDim,
    arenaNames: [],
    variants: spec.variants,
  };
}

export type HfExpandDeps = {
  client: {
    searchModels: (
      query: HfModelSearch,
      signal?: AbortSignal,
    ) => Promise<unknown[]>;
    listFiles: (repoId: string, signal?: AbortSignal) => Promise<HfTreeEntry[]>;
    getConfig: (repoId: string, signal?: AbortSignal) => Promise<unknown>;
  };
  cache: HfCandidateCache;
  catalog: SeedModel[];
  now?: () => Date;
  timeoutMs?: number;
};

export type HfExpandRequest = {
  purpose: string;
  language: string | null;
  contextLength: number;
};

function isFresh(fetchedAt: string, ttlMs: number, now: Date): boolean {
  const age = now.getTime() - Date.parse(fetchedAt);
  return age >= 0 && age < ttlMs;
}

// 캐시 쓰기 실패는 추천을 막지 않는다
async function tryWrite(write: () => Promise<void>) {
  try {
    await write();
  } catch (e) {
    log.warn('후보 넓히기 캐시를 쓰지 못함', e);
  }
}

/**
 * Hugging Face 후보를 기준 데이터 모양으로 돌려준다. 오류를 던지지 않는다.
 * 15초를 넘거나 요청이 실패하면 그때까지 받은 후보만(없으면 빈 배열) 돌려준다.
 */
export async function expandWithHf(
  deps: HfExpandDeps,
  request: HfExpandRequest,
): Promise<SeedModel[]> {
  const now = deps.now ?? (() => new Date());
  const controller = new AbortController();
  const found: HfRepoSpec[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve();
    }, deps.timeoutMs ?? HF_EXPAND_TIMEOUT_MS);
  });

  const work = (async () => {
    const summaries = (
      await Promise.all(
        buildSearches(request.purpose).map((query) =>
          searchWithCache(deps, query, now, controller.signal),
        ),
      )
    ).flat();
    const repos = selectRepos(summaries, request, deps.catalog);
    let next = 0;
    const worker = async () => {
      while (next < repos.length && !controller.signal.aborted) {
        const summary = repos[next++]!;
        const spec = await specWithCache(deps, summary, now, controller.signal);
        // 판정 값 기준 최대 문맥이 요청보다 짧으면 뺀다(검색 결과에 값이 없던 경우)
        if (spec && spec.maxContext >= request.contextLength) found.push(spec);
      }
    };
    await Promise.all(Array.from({ length: REPO_CONCURRENCY }, () => worker()));
  })().catch((e: unknown) => {
    if (!controller.signal.aborted) log.warn('후보 넓히기 실패', e);
  });

  await Promise.race([work, deadline]);
  clearTimeout(timer);
  controller.abort();
  return found.map((spec) => toSeedModel(spec, request.purpose));
}

async function searchWithCache(
  deps: HfExpandDeps,
  query: HfModelSearch,
  now: () => Date,
  signal: AbortSignal,
): Promise<HfRepoSummary[]> {
  const key = searchCacheKey(query);
  const cached = await deps.cache.readSearch(key);
  if (cached && isFresh(cached.fetchedAt, HF_SEARCH_TTL_MS, now())) {
    return cached.repos;
  }
  let raw: unknown[];
  try {
    raw = await deps.client.searchModels(query, signal);
  } catch (e) {
    // 한 배포자 검색이 실패해도 나머지로 계속한다. 오래된 캐시가 있으면 그것을 쓴다.
    if (!signal.aborted) log.warn(`후보 넓히기 검색 실패 ${query.author}`, e);
    return cached?.repos ?? [];
  }
  const repos = raw.flatMap((r) => {
    const summary = readRepoSummary(r);
    return summary ? [summary] : [];
  });
  await tryWrite(() =>
    deps.cache.writeSearch(key, {
      version: 1,
      fetchedAt: now().toISOString(),
      repos,
    }),
  );
  return repos;
}

async function specWithCache(
  deps: HfExpandDeps,
  summary: HfRepoSummary,
  now: () => Date,
  signal: AbortSignal,
): Promise<HfRepoSpec | null> {
  const cached = await deps.cache.readRepo(summary.repoId);
  if (cached && isFresh(cached.fetchedAt, HF_REPO_TTL_MS, now())) {
    return cached.spec;
  }
  let tree: HfTreeEntry[];
  let config: unknown;
  try {
    [tree, config] = await Promise.all([
      deps.client.listFiles(summary.repoId, signal),
      deps.client.getConfig(summary.baseModel!, signal),
    ]);
  } catch (e) {
    // 네트워크 실패는 캐시에 남기지 않는다(다음에 다시 받는다)
    if (!signal.aborted) {
      log.warn(`후보 넓히기 저장소 읽기 실패 ${summary.repoId}`, e);
    }
    return cached?.spec ?? null;
  }
  const { spec, reason } = buildRepoSpec(summary, tree, config);
  await tryWrite(() =>
    deps.cache.writeRepo(summary.repoId, {
      version: 2,
      fetchedAt: now().toISOString(),
      spec,
      reason,
    }),
  );
  return spec;
}

// --- 모델 상세(F1-2)·카드(F1-11)·비교 디스크 확인(F5-3)에서 hf: 후보 하나를 다시 읽기 ---

export type HfLookupDeps = {
  client: {
    getModelInfo: (repoId: string, signal?: AbortSignal) => Promise<unknown>;
    listFiles: (repoId: string, signal?: AbortSignal) => Promise<HfTreeEntry[]>;
    getConfig: (repoId: string, signal?: AbortSignal) => Promise<unknown>;
  };
  cache: HfCandidateCache;
  now?: () => Date;
};

// hf: id에서 저장소 id를 꺼낸다. 형식이 아니면 null(조회하지 않는다).
const HF_REPO_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function hfRepoIdOf(modelId: string): string | null {
  if (!isHfModelId(modelId)) return null;
  const repoId = modelId.slice(HF_ID_PREFIX.length);
  return HF_REPO_ID.test(repoId) && !repoId.includes('..') ? repoId : null;
}

// hf.co/{저장소}:{양자화} → 저장소·양자화. 다른 태그면 null.
export function parseHfTag(
  ollamaTag: string,
): { repoId: string; quantization: string } | null {
  const match = /^hf\.co\/([^:]+):([^:/]+)$/i.exec(ollamaTag.trim());
  if (!match?.[1] || !match[2]) return null;
  const repoId = hfRepoIdOf(`${HF_ID_PREFIX}${match[1]}`);
  return repoId ? { repoId, quantization: match[2] } : null;
}

/**
 * hf: 후보 하나를 기준 데이터 모양으로 돌려준다. 추천 때 남긴 캐시를 먼저 쓰고(7일),
 * 없거나 지났으면 저장소 하나만 다시 받는다. 판정 값을 채울 수 없거나 없는 저장소면 null.
 * Hugging Face에 닿지 못했는데 쓸 캐시도 없으면 HfSearchError를 그대로 던진다.
 */
export async function lookupHfModel(
  deps: HfLookupDeps,
  modelId: string,
): Promise<SeedModel | null> {
  const repoId = hfRepoIdOf(modelId);
  if (!repoId) return null;
  const now = deps.now ?? (() => new Date());
  const cached = await deps.cache.readRepo(repoId);
  if (cached && isFresh(cached.fetchedAt, HF_REPO_TTL_MS, now())) {
    return cached.spec ? toSeedModel(cached.spec, null) : null;
  }
  let spec: HfRepoSpec | null;
  let reason: string | null;
  try {
    const summary = readRepoSummary(await deps.client.getModelInfo(repoId));
    if (!summary || summary.rejected || !summary.baseModel) {
      spec = null;
      reason = summary?.rejected ?? '저장소 없음';
    } else {
      const [tree, config] = await Promise.all([
        deps.client.listFiles(repoId),
        deps.client.getConfig(summary.baseModel),
      ]);
      ({ spec, reason } = buildRepoSpec(summary, tree, config));
    }
  } catch (e) {
    // 지난 캐시라도 있으면 그것을 쓴다(추천에 쓴 값과 같다)
    if (cached) return cached.spec ? toSeedModel(cached.spec, null) : null;
    throw e;
  }
  await tryWrite(() =>
    deps.cache.writeRepo(repoId, {
      version: 2,
      fetchedAt: now().toISOString(),
      spec,
      reason,
    }),
  );
  return spec ? toSeedModel(spec, null) : null;
}

// hf.co 태그의 파일 크기(비교 단계 디스크 확인용). 모르면 null(확인에서 뺀다), 던지지 않는다.
export async function lookupHfFileSize(
  deps: HfLookupDeps,
  ollamaTag: string,
): Promise<number | null> {
  const parsed = parseHfTag(ollamaTag);
  if (!parsed) return null;
  try {
    const model = await lookupHfModel(deps, `${HF_ID_PREFIX}${parsed.repoId}`);
    const variant = model?.variants.find(
      (v) => v.quantization.toLowerCase() === parsed.quantization.toLowerCase(),
    );
    return variant?.fileSizeBytes ?? null;
  } catch (e) {
    log.warn(`hf 모델 크기를 읽지 못함 ${ollamaTag}`, e);
    return null;
  }
}
