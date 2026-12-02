// F1-8 테스트 결과로 최종 모델 결정. Gemini가 고르고, 못 쓰면 규칙(정답률 → 속도 → 응답 시간)으로 정한다.
// 추천 기록·테스트 결과·키·Gemini 호출·저장은 주입받아 네트워크·DB 없이 테스트한다.
import { z } from 'zod';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import type {
  DecisionResponse,
  FallbackReason,
  RecommendationId,
  TestItemResult,
  TestModelSummary,
  TestRunId,
} from '../../shared/ipc';
import { summarizeModels } from './model-test-metrics';
import type { TestRunRecord } from './model-test-results';
import { normalizeOllamaTag } from './model-test-runner';
import {
  RecommendationNotFoundError,
  type RecommendationRecord,
} from './recommend-explain';

export class DecisionRunNotFoundError extends Error {
  readonly code = 'TEST_RUN_NOT_FOUND';

  constructor(runId: TestRunId) {
    super(`runId=${runId}`);
    this.name = 'DecisionRunNotFoundError';
  }
}

// 실행이 끝나지 않았거나(running) 정상 완료가 아니면(cancelled·failed) 결정할 수 없다.
export class DecisionRunNotReadyError extends Error {
  readonly code: 'TEST_RUN_IN_PROGRESS' | 'VALIDATION_ERROR';

  constructor(run: TestRunRecord) {
    super(`runId=${run.runId} 상태가 ${run.status}`);
    this.name = 'DecisionRunNotReadyError';
    this.code =
      run.status === 'running' ? 'TEST_RUN_IN_PROGRESS' : 'VALIDATION_ERROR';
  }
}

export type DecisionRecord = Omit<DecisionResponse, 'chosen' | 'ranking'> & {
  chosenOllamaTag: string;
  chosenModelId: string | null;
  ranking: DecisionResponse['ranking'];
  createdAt: string;
};

export type DecideDeps = {
  getRecommendation: (id: RecommendationId) => RecommendationRecord | null;
  getRun: (runId: TestRunId) => TestRunRecord | null;
  getResults: (runId: TestRunId) => TestItemResult[];
  // 저장된 Gemini 키. 없으면 null(규칙으로 대체, NO_KEY).
  loadKey: () => string | null;
  generateJson: <T>(request: GeminiJsonRequest<T>) => Promise<T>;
  saveDecision: (decision: DecisionRecord) => void;
  now?: () => Date;
};

function hasAnswers(s: TestModelSummary) {
  return s.total > 0 && s.avgLatencyMs !== null;
}

// 응답을 하나도 받지 못한 모델은 맨 뒤. 그다음 정답률 → 평균 토큰/초 → 평균 응답 시간 순.
export function rankByTestResults(
  summaries: TestModelSummary[],
): TestModelSummary[] {
  return [...summaries].sort(
    (a, b) =>
      Number(hasAnswers(b)) - Number(hasAnswers(a)) ||
      b.accuracyPct - a.accuracyPct ||
      (b.avgTokensPerSec ?? -1) - (a.avgTokensPerSec ?? -1) ||
      (a.avgLatencyMs ?? Number.POSITIVE_INFINITY) -
        (b.avgLatencyMs ?? Number.POSITIVE_INFINITY),
  );
}

export function ruleReason(top: TestModelSummary): string {
  if (!hasAnswers(top)) {
    return '테스트에서 응답을 받은 모델이 없어 첫 번째 모델을 골랐습니다.';
  }
  const speed =
    top.avgTokensPerSec === null ? '' : `, 평균 ${top.avgTokensPerSec} 토큰/초`;
  return `정답률 ${top.accuracyPct}%(${top.correct}/${top.total})로 가장 높고${speed}입니다.`;
}

// 보내는 정보는 기능명세 5장 목록으로 제한한다. CPU 모델명·경로·문항/응답 원문은 넣지 않는다.
const HardwareSummarySchema = z.object({
  availableBytes: z.number().optional(),
  memoryType: z.string().optional(),
  ramBytes: z.number().optional(),
  os: z.string().optional(),
  gpus: z.array(z.object({ name: z.string() })).optional(),
});

export function buildDecisionInput(
  rec: RecommendationRecord,
  summaries: TestModelSummary[],
): string {
  const hw = HardwareSummarySchema.safeParse(rec.hardware);
  const hardware = hw.success
    ? {
        availableBytes: hw.data.availableBytes ?? null,
        memoryType: hw.data.memoryType ?? null,
        ramBytes: hw.data.ramBytes ?? null,
        os: hw.data.os ?? null,
        gpus: hw.data.gpus?.map((g) => g.name) ?? [],
      }
    : null;
  return JSON.stringify({
    request: {
      purpose: rec.purpose,
      language: rec.language,
      contextLength: rec.contextLength,
    },
    hardware,
    candidates: rec.candidates.map((c) => ({
      modelId: c.modelId,
      name: c.modelName,
      quantization: c.quantization,
      ollamaTag: c.ollamaTag,
      requiredBytes: c.requiredBytes,
      usagePct: c.usagePct,
      status: c.status,
      leaderboardScore: c.score,
    })),
    testResults: summaries.map((s) => ({
      ollamaTag: s.ollamaTag,
      correct: s.correct,
      total: s.total,
      accuracyPct: s.accuracyPct,
      avgLatencyMs: s.avgLatencyMs,
      avgTokensPerSec: s.avgTokensPerSec,
    })),
  });
}

export const DECISION_SYSTEM_INSTRUCTION = [
  '당신은 사용자가 자기 PC에서 쓸 로컬 LLM을 고르도록 돕는 도우미입니다.',
  '입력 JSON의 testResults는 사용자 PC에서 같은 문항으로 직접 테스트한 결과입니다.',
  'testResults에 있는 ollamaTag 중에서만 하나를 골라 chosenOllamaTag에 넣고, 이유를 한국어 1~3문장으로 쓰세요.',
  'ranking에는 testResults의 모든 ollamaTag를 추천 순서대로 넣고 각각 한국어 한 문장 이유를 쓰세요.',
  '입력에 없는 수치를 지어내지 마세요. 정답률과 속도, 메모리 여유(usagePct, status)를 함께 고려하세요.',
].join('\n');

export const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    chosenOllamaTag: { type: 'string' },
    reason: { type: 'string' },
    ranking: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ollamaTag: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['ollamaTag', 'reason'],
      },
    },
  },
  required: ['chosenOllamaTag', 'reason', 'ranking'],
} as const;

const GeminiDecisionSchema = z.object({
  chosenOllamaTag: z.string().min(1),
  reason: z.string().trim().min(1),
  ranking: z.array(
    z.object({ ollamaTag: z.string().min(1), reason: z.string() }),
  ),
});

type GeminiDecision = z.infer<typeof GeminiDecisionSchema>;

// Gemini가 테스트하지 않은 태그를 고르거나 일부를 빠뜨려도, 결과는 항상 테스트한 태그 전체를 담게 맞춘다.
function applyGeminiDecision(
  decision: GeminiDecision,
  testedTags: string[],
  ruleOrder: string[],
): { chosen: string; ranking: DecisionResponse['ranking'] } | null {
  const byKey = new Map(testedTags.map((t) => [normalizeOllamaTag(t), t]));
  const chosen = byKey.get(normalizeOllamaTag(decision.chosenOllamaTag));
  if (!chosen) return null;

  const ranking: DecisionResponse['ranking'] = [];
  const seen = new Set<string>();
  for (const entry of decision.ranking) {
    const tag = byKey.get(normalizeOllamaTag(entry.ollamaTag));
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    ranking.push({ ollamaTag: tag, reason: entry.reason.trim() || null });
  }
  for (const tag of ruleOrder) {
    if (!seen.has(tag)) ranking.push({ ollamaTag: tag, reason: null });
  }
  // 고른 모델이 순위 맨 앞에 오게 한다.
  ranking.sort(
    (a, b) => Number(b.ollamaTag === chosen) - Number(a.ollamaTag === chosen),
  );
  return { chosen, ranking };
}

function candidateModelId(
  rec: RecommendationRecord,
  ollamaTag: string,
): string | null {
  const key = normalizeOllamaTag(ollamaTag);
  return (
    rec.candidates.find(
      (c) => c.ollamaTag !== null && normalizeOllamaTag(c.ollamaTag) === key,
    )?.modelId ?? null
  );
}

export async function decideModel(
  deps: DecideDeps,
  input: { recommendationId: RecommendationId; runId: TestRunId },
): Promise<DecisionResponse> {
  const rec = deps.getRecommendation(input.recommendationId);
  if (!rec) throw new RecommendationNotFoundError(input.recommendationId);
  const run = deps.getRun(input.runId);
  if (!run) throw new DecisionRunNotFoundError(input.runId);
  if (run.status !== 'done') throw new DecisionRunNotReadyError(run);

  const summaries = summarizeModels(run.modelTags, deps.getResults(run.runId));
  const ruleOrder = rankByTestResults(summaries);
  const top = ruleOrder[0];
  if (!top) throw new DecisionRunNotReadyError(run);

  let source: DecisionResponse['source'] = 'rule';
  let fallbackReason: FallbackReason | null = null;
  let chosen = top.ollamaTag;
  let reason = ruleReason(top);
  let ranking: DecisionResponse['ranking'] = ruleOrder.map((s) => ({
    ollamaTag: s.ollamaTag,
    reason: null,
  }));

  const apiKey = deps.loadKey();
  if (!apiKey) {
    fallbackReason = 'NO_KEY';
  } else {
    try {
      const decision = await deps.generateJson({
        apiKey,
        systemInstruction: DECISION_SYSTEM_INSTRUCTION,
        input: buildDecisionInput(rec, summaries),
        schema: DECISION_SCHEMA,
        parse: (value) => GeminiDecisionSchema.parse(value),
      });
      const applied = applyGeminiDecision(
        decision,
        run.modelTags,
        ruleOrder.map((s) => s.ollamaTag),
      );
      if (applied) {
        source = 'gemini';
        chosen = applied.chosen;
        reason = decision.reason.trim();
        ranking = applied.ranking;
      } else {
        fallbackReason = 'BAD_RESPONSE';
      }
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      fallbackReason = e.reason;
    }
  }

  const response: DecisionResponse = {
    recommendationId: rec.id,
    runId: run.runId,
    source,
    fallbackReason,
    chosen: { ollamaTag: chosen, modelId: candidateModelId(rec, chosen) },
    reason,
    ranking,
  };
  deps.saveDecision({
    recommendationId: response.recommendationId,
    runId: response.runId,
    source,
    fallbackReason,
    reason,
    chosenOllamaTag: chosen,
    chosenModelId: response.chosen.modelId,
    ranking,
    createdAt: (deps.now ?? (() => new Date()))().toISOString(),
  });
  return response;
}
