// 모델 기준 데이터 생성 스크립트 (docs/db-schema.md 5.1)
//
// 사람이 고르는 값(목적·언어·LMArena 이름·Ollama 태그)은 scripts/seed-models.source.json에 적고,
// 틀리기 쉬운 값(레이어 수·KV 헤드·헤드 차원·파라미터 수·라이선스·GGUF 파일 크기)은
// Hugging Face API에서 읽어 src/main/seed/models.json을 만든다.
//
// 실행: npm run seed:models  (승인이 필요한 저장소는 HF_TOKEN 환경 변수 필요)
// 결과 검증: npm test (src/main/seed/models.test.ts가 스키마를 검사한다)
//
// 앱 코드가 아니라 개발용 도구라 Node가 .ts를 바로 실행한다(Node 24 타입 제거).
// 그래서 TS 전용 문법(enum, 매개변수 프로퍼티 등)은 쓰지 않는다.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const HF = 'https://huggingface.co';

export type VariantSource = {
  quantization: string;
  // 같은 양자화 파일이 여러 개라 자동으로 고를 수 없을 때만 적는다(저장소 안 경로 또는 분할 파일 앞부분).
  file?: string;
  ollamaTag: string | null;
};

export type ArchitectureOverride = {
  numLayers?: number;
  numKvHeads?: number;
  headDim?: number;
  maxContext?: number;
};

export type ModelSource = {
  id: string;
  name: string;
  hfRepoId: string;
  purposes: string[];
  languages: string[];
  arenaNames?: string[];
  // HF 값이 없거나 틀릴 때만 적는다.
  license?: string;
  paramsB?: number;
  architecture?: ArchitectureOverride;
  gguf: { repo: string; variants: VariantSource[] };
};

export type Architecture = {
  numLayers: number;
  numKvHeads: number;
  headDim: number;
  maxContext: number;
};

export type HfModelInfo = {
  license: string | null;
  paramCount: number | null;
};

export type HfTreeEntry = { type: string; path: string; size: number };

export type SeedModelOutput = {
  id: string;
  name: string;
  hfRepoId: string;
  paramsB: number;
  languages: string[];
  purposes: string[];
  maxContext: number;
  license: string;
  numLayers: number;
  numKvHeads: number;
  headDim: number;
  arenaNames: string[];
  variants: {
    quantization: string;
    fileSizeBytes: number;
    ollamaTag: string | null;
  }[];
};

export class SeedError extends Error {
  constructor(modelId: string, message: string) {
    super(`[${modelId}] ${message}`);
    this.name = 'SeedError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

// 멀티모달 모델(Gemma 3, Llama 4 등)은 언어 모델 설정이 text_config 안에 있다.
export function readArchitecture(config: unknown): Partial<Architecture> {
  if (!isRecord(config)) return {};
  const c = isRecord(config.text_config)
    ? { ...config, ...config.text_config }
    : config;
  const heads = positiveInt(c.num_attention_heads);
  const hidden = positiveInt(c.hidden_size);
  const headDim =
    positiveInt(c.head_dim) ??
    (heads && hidden && hidden % heads === 0 ? hidden / heads : null);
  const result: Partial<Architecture> = {};
  const numLayers = positiveInt(c.num_hidden_layers);
  // GQA가 아닌 모델은 num_key_value_heads가 없고 KV 헤드 수가 어텐션 헤드 수와 같다.
  const numKvHeads = positiveInt(c.num_key_value_heads) ?? heads;
  const maxContext = positiveInt(c.max_position_embeddings);
  if (numLayers) result.numLayers = numLayers;
  if (numKvHeads) result.numKvHeads = numKvHeads;
  if (headDim) result.headDim = headDim;
  if (maxContext) result.maxContext = maxContext;
  return result;
}

export function readModelInfo(info: unknown): HfModelInfo {
  if (!isRecord(info)) return { license: null, paramCount: null };
  const card = isRecord(info.cardData) ? info.cardData : {};
  // license가 "other"면 실제 이름은 license_name에 있다.
  const license =
    typeof card.license_name === 'string'
      ? card.license_name
      : typeof card.license === 'string'
        ? card.license
        : null;
  const safetensors = isRecord(info.safetensors) ? info.safetensors : {};
  const paramCount =
    typeof safetensors.total === 'number' ? safetensors.total : null;
  return { license, paramCount };
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SPLIT_SUFFIX = /-\d{5}-of-\d{5}\.gguf$/i;

// 양자화 이름으로 GGUF 파일을 찾는다. 분할 파일(-00001-of-00002)은 한 묶음으로 보고 크기를 더한다.
export function findGgufSize(
  tree: HfTreeEntry[],
  variant: VariantSource,
): { files: string[]; sizeBytes: number } {
  const ggufFiles = tree.filter(
    (e) => e.type === 'file' && e.path.toLowerCase().endsWith('.gguf'),
  );
  const pattern = new RegExp(
    `[-._]${escapeRegExp(variant.quantization)}(?:-\\d{5}-of-\\d{5})?\\.gguf$`,
    'i',
  );
  const candidates = variant.file
    ? ggufFiles.filter(
        (e) => e.path === variant.file || e.path.startsWith(`${variant.file}`),
      )
    : ggufFiles.filter((e) => pattern.test(path.posix.basename(e.path)));

  const groups = new Map<string, HfTreeEntry[]>();
  for (const entry of candidates) {
    const key = entry.path.replace(SPLIT_SUFFIX, '');
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  if (groups.size === 0) {
    throw new Error(`${variant.quantization} GGUF 파일 없음`);
  }
  if (groups.size > 1) {
    throw new Error(
      `${variant.quantization} 파일이 여러 개라 file로 지정 필요: ${[...groups.keys()].join(', ')}`,
    );
  }
  const files = [...groups.values()][0] ?? [];
  return {
    files: files.map((f) => f.path).sort(),
    sizeBytes: files.reduce((sum, f) => sum + f.size, 0),
  };
}

export function buildSeedModel(
  source: ModelSource,
  info: HfModelInfo,
  config: unknown,
  tree: HfTreeEntry[],
): SeedModelOutput {
  const fail = (message: string): never => {
    throw new SeedError(source.id, message);
  };
  const arch = { ...readArchitecture(config), ...source.architecture };
  const license = source.license ?? info.license;
  const paramsB =
    source.paramsB ??
    (info.paramCount === null
      ? null
      : Math.round((info.paramCount / 1e9) * 10) / 10);

  const variants = source.gguf.variants.map((v) => {
    try {
      return {
        quantization: v.quantization,
        fileSizeBytes: findGgufSize(tree, v).sizeBytes,
        ollamaTag: v.ollamaTag,
      };
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  });

  return {
    id: source.id,
    name: source.name,
    hfRepoId: source.hfRepoId,
    paramsB:
      paramsB ?? fail('paramsB를 HF에서 읽지 못함. 소스에 paramsB를 적을 것'),
    languages: source.languages,
    purposes: source.purposes,
    maxContext:
      arch.maxContext ??
      fail('maxContext 없음. architecture.maxContext를 적을 것'),
    license: license ?? fail('license 없음. 소스에 license를 적을 것'),
    numLayers:
      arch.numLayers ??
      fail('numLayers 없음. architecture.numLayers를 적을 것'),
    numKvHeads:
      arch.numKvHeads ??
      fail('numKvHeads 없음. architecture.numKvHeads를 적을 것'),
    headDim:
      arch.headDim ?? fail('headDim 없음. architecture.headDim을 적을 것'),
    arenaNames: source.arenaNames ?? [],
    variants,
  };
}

// --- 아래는 네트워크·파일을 쓰는 실행 부분 ---

type FetchJson = (url: string) => Promise<{ status: number; body: unknown }>;

function createFetchJson(token: string | undefined): FetchJson {
  return async (url) => {
    const res = await fetch(url, {
      headers: {
        'user-agent': 'fitlm-seed-script',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
    const body: unknown = res.ok ? await res.json() : null;
    return { status: res.status, body };
  };
}

function encodeRepo(repo: string) {
  return repo.split('/').map(encodeURIComponent).join('/');
}

async function fetchModel(
  source: ModelSource,
  fetchJson: FetchJson,
): Promise<SeedModelOutput> {
  const repo = encodeRepo(source.hfRepoId);
  const [info, config, tree] = await Promise.all([
    fetchJson(`${HF}/api/models/${repo}`),
    fetchJson(`${HF}/${repo}/resolve/main/config.json`),
    fetchJson(
      `${HF}/api/models/${encodeRepo(source.gguf.repo)}/tree/main?recursive=true`,
    ),
  ]);
  if (info.status !== 200) {
    throw new SeedError(source.id, `모델 정보 HTTP ${info.status}`);
  }
  if (tree.status !== 200 || !Array.isArray(tree.body)) {
    throw new SeedError(source.id, `GGUF 파일 목록 HTTP ${tree.status}`);
  }
  // 승인이 필요한 저장소는 토큰 없이 config.json이 401이다. 소스의 architecture로 채울 수 있게 계속 진행한다.
  if (config.status !== 200) {
    console.warn(
      `  [${source.id}] config.json HTTP ${config.status}: HF_TOKEN을 쓰거나 architecture를 소스에 적어야 합니다`,
    );
  }
  const entries = tree.body.flatMap((e): HfTreeEntry[] =>
    isRecord(e) &&
    typeof e.type === 'string' &&
    typeof e.path === 'string' &&
    typeof e.size === 'number'
      ? [{ type: e.type, path: e.path, size: e.size }]
      : [],
  );
  return buildSeedModel(source, readModelInfo(info.body), config.body, entries);
}

async function main() {
  const root = path.resolve(import.meta.dirname, '..');
  const sourcePath = path.join(root, 'scripts', 'seed-models.source.json');
  const outPath = path.join(root, 'src', 'main', 'seed', 'models.json');
  const sources: ModelSource[] = JSON.parse(await readFile(sourcePath, 'utf8'));
  const fetchJson = createFetchJson(process.env.HF_TOKEN);

  console.log(`모델 ${sources.length}개를 Hugging Face에서 읽습니다`);
  const models: SeedModelOutput[] = [];
  const errors: string[] = [];
  // 요청 한도에 걸리지 않도록 모델은 하나씩 처리한다.
  for (const source of sources) {
    try {
      const model = await fetchModel(source, fetchJson);
      models.push(model);
      console.log(
        `  ✓ ${model.id}: ${model.paramsB}B, 레이어 ${model.numLayers}, KV 헤드 ${model.numKvHeads}, 헤드 차원 ${model.headDim}, 양자화 ${model.variants.length}개`,
      );
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }

  // 일부만 성공한 결과로 기존 파일을 덮어쓰지 않는다.
  if (errors.length > 0) {
    console.error(`\n실패 ${errors.length}건, models.json을 쓰지 않았습니다:`);
    for (const message of errors) console.error(`  ✗ ${message}`);
    process.exitCode = 1;
    return;
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  await writeFile(outPath, `${JSON.stringify(models, null, 2)}\n`, 'utf8');
  console.log(
    `\n${path.relative(root, outPath)}에 ${models.length}개를 썼습니다. npm test로 스키마를 검사하세요.`,
  );
}

if (import.meta.main) {
  await main();
}
