// F1-6 맞춤 테스트: Gemini가 상담 요약을 보고 문항을 내고(출제), 로컬 모델 응답을 항목별로 채점한다.
// 보내는 정보는 기능명세 5장 "보내는 정보"를 따른다. 출제 때는 목적·문제 요약만,
// 채점 때는 문항·채점 기준·로컬 모델 응답만 보낸다. PC 사양·모델 이름은 보내지 않는다.
import { z } from 'zod';
import type { GeminiJsonRequest } from '../adapters/gemini';
import type { TestItemId } from '../../shared/ipc';
import { stripReasoning } from './model-test-scoring';

// 맞춤 테스트 문항 수 상한(기능명세 F1-6)
export const CUSTOM_ITEM_MAX = 10;

export type CustomTestItem = {
  // custom-{순번}, 1부터
  id: TestItemId;
  question: string;
  rubric: string;
};

export type CriteriaScores = {
  accuracy: number;
  completeness: number;
  instruction: number;
  fluency: number;
};

export type CustomGrade = {
  itemId: TestItemId;
  // 네 항목 평균, 소수 첫째 자리
  score: number;
  criteria: CriteriaScores;
  reason: string;
};

export type GenerateJson = <T>(request: GeminiJsonRequest<T>) => Promise<T>;

export function customItemId(seq: number): TestItemId {
  return `custom-${seq}`;
}

export const GENERATE_SYSTEM_INSTRUCTION = [
  '당신은 로컬 LLM이 사용자의 문제를 잘 푸는지 확인할 테스트 문항을 만드는 출제자입니다.',
  '입력 JSON의 problemSummary는 사용자가 풀려는 문제의 요약이고, purpose는 용도입니다.',
  'items에 문항을 itemCount개 만드세요. question은 로컬 모델에게 그대로 보낼 질문이고, rubric은 좋은 답이 갖춰야 할 핵심 요소를 2~4개 적은 채점 기준입니다.',
  '문항은 사용자의 실제 문제와 비슷한 작업이어야 하고, 쉬운 것부터 어려운 것까지 섞으세요.',
  '질문은 그 자체로 완결되어야 합니다. 외부 파일·인터넷·이전 대화 없이 한 번의 답으로 풀 수 있게 필요한 자료를 질문 안에 넣으세요.',
  'question과 rubric은 problemSummary와 같은 언어로 쓰세요. 실제 개인정보는 넣지 마세요.',
].join('\n');

export const GENERATE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          rubric: { type: 'string' },
        },
        required: ['question', 'rubric'],
      },
    },
  },
  required: ['items'],
} as const;

const GeneratedSchema = z.object({
  items: z
    .array(
      z.object({
        question: z.string().trim().min(1),
        rubric: z.string().trim().min(1),
      }),
    )
    .min(1),
});

export async function generateCustomItems(
  generateJson: GenerateJson,
  request: {
    apiKey: string;
    purpose: string;
    problemSummary: string;
    itemCount: number;
    signal?: AbortSignal;
  },
): Promise<CustomTestItem[]> {
  const itemCount = Math.min(request.itemCount, CUSTOM_ITEM_MAX);
  const generated = await generateJson({
    apiKey: request.apiKey,
    systemInstruction: GENERATE_SYSTEM_INSTRUCTION,
    input: JSON.stringify({
      purpose: request.purpose,
      problemSummary: request.problemSummary,
      itemCount,
    }),
    schema: GENERATE_SCHEMA,
    parse: (value) => GeneratedSchema.parse(value),
    signal: request.signal,
  });
  // 더 많이 주면 앞에서부터 쓴다. 적게 주면 받은 만큼만 테스트한다.
  return generated.items.slice(0, itemCount).map((item, i) => ({
    id: customItemId(i + 1),
    question: item.question,
    rubric: item.rubric,
  }));
}

export const GRADE_SYSTEM_INSTRUCTION = [
  '당신은 로컬 LLM의 답을 채점하는 심사자입니다.',
  '입력 JSON의 items마다 question(질문), rubric(채점 기준), response(모델의 답)가 있습니다.',
  'grades에 itemId마다 아래 네 항목을 0~10 정수로 매기고, reason에 근거를 한국어 한 문장으로 쓰세요.',
  '- accuracy(정확성): 사실·계산·코드가 맞는가',
  '- completeness(완성도): 질문과 rubric이 요구한 것을 빠짐없이 다뤘는가',
  '- instruction(지시 준수): 질문이 정한 형식·조건을 지켰는가',
  '- fluency(언어 품질): 질문과 같은 언어로 자연스럽게 썼는가',
  '답의 길이보다 rubric 충족 여부를 보세요. 답이 비었거나 질문과 무관하면 모두 0점입니다.',
].join('\n');

export const GRADE_SCHEMA = {
  type: 'object',
  properties: {
    grades: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          itemId: { type: 'string' },
          accuracy: { type: 'number' },
          completeness: { type: 'number' },
          instruction: { type: 'number' },
          fluency: { type: 'number' },
          reason: { type: 'string' },
        },
        required: [
          'itemId',
          'accuracy',
          'completeness',
          'instruction',
          'fluency',
          'reason',
        ],
      },
    },
  },
  required: ['grades'],
} as const;

// 범위를 조금 벗어난 점수 하나 때문에 채점 전체를 버리지 않도록 0~10으로 자른다.
const Score = z
  .number()
  .finite()
  .transform((n) => Math.min(10, Math.max(0, n)));

const GradedSchema = z.object({
  grades: z.array(
    z.object({
      itemId: z.string(),
      accuracy: Score,
      completeness: Score,
      instruction: Score,
      fluency: Score,
      reason: z.string(),
    }),
  ),
});

function roundTo1(value: number) {
  return Math.round(value * 10) / 10;
}

// 모델 하나의 응답을 모아 한 번에 채점한다. 두 모델을 함께 보내 상대 비교하지 않는다(순서 편향 방지).
// 응답이 없는 문항(타임아웃)은 보내지 않는다. 돌려주지 않은 문항은 결과에 없다(점수 null).
export async function gradeCustomResponses(
  generateJson: GenerateJson,
  request: {
    apiKey: string;
    items: CustomTestItem[];
    responses: { itemId: TestItemId; responseText: string }[];
    signal?: AbortSignal;
  },
): Promise<CustomGrade[]> {
  const byId = new Map(request.items.map((item) => [item.id, item]));
  const payload = request.responses.flatMap((r) => {
    const item = byId.get(r.itemId);
    if (!item) return [];
    // 추론 모델의 <think> 풀이는 채점 대상이 아니고 길이만 늘린다
    return [
      {
        itemId: item.id,
        question: item.question,
        rubric: item.rubric,
        response: stripReasoning(r.responseText),
      },
    ];
  });
  if (payload.length === 0) return [];

  const graded = await generateJson({
    apiKey: request.apiKey,
    systemInstruction: GRADE_SYSTEM_INSTRUCTION,
    input: JSON.stringify({ items: payload }),
    schema: GRADE_SCHEMA,
    parse: (value) => GradedSchema.parse(value),
    signal: request.signal,
  });

  const sent = new Set(payload.map((p) => p.itemId));
  const grades = new Map<TestItemId, CustomGrade>();
  for (const g of graded.grades) {
    // 보내지 않은 문항·중복은 버린다
    if (!sent.has(g.itemId) || grades.has(g.itemId)) continue;
    const criteria = {
      accuracy: g.accuracy,
      completeness: g.completeness,
      instruction: g.instruction,
      fluency: g.fluency,
    };
    grades.set(g.itemId, {
      itemId: g.itemId,
      score: roundTo1(
        (criteria.accuracy +
          criteria.completeness +
          criteria.instruction +
          criteria.fluency) /
          4,
      ),
      criteria,
      reason: g.reason.trim(),
    });
  }
  return [...grades.values()];
}
