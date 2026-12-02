// F1-4 추천 이유 생성. Ollama 스트리밍으로 설명을 만들고, 못 만들면 템플릿 문장으로 대체한다.
// 추천 기록·테스트 결과·모델 선택·Ollama 호출은 주입받아 DB·Electron 없이 테스트한다.
import { z } from 'zod';
import { OllamaError, type OllamaModelInfo } from '../adapters/ollama';
import type {
  ExplanationChunk,
  ExplanationResponse,
  RecommendationId,
  TestModelSummary,
} from '../../shared/ipc';

export type RecommendationCandidateRecord = {
  rank: number;
  modelId: string;
  modelName: string;
  quantization: string;
  ollamaTag: string | null;
  requiredBytes: number;
  usagePct: number;
  status: 'ok' | 'tight';
  score: number | null;
  // Gemini가 준 이유(0002). 규칙 추천이면 null.
  reason: string | null;
};

export type RecommendationRecord = {
  id: RecommendationId;
  purpose: string;
  language: string | null;
  contextLength: number;
  // 추천 당시 HardwareProfile(F3). 형식이 달라도 설명은 만들 수 있게 unknown으로 받는다.
  hardware: unknown;
  candidates: RecommendationCandidateRecord[];
  // 0002: Gemini 추천이면 저장된 요약을 F1-4 설명으로 바로 쓴다.
  source: 'gemini' | 'rule';
  summary: string | null;
  createdAt: string;
};

export type ExplainDeps = {
  getRecommendation: (id: RecommendationId) => RecommendationRecord | null;
  // 후보 Ollama 태그별 가장 최근 완료된 테스트 요약(F1-6). 없으면 빈 배열.
  findTestEvidence: (ollamaTags: string[]) => TestModelSummary[];
  // 설명에 쓸 Ollama 모델. 쓸 모델이 없으면 null.
  resolveModel: () => Promise<string | null>;
  generateStream: (request: {
    model: string;
    prompt: string;
    signal: AbortSignal;
    onChunk: (text: string) => void;
  }) => Promise<{ response: string }>;
};

export class RecommendationNotFoundError extends Error {
  readonly code = 'RECOMMENDATION_NOT_FOUND';

  constructor(id: RecommendationId) {
    super(`recommendationId=${id}`);
    this.name = 'RecommendationNotFoundError';
  }
}

const GIB = 1024 ** 3;

function gib(bytes: number) {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

const HardwareSummarySchema = z.object({
  availableBytes: z.number(),
  memoryType: z.string(),
  gpus: z.array(z.object({ name: z.string() })).optional(),
});

function hardwareLine(hardware: unknown): string | null {
  const parsed = HardwareSummarySchema.safeParse(hardware);
  if (!parsed.success) return null;
  const { availableBytes, memoryType, gpus } = parsed.data;
  const gpuNames = gpus?.map((g) => g.name).join(', ');
  return [
    `사용 가능 메모리 ${gib(availableBytes)}`,
    `메모리 유형 ${memoryType}`,
    gpuNames ? `GPU ${gpuNames}` : null,
  ]
    .filter((part) => part !== null)
    .join(', ');
}

function candidateLine(c: RecommendationCandidateRecord, index: number) {
  const score = c.score === null ? '' : `, 점수 ${c.score}`;
  return `${index + 1}. ${c.modelName} (${c.quantization}) - 필요 메모리 ${gib(c.requiredBytes)}, 사용률 ${c.usagePct}%, 판정 ${c.status}${score}`;
}

function evidenceLine(e: TestModelSummary) {
  const speed =
    e.avgTokensPerSec === null ? '' : `, 평균 ${e.avgTokensPerSec} 토큰/초`;
  return `- ${e.ollamaTag}: 정답률 ${e.accuracyPct}% (${e.correct}/${e.total})${speed}`;
}

function requestLine(rec: RecommendationRecord) {
  return [
    `목적 ${rec.purpose}`,
    rec.language ? `언어 ${rec.language}` : null,
    `문맥 길이 ${rec.contextLength}`,
  ]
    .filter((part) => part !== null)
    .join(', ');
}

// 화면이 한국어라 한국어로 답하게 한다. 근거에 없는 수치를 만들지 않도록 입력을 그대로 넘긴다.
export function buildExplainPrompt(
  rec: RecommendationRecord,
  evidence: TestModelSummary[],
): string {
  const hardware = hardwareLine(rec.hardware);
  return [
    '당신은 사용자가 자기 PC에서 돌릴 로컬 LLM을 고르도록 돕는 도우미입니다.',
    '아래 정보만 근거로, 첫 번째 후보를 추천하는 이유와 다른 후보와의 차이를 한국어 3~5문장으로 설명하세요.',
    '주어진 수치만 쓰고 새로운 수치를 지어내지 마세요. 판정 tight는 메모리가 빠듯해 느려질 수 있다는 뜻입니다.',
    '',
    `[요청] ${requestLine(rec)}`,
    hardware ? `[내 PC] ${hardware}` : null,
    '[후보]',
    ...rec.candidates.map(candidateLine),
    ...(evidence.length > 0
      ? ['[내 PC에서 직접 테스트한 결과]', ...evidence.map(evidenceLine)]
      : []),
  ]
    .filter((part) => part !== null)
    .join('\n');
}

export function buildTemplateExplanation(
  rec: RecommendationRecord,
  evidence: TestModelSummary[],
): string {
  const [top, ...rest] = rec.candidates;
  if (!top) {
    return `${requestLine(rec)} 조건에서 내 PC로 실행할 수 있는 후보가 없습니다. 문맥 길이를 줄이거나 더 작은 양자화를 고려하세요.`;
  }
  const sentences = [
    `${requestLine(rec)} 조건에서 내 PC로 실행할 수 있는 후보 ${rec.candidates.length}개를 골랐습니다.`,
    top.status === 'ok'
      ? `가장 추천하는 모델은 ${top.modelName}(${top.quantization})로, 메모리 사용률 ${top.usagePct}%로 여유 있게 실행됩니다.`
      : `가장 추천하는 모델은 ${top.modelName}(${top.quantization})이지만, 메모리 사용률이 ${top.usagePct}%로 빠듯해 일부 레이어가 CPU로 넘어가 느려질 수 있습니다.`,
  ];
  const topEvidence = evidence.find((e) => e.ollamaTag === top.ollamaTag);
  if (topEvidence) {
    const speed =
      topEvidence.avgTokensPerSec === null
        ? ''
        : `, 평균 ${topEvidence.avgTokensPerSec} 토큰/초`;
    sentences.push(
      `직접 테스트에서는 정답률 ${topEvidence.accuracyPct}%(${topEvidence.correct}/${topEvidence.total})${speed}를 기록했습니다.`,
    );
  }
  if (rest.length > 0) {
    sentences.push(
      `다른 후보로 ${rest.map((c) => `${c.modelName}(${c.quantization})`).join(', ')}도 실행할 수 있습니다.`,
    );
  }
  return sentences.join(' ');
}

// 설정에 고른 모델이 있으면 그것을, 없으면 설치된 모델 중 가장 작은 것을 쓴다(명세 F1-4).
export function pickExplainModel(
  configured: unknown,
  installed: OllamaModelInfo[],
): string | null {
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim();
  }
  const sized = [...installed].sort(
    (a, b) =>
      (a.sizeBytes ?? Number.POSITIVE_INFINITY) -
        (b.sizeBytes ?? Number.POSITIVE_INFINITY) ||
      a.name.localeCompare(b.name),
  );
  return sized[0]?.name ?? null;
}

export class RecommendationExplainer {
  private readonly active = new Map<RecommendationId, AbortController>();

  constructor(private readonly deps: ExplainDeps) {}

  // Ollama로 만들지 못한 모든 경우(꺼짐, 무응답, 취소, 빈 응답, 쓸 모델 없음)는 템플릿으로 대체한다.
  async explain(
    recommendationId: RecommendationId,
    onChunk: (chunk: ExplanationChunk) => void,
  ): Promise<ExplanationResponse> {
    const rec = this.deps.getRecommendation(recommendationId);
    if (!rec) throw new RecommendationNotFoundError(recommendationId);

    // Gemini가 추천과 함께 요약을 만들었으면 그 요약이 설명이다(기능명세 F1-4). 스트리밍 없이 바로 돌려준다.
    if (rec.source === 'gemini' && rec.summary) {
      return { recommendationId, source: 'gemini', explanation: rec.summary };
    }

    const tags = rec.candidates.flatMap((c) =>
      c.ollamaTag === null ? [] : [c.ollamaTag],
    );
    const evidence = this.deps.findTestEvidence(tags);
    const template = (): ExplanationResponse => ({
      recommendationId,
      source: 'template',
      explanation: buildTemplateExplanation(rec, evidence),
    });
    if (rec.candidates.length === 0) return template();

    // 같은 추천을 다시 요청하면 이전 생성은 멈추고 새 요청만 이어간다.
    this.active.get(recommendationId)?.abort();
    const controller = new AbortController();
    this.active.set(recommendationId, controller);
    try {
      const model = await this.deps.resolveModel();
      if (!model || controller.signal.aborted) return template();
      const { response } = await this.deps.generateStream({
        model,
        prompt: buildExplainPrompt(rec, evidence),
        signal: controller.signal,
        onChunk: (text) => onChunk({ recommendationId, text }),
      });
      const explanation = response.trim();
      if (!explanation) return template();
      return { recommendationId, source: 'ollama', explanation };
    } catch (e) {
      if (controller.signal.aborted || e instanceof OllamaError) {
        return template();
      }
      throw e;
    } finally {
      if (this.active.get(recommendationId) === controller) {
        this.active.delete(recommendationId);
      }
    }
  }

  // 생성 중이면 멈추고 true, 아니면 false.
  cancel(recommendationId: RecommendationId): boolean {
    const controller = this.active.get(recommendationId);
    if (!controller) return false;
    controller.abort();
    return true;
  }
}
