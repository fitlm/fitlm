import { describe, expect, it } from 'vitest';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import {
  generateCustomItems,
  gradeCustomResponses,
  type CustomTestItem,
  type GenerateJson,
} from './model-test-custom';

// 실제 어댑터처럼 응답을 parse로 검증한다. parse가 던지면 BAD_RESPONSE로 바꾼다.
function fakeGemini(reply: unknown) {
  const requests: GeminiJsonRequest<unknown>[] = [];
  const generateJson: GenerateJson = async <T>(req: GeminiJsonRequest<T>) => {
    requests.push(req);
    try {
      return req.parse(reply);
    } catch (e) {
      throw new GeminiError('BAD_RESPONSE', '형식 오류', { cause: e });
    }
  };
  return { generateJson, requests };
}

const SUMMARY = '사내 위키 문서를 한국어로 세 줄 요약하고 싶다';

describe('generateCustomItems', () => {
  it('목적·문제 요약·문항 수만 보내고 custom-{순번} 문항을 돌려준다', async () => {
    const { generateJson, requests } = fakeGemini({
      items: [
        {
          question: ' 다음 글을 세 줄로 요약하세요: … ',
          rubric: '핵심 세 가지',
        },
        { question: '회의록을 요약하세요: …', rubric: '결정 사항 포함' },
      ],
    });

    const items = await generateCustomItems(generateJson, {
      apiKey: 'AIzaKEY',
      purpose: 'summarize',
      problemSummary: SUMMARY,
      itemCount: 2,
    });

    expect(items).toEqual([
      {
        id: 'custom-1',
        question: '다음 글을 세 줄로 요약하세요: …',
        rubric: '핵심 세 가지',
      },
      {
        id: 'custom-2',
        question: '회의록을 요약하세요: …',
        rubric: '결정 사항 포함',
      },
    ]);
    expect(JSON.parse(requests[0]!.input)).toEqual({
      purpose: 'summarize',
      problemSummary: SUMMARY,
      itemCount: 2,
    });
  });

  it('문항 수는 최대 10개이고, 더 많이 받으면 앞에서부터 쓴다', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      question: `Q${i + 1}`,
      rubric: 'R',
    }));
    const { generateJson, requests } = fakeGemini({ items: many });

    const items = await generateCustomItems(generateJson, {
      apiKey: 'k',
      purpose: 'general',
      problemSummary: SUMMARY,
      itemCount: 30,
    });

    expect(JSON.parse(requests[0]!.input).itemCount).toBe(10);
    expect(items.map((i) => i.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `custom-${i + 1}`),
    );
  });

  it.each([
    [{ items: [] }],
    [{ items: [{ question: '  ', rubric: 'R' }] }],
    [{ wrong: true }],
  ])('문항이 없거나 형식이 다르면 BAD_RESPONSE: %j', async (reply) => {
    const { generateJson } = fakeGemini(reply);

    await expect(
      generateCustomItems(generateJson, {
        apiKey: 'k',
        purpose: 'general',
        problemSummary: SUMMARY,
        itemCount: 3,
      }),
    ).rejects.toMatchObject({ reason: 'BAD_RESPONSE' });
  });
});

describe('gradeCustomResponses', () => {
  const ITEMS: CustomTestItem[] = [
    { id: 'custom-1', question: 'Q1', rubric: 'R1' },
    { id: 'custom-2', question: 'Q2', rubric: 'R2' },
  ];
  const grade = (itemId: string, scores: number[], reason = '이유') => ({
    itemId,
    accuracy: scores[0],
    completeness: scores[1],
    instruction: scores[2],
    fluency: scores[3],
    reason,
  });

  it('네 항목 평균을 소수 첫째 자리로 점수로 쓰고 이유를 남긴다', async () => {
    const { generateJson } = fakeGemini({
      grades: [
        grade('custom-1', [8, 7, 9, 8], ' 대체로 정확 '),
        grade('custom-2', [3, 4, 5, 5]),
      ],
    });

    const grades = await gradeCustomResponses(generateJson, {
      apiKey: 'k',
      items: ITEMS,
      responses: [
        { itemId: 'custom-1', responseText: 'A1' },
        { itemId: 'custom-2', responseText: 'A2' },
      ],
    });

    expect(grades).toEqual([
      {
        itemId: 'custom-1',
        score: 8,
        criteria: { accuracy: 8, completeness: 7, instruction: 9, fluency: 8 },
        reason: '대체로 정확',
      },
      {
        itemId: 'custom-2',
        // (3 + 4 + 5 + 5) / 4 = 4.25
        score: 4.3,
        criteria: { accuracy: 3, completeness: 4, instruction: 5, fluency: 5 },
        reason: '이유',
      },
    ]);
  });

  it('문항·채점 기준·응답만 보내고 추론 모델의 <think> 풀이는 지운다', async () => {
    const { generateJson, requests } = fakeGemini({ grades: [] });

    await gradeCustomResponses(generateJson, {
      apiKey: 'k',
      items: ITEMS,
      responses: [
        { itemId: 'custom-1', responseText: '<think>길게 고민</think>최종 답' },
      ],
    });

    expect(JSON.parse(requests[0]!.input)).toEqual({
      items: [
        {
          itemId: 'custom-1',
          question: 'Q1',
          rubric: 'R1',
          response: '최종 답',
        },
      ],
    });
  });

  it('범위 밖 점수는 0~10으로 자르고, 보내지 않은 문항·중복은 버린다', async () => {
    const { generateJson } = fakeGemini({
      grades: [
        grade('custom-1', [12, 10, 10, -2]),
        grade('custom-1', [0, 0, 0, 0]),
        grade('custom-9', [5, 5, 5, 5]),
      ],
    });

    const grades = await gradeCustomResponses(generateJson, {
      apiKey: 'k',
      items: ITEMS,
      responses: [{ itemId: 'custom-1', responseText: 'A1' }],
    });

    expect(grades).toEqual([
      expect.objectContaining({
        itemId: 'custom-1',
        score: 7.5,
        criteria: {
          accuracy: 10,
          completeness: 10,
          instruction: 10,
          fluency: 0,
        },
      }),
    ]);
  });

  it('채점할 응답이 없으면 Gemini를 부르지 않는다', async () => {
    const { generateJson, requests } = fakeGemini({ grades: [] });

    await expect(
      gradeCustomResponses(generateJson, {
        apiKey: 'k',
        items: ITEMS,
        responses: [],
      }),
    ).resolves.toEqual([]);
    expect(requests).toHaveLength(0);
  });
});
