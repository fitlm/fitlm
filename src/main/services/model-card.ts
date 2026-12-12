// F1-11 모델 카드. Hugging Face 정보·README는 7일 파일 캐시로, Ollama 정보는 매번 로컬에서 읽는다.
import { HfHubError, type HfModelCardInfo } from '../adapters/hf-hub';
import type {
  ModelCardCache,
  ModelCardCacheEntry,
} from '../adapters/model-card-cache';
import type { OllamaShowResult } from '../adapters/ollama';
import { UpstreamError } from '../adapters/upstream-error';
import type { SeedModel } from '../seed/models';
import type {
  ModelCard,
  ModelCardOllama,
  OllamaOptionValue,
} from '../../shared/ipc';

export const MODEL_CARD_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// 기능명세 F1-11. 이보다 긴 README는 렌더러가 그리기 무거워 자른다.
export const MODEL_CARD_README_MAX_BYTES = 200 * 1024;

const HF_WEB_BASE_URL = 'https://huggingface.co';

export type ModelCardDeps = {
  models: SeedModel[];
  cache: ModelCardCache;
  // 실패하면 HfHubError를 던진다.
  fetchHfCard: (repoId: string) => Promise<HfModelCardInfo>;
  // Ollama가 꺼져 있으면 던진다. 카드에서는 ollama만 비운다.
  listOllamaModels: () => Promise<Array<{ name: string }>>;
  showOllamaModel: (model: string) => Promise<OllamaShowResult | null>;
  now: () => Date;
  // 캐시 쓰기·Ollama 조회 실패처럼 카드를 돌려줄 수 있는 문제를 남긴다.
  warn: (message: string, error?: unknown) => void;
};

/**
 * 없는 modelId면 null. Hugging Face 한도에 걸렸는데 캐시도 없으면
 * `UpstreamError('UPSTREAM_RATE_LIMITED')`를 던진다.
 */
export async function getModelCard(
  deps: ModelCardDeps,
  modelId: string,
): Promise<ModelCard | null> {
  const model = deps.models.find((m) => m.id === modelId);
  if (!model) return null;

  // 둘은 서로 기다릴 필요가 없다. Ollama 쪽은 실패해도 던지지 않는다.
  const [hf, ollama] = await Promise.all([
    loadHfPart(deps, model),
    loadOllamaPart(deps, model),
  ]);

  return {
    modelId: model.id,
    hfRepoId: model.hfRepoId,
    hfUrl: model.hfRepoId ? `${HF_WEB_BASE_URL}/${model.hfRepoId}` : null,
    readme: hf.entry?.readme ?? null,
    config: {
      paramsB: model.paramsB,
      architecture: hf.entry?.architecture ?? null,
      numLayers: model.numLayers,
      numKvHeads: model.numKvHeads,
      headDim: model.headDim,
      maxContext: model.maxContext,
      license: model.license,
    },
    ollama,
    fetchedAt: hf.entry?.fetchedAt ?? null,
    offline: hf.offline,
  };
}

type HfPart = { entry: ModelCardCacheEntry | null; offline: boolean };

async function loadHfPart(
  deps: ModelCardDeps,
  model: SeedModel,
): Promise<HfPart> {
  const repoId = model.hfRepoId;
  if (!repoId) return { entry: null, offline: false };

  const cached = await deps.cache.read(model.id);
  // 기준 데이터의 저장소가 바뀌었으면 예전 저장소의 카드는 쓰지 않는다.
  const usable = cached?.hfRepoId === repoId ? cached : null;
  // 시계를 되돌려 미래 시각이 된 캐시는 오래된 것으로 본다.
  const ageMs = usable
    ? deps.now().getTime() - Date.parse(usable.fetchedAt)
    : Number.NaN;
  if (usable && ageMs >= 0 && ageMs < MODEL_CARD_CACHE_TTL_MS) {
    return { entry: usable, offline: false };
  }

  let info: HfModelCardInfo;
  try {
    info = await deps.fetchHfCard(repoId);
  } catch (e) {
    if (!(e instanceof HfHubError) || e.code === 'VALIDATION_ERROR') throw e;
    // 오래된 캐시라도 없는 것보다 낫다(명세: 오프라인·한도 초과면 캐시를 쓴다).
    if (usable) return { entry: usable, offline: true };
    if (e.code === 'UPSTREAM_RATE_LIMITED') {
      throw new UpstreamError(
        'UPSTREAM_RATE_LIMITED',
        'Hugging Face 요청 한도를 넘었습니다',
        { cause: e },
      );
    }
    return { entry: null, offline: true };
  }

  const entry: ModelCardCacheEntry = {
    version: 1,
    hfRepoId: repoId,
    architecture: info.architecture,
    readme: info.readme === null ? null : truncateUtf8(info.readme),
    fetchedAt: deps.now().toISOString(),
  };
  try {
    await deps.cache.write(model.id, entry);
  } catch (e) {
    // 캐시를 못 써도 이번 카드는 보여 줄 수 있다. 다음에 다시 받는다.
    deps.warn('모델 카드 캐시 저장 실패', e);
  }
  return { entry, offline: false };
}

async function loadOllamaPart(
  deps: ModelCardDeps,
  model: SeedModel,
): Promise<ModelCardOllama | null> {
  const wanted = model.variants
    .map((v) => v.ollamaTag)
    .filter((tag): tag is string => tag !== null);
  if (wanted.length === 0) return null;

  try {
    const installed = await deps.listOllamaModels();
    const byKey = new Map(installed.map((m) => [tagKey(m.name), m.name]));
    // 기준 데이터 순서(보통 작은 양자화부터)에서 처음 설치된 태그를 보여 준다.
    const name = wanted
      .map((tag) => byKey.get(tagKey(tag)))
      .find((n) => n !== undefined);
    if (name === undefined) return null;

    const shown = await deps.showOllamaModel(name);
    if (!shown) return null;
    return {
      ollamaTag: name,
      parameterSize: shown.parameterSize,
      quantization: shown.quantization,
      template: shown.template,
      defaultOptions: parseModelfileParameters(shown.parameters),
    };
  } catch (e) {
    // Ollama가 꺼져 있는 것은 흔한 상황이라 카드의 로컬 정보만 비운다.
    deps.warn('모델 카드 Ollama 정보 조회 실패', e);
    return null;
  }
}

// Ollama는 태그를 생략하면 :latest로 보고, 이름은 대소문자를 가리지 않는다.
function tagKey(tag: string): string {
  const lower = tag.toLowerCase();
  return lower.includes(':') ? lower : `${lower}:latest`;
}

/** UTF-8 바이트 기준으로 자르되 글자 중간에서 끊지 않는다. */
export function truncateUtf8(
  text: string,
  maxBytes = MODEL_CARD_README_MAX_BYTES,
): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  // 이어지는 바이트(10xxxxxx)에서 끊기면 글자의 첫 바이트까지 물러난다.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

const NUMBER_TEXT = /^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i;

function parseOptionValue(raw: string): string | number {
  if (raw.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === 'string') return value;
    } catch {
      // 따옴표가 짝이 맞지 않으면 원문 그대로 둔다.
    }
    return raw;
  }
  return NUMBER_TEXT.test(raw) ? Number(raw) : raw;
}

/**
 * `/api/show`의 parameters 원문(줄마다 `이름 값`)을 객체로 바꾼다.
 * 같은 이름이 여러 줄이면(stop 등) 배열로 모은다.
 */
export function parseModelfileParameters(
  text: string | null,
): Record<string, OllamaOptionValue> {
  const result: Record<string, OllamaOptionValue> = {};
  if (!text) return result;
  for (const line of text.split('\n')) {
    const match = /^\s*(\S+)\s+(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key = '', rawValue = ''] = match;
    // 객체 프로토타입을 바꾸는 이름은 Modelfile 옵션이 아니다.
    if (key === '__proto__') continue;
    const value = parseOptionValue(rawValue);
    const prev = result[key];
    if (prev === undefined) {
      result[key] = value;
    } else if (Array.isArray(prev)) {
      prev.push(value);
    } else {
      result[key] = [prev, value];
    }
  }
  return result;
}
