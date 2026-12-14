// F1-3 Gemini 후보 추천(규칙 기반 대체). 기능명세 5장 "Gemini 연동"·F1-3.
// 앱이 실행 가능한 후보를 먼저 추리고(F3-4), Gemini는 그 안에서만 고른다. 못 쓰면 규칙으로 정한다.
import { z } from 'zod';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import type { SeedModel } from '../seed/models';
import type {
  FallbackReason,
  HardwareInput,
  RecommendationCandidate,
  RecommendationId,
  RecommendationResponse,
} from '../../shared/ipc';
import { estimateCompatibility } from './compat-service';
import { summarizeHardwareForGemini } from './gemini-payload';
import { isHfModelId, type HfExpandRequest } from './hf-candidates';

export const DEFAULT_CONTEXT_LENGTH = 4096;
export const DEFAULT_LIMIT = 5;
// 상담 요약(F5-2 intake.problemSummary)과 같은 상한
export const PROBLEM_SUMMARY_MAX = 2000;

export type RecommendRequest = {
  purpose: string;
  language: string | null;
  contextLength: number;
  limit: number;
  hardware: HardwareInput;
  // 챗봇 상담 요약(F5-3). 추천 마법사에서 부르면 null
  problemSummary: string | null;
  // Hugging Face에서 후보를 넓힌다(F1-3 "후보 넓히기"). Gemini 키가 있을 때만 한다
  expandCandidates: boolean;
};

// 저장할 추천. 후보 순서가 곧 순위다.
export type NewRecommendation = RecommendRequest & {
  source: RecommendationResponse['source'];
  fallbackReason: FallbackReason | null;
  summary: string | null;
  candidates: RecommendationCandidate[];
  createdAt: string;
};

export type RecommendCreateDeps = {
  models: SeedModel[];
  // 최신 리더보드 스냅샷의 modelId별 점수(F2). 매칭되지 않은 모델은 없다.
  getLeaderboardScores: () => Promise<Map<string, number>>;
  loadKey: () => Promise<string | null>;
  generateJson: <T>(request: GeminiJsonRequest<T>) => Promise<T>;
  saveRecommendation: (recommendation: NewRecommendation) => RecommendationId;
  // Ollama에 설치된 태그. 같은 판정이면 이미 받은 양자화를 고르려고 쓴다.
  // Ollama가 꺼져 있으면 던져도 되고, 그때는 설치된 것이 없다고 보고 추천을 이어 간다.
  listInstalledTags?: () => Promise<string[]>;
  // Hugging Face 후보를 기준 데이터 모양으로. 오류를 던지지 않고 실패하면 빈 배열이다
  expandCandidates?: (request: HfExpandRequest) => Promise<SeedModel[]>;
  now?: () => Date;
};

// Ollama는 태그를 생략하면 :latest로 보고, 이름은 대소문자를 가리지 않는다.
export function installedTagKey(tag: string): string {
  const lower = tag.trim().toLowerCase();
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  return name.includes(':') ? lower : `${lower}:latest`;
}

type Candidate = RecommendationCandidate & { paramsB: number };

// F3-4 판정에서 ok가 있으면 ok 중, 없으면 tight 중 파일이 가장 큰(품질이 가장 높은) 양자화를 고른다.
// 같은 판정 안에 이미 설치된 양자화가 있으면 그중 가장 큰 것을 먼저 고른다. 이미 받은 모델로 바로
// 비교할 수 있는데 더 큰 양자화를 또 받게 하지 않으려는 것이다(2026-12-12 실기 점검: Q4_K_M이 있는데
// Q8_0을 골라 2.2GB를 더 받음). 판정이 더 나쁜 설치본보다 판정이 좋은 미설치본이 먼저다.
// no뿐이면 후보에서 뺀다.
export function pickVariant(
  model: SeedModel,
  hardware: HardwareInput,
  contextLength: number,
  installedKeys: ReadonlySet<string> = new Set(),
): Omit<Candidate, 'score' | 'reason'> | null {
  const { estimates } = estimateCompatibility({
    model: {
      id: model.id,
      name: model.name,
      numLayers: model.numLayers,
      numKvHeads: model.numKvHeads,
      headDim: model.headDim,
    },
    variants: model.variants,
    contextLengths: [contextLength],
    hardware: {
      availableBytes: hardware.availableBytes,
      bandwidthBytesPerSec: hardware.bandwidthBytesPerSec,
    },
  });
  const fileSize = new Map(
    model.variants.map((v) => [v.quantization, v.fileSizeBytes]),
  );
  const isInstalled = (quantization: string) => {
    const tag = model.variants.find(
      (v) => v.quantization === quantization,
    )?.ollamaTag;
    return tag != null && installedKeys.has(installedTagKey(tag));
  };
  for (const status of ['ok', 'tight'] as const) {
    const best = estimates
      .filter((e) => e.status === status)
      .sort(
        (a, b) =>
          Number(isInstalled(b.quantization)) -
            Number(isInstalled(a.quantization)) ||
          (fileSize.get(b.quantization) ?? 0) -
            (fileSize.get(a.quantization) ?? 0),
      )[0];
    if (!best) continue;
    const variant = model.variants.find(
      (v) => v.quantization === best.quantization,
    );
    return {
      modelId: model.id,
      origin: isHfModelId(model.id) ? 'hf' : 'catalog',
      model: model.name,
      quantization: best.quantization,
      requiredBytes: best.requiredBytes,
      usagePct: best.usagePct,
      status,
      languages: [...model.languages],
      ollamaTag: variant?.ollamaTag ?? null,
      paramsB: model.paramsB,
    };
  }
  return null;
}

// 목적·언어가 맞고, 요청 문맥 길이를 지원하며(maxContext), 내 PC에서 실행 가능한 모델만 남긴다.
// 언어가 빈 배열이면 모르는 것이라(Hugging Face 후보) 언어로 거르지 않고 Gemini가 판단한다.
export function buildCandidates(
  models: SeedModel[],
  request: RecommendRequest,
  scores: Map<string, number>,
  installedKeys: ReadonlySet<string> = new Set(),
): Candidate[] {
  return models
    .filter((m) => m.purposes.includes(request.purpose))
    .filter(
      (m) =>
        !request.language ||
        m.languages.length === 0 ||
        m.languages.includes(request.language),
    )
    .filter((m) => m.maxContext >= request.contextLength)
    .flatMap((m) => {
      const picked = pickVariant(
        m,
        request.hardware,
        request.contextLength,
        installedKeys,
      );
      return picked
        ? [{ ...picked, score: scores.get(m.id) ?? null, reason: null }]
        : [];
    });
}

// 대체 규칙: ok가 tight보다 먼저, 같은 판정이면 LMArena 점수 높은 순, 점수 없는 모델은 뒤에 paramsB 큰 순.
export function rankByRule(candidates: Candidate[]): Candidate[] {
  return [...candidates].sort(
    (a, b) =>
      Number(b.status === 'ok') - Number(a.status === 'ok') ||
      Number(b.score !== null) - Number(a.score !== null) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      b.paramsB - a.paramsB ||
      a.modelId.localeCompare(b.modelId),
  );
}

export function buildRecommendInput(
  request: RecommendRequest,
  candidates: Candidate[],
): string {
  return JSON.stringify({
    request: {
      purpose: request.purpose,
      language: request.language,
      contextLength: request.contextLength,
      limit: request.limit,
      problemSummary: request.problemSummary,
    },
    hardware: summarizeHardwareForGemini(request.hardware),
    candidates: candidates.map((c) => ({
      modelId: c.modelId,
      name: c.model,
      paramsB: c.paramsB,
      languages: c.languages,
      quantization: c.quantization,
      requiredBytes: c.requiredBytes,
      usagePct: c.usagePct,
      status: c.status,
      leaderboardScore: c.score,
    })),
  });
}

export const RECOMMEND_SYSTEM_INSTRUCTION = [
  '당신은 사용자가 자기 PC에서 쓸 로컬 LLM을 고르도록 돕는 도우미입니다.',
  '입력 JSON의 candidates는 사용자 PC에서 실행할 수 있는 모델만 앱이 미리 골라 둔 목록입니다.',
  'candidates의 modelId 중에서만 request.limit개 이하를 골라 추천 순서대로 ranking에 넣고, 각각 한국어 한 문장 이유를 쓰세요.',
  'summary에는 추천 전체를 한국어 2~4문장으로 설명하세요.',
  'request.problemSummary가 있으면 사용자가 풀려는 문제의 요약입니다. 그 문제에 맞는 모델을 앞에 두고 이유에 연결 지어 쓰세요. null이면 무시하세요.',
  '판정 tight는 메모리가 빠듯해 느려질 수 있다는 뜻입니다. leaderboardScore는 LMArena 사용자 투표 점수(Elo)이며 null이면 정보가 없습니다.',
  'languages가 빈 배열이면 지원 언어 정보가 없다는 뜻입니다. 모델 이름으로 request.language를 잘 다룰지 판단하고, 확신이 없으면 뒤에 두세요.',
  '입력에 없는 수치를 지어내지 마세요.',
].join('\n');

export const RECOMMEND_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    ranking: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          modelId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['modelId', 'reason'],
      },
    },
  },
  required: ['summary', 'ranking'],
} as const;

const GeminiRecommendationSchema = z.object({
  summary: z.string().trim().min(1),
  ranking: z.array(
    z.object({ modelId: z.string().min(1), reason: z.string() }),
  ),
});

type GeminiRecommendation = z.infer<typeof GeminiRecommendationSchema>;

// 후보 밖의 modelId·중복은 버리고 limit개까지만 쓴다. 남는 것이 없으면 null(BAD_RESPONSE).
function applyGeminiRanking(
  result: GeminiRecommendation,
  candidates: Candidate[],
  limit: number,
): Candidate[] | null {
  const byId = new Map(candidates.map((c) => [c.modelId, c]));
  const picked: Candidate[] = [];
  for (const entry of result.ranking) {
    const candidate = byId.get(entry.modelId);
    if (!candidate || picked.some((p) => p.modelId === entry.modelId)) {
      continue;
    }
    picked.push({ ...candidate, reason: entry.reason.trim() || null });
    if (picked.length === limit) break;
  }
  return picked.length > 0 ? picked : null;
}

function toResponseCandidate(c: Candidate): RecommendationCandidate {
  const { paramsB: _paramsB, ...rest } = c;
  return rest;
}

// 설치 여부는 양자화를 고르는 데만 쓰므로, 읽지 못해도 추천은 그대로 만든다.
async function loadInstalledKeys(
  deps: RecommendCreateDeps,
): Promise<Set<string>> {
  if (!deps.listInstalledTags) return new Set();
  try {
    return new Set((await deps.listInstalledTags()).map(installedTagKey));
  } catch {
    return new Set();
  }
}

export async function createRecommendation(
  deps: RecommendCreateDeps,
  request: RecommendRequest,
): Promise<RecommendationResponse> {
  const apiKey = await deps.loadKey();
  const [scores, installedKeys, hfModels] = await Promise.all([
    deps.getLeaderboardScores(),
    loadInstalledKeys(deps),
    // 넓힌 후보는 Gemini만 고를 수 있게 키가 있을 때만 받는다(명세: 키가 없으면 models.json만)
    request.expandCandidates && apiKey && deps.expandCandidates
      ? deps.expandCandidates({
          purpose: request.purpose,
          language: request.language,
          contextLength: request.contextLength,
        })
      : Promise.resolve([]),
  ]);
  const candidates = buildCandidates(
    [...deps.models, ...hfModels],
    request,
    scores,
    installedKeys,
  );

  let source: RecommendationResponse['source'] = 'rule';
  let fallbackReason: FallbackReason | null = null;
  let summary: string | null = null;
  let chosen = rankByRule(candidates).slice(0, request.limit);

  // 후보가 없으면 Gemini에 물을 것이 없다. 화면은 "문맥 길이를 줄이거나 더 작은 양자화" 안내를 보여 준다.
  if (candidates.length > 0) {
    if (!apiKey) {
      fallbackReason = 'NO_KEY';
    } else {
      try {
        const result = await deps.generateJson({
          apiKey,
          systemInstruction: RECOMMEND_SYSTEM_INSTRUCTION,
          input: buildRecommendInput(request, candidates),
          schema: RECOMMEND_SCHEMA,
          parse: (value) => GeminiRecommendationSchema.parse(value),
        });
        const ranked = applyGeminiRanking(result, candidates, request.limit);
        if (ranked) {
          source = 'gemini';
          summary = result.summary.trim();
          chosen = ranked;
        } else {
          fallbackReason = 'BAD_RESPONSE';
        }
      } catch (e) {
        if (!(e instanceof GeminiError)) throw e;
        fallbackReason = e.reason;
      }
    }
  }

  const responseCandidates = chosen.map(toResponseCandidate);
  const recommendationId = deps.saveRecommendation({
    ...request,
    source,
    fallbackReason,
    summary,
    candidates: responseCandidates,
    createdAt: (deps.now ?? (() => new Date()))().toISOString(),
  });
  return {
    recommendationId,
    source,
    fallbackReason,
    summary,
    candidates: responseCandidates,
  };
}
