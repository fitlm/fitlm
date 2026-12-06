import { describe, expect, it } from 'vitest';
import {
  buildTestPrompt,
  extractChoice,
  extractFinalAnswer,
  scoreResponse,
  selectTestItems,
  stripReasoning,
  type TestItem,
} from './model-test-scoring';

const CHOICES = ['Berlin', 'Paris', 'Madrid', 'Rome'];

function mcq(overrides: Partial<TestItem> = {}): TestItem {
  return {
    id: 'mmlu-1',
    purpose: 'general',
    benchmark: 'mmlu',
    question: 'What is the capital of France?',
    choices: CHOICES,
    answer: 'B',
    ...overrides,
  };
}

function open(answer: string, overrides: Partial<TestItem> = {}): TestItem {
  return {
    id: 'gsm8k-1',
    purpose: 'math',
    benchmark: 'gsm8k',
    question: 'How many?',
    choices: null,
    answer,
    ...overrides,
  };
}

describe('selectTestItems', () => {
  const items = [
    mcq({ id: 'q10' }),
    mcq({ id: 'q2' }),
    mcq({ id: 'q3', purpose: 'coding' }),
    mcq({ id: 'q1' }),
  ];

  it('목적이 같은 문항을 id 순으로 itemCount개 고른다', () => {
    expect(selectTestItems(items, 'general', 2).map((i) => i.id)).toEqual([
      'q1',
      'q2',
    ]);
  });

  it('id 안의 숫자는 자릿수가 달라도 크기 순으로 정렬한다', () => {
    const stringIds = [mcq({ id: 'mmlu-10' }), mcq({ id: 'mmlu-2' })];
    expect(selectTestItems(stringIds, 'general').map((i) => i.id)).toEqual([
      'mmlu-2',
      'mmlu-10',
    ]);
  });

  it('문항이 itemCount보다 적으면 있는 만큼만 돌려준다', () => {
    expect(selectTestItems(items, 'general')).toHaveLength(3);
    expect(selectTestItems(items, 'unknown')).toEqual([]);
  });

  it('itemCount가 1 이상의 정수가 아니면 RangeError', () => {
    expect(() => selectTestItems(items, 'general', 0)).toThrow(RangeError);
    expect(() => selectTestItems(items, 'general', 1.5)).toThrow(RangeError);
  });
});

describe('buildTestPrompt', () => {
  it('객관식은 선택지에 문자를 붙이고 문자만 답하도록 지시한다', () => {
    expect(buildTestPrompt(mcq())).toBe(
      [
        'What is the capital of France?',
        '',
        'A. Berlin',
        'B. Paris',
        'C. Madrid',
        'D. Rome',
        '',
        'Answer with only the letter of the correct choice.',
        'Answer:',
      ].join('\n'),
    );
  });

  it('주관식은 최종 답만 쓰도록 지시한다', () => {
    expect(buildTestPrompt(open('42'))).toContain('Give only the final answer');
  });

  it('선택지가 26개를 넘으면 RangeError', () => {
    const many = Array.from({ length: 27 }, (_, i) => `c${i}`);
    expect(() => buildTestPrompt(mcq({ choices: many }))).toThrow(RangeError);
  });
});

describe('stripReasoning', () => {
  it('<think> 블록을 지운다', () => {
    expect(stripReasoning('<think>maybe A? no, C</think>\nB')).toBe('B');
  });

  it('닫히지 않은 <think> 이후는 답이 없는 것으로 본다', () => {
    expect(stripReasoning('<think>A or B... (출력 잘림)')).toBe('');
  });
});

describe('extractChoice', () => {
  it.each([
    ['B', 1],
    ['B.', 1],
    ['(B) Paris', 1],
    ['B) Paris', 1],
    ['The answer is C.', 2],
    ['Answer: (d)', 3],
    ['정답은 B', 1],
    ['Let me think. A is wrong. The answer is B', 1],
    ['I think the correct choice is D', 3],
    ['Paris', 1],
    ['**paris**', 1],
    ['<think>The answer is A</think>The answer is C', 2],
  ])('%j → %i', (response, expected) => {
    expect(extractChoice(response, CHOICES)).toBe(expected);
  });

  // 풀이를 길게 쓰는 모델(qwen3 등)은 "문자만 답하라"를 무시하고 LaTeX \boxed{}로 최종 답을 쓴다.
  // 풀이에서 A~D를 모두 언급하므로 단독 대문자로는 답을 정할 수 없다.
  it.each([
    // qwen3:1.7b 실제 응답의 끝부분 형식(2026-12-07)
    [
      'Option C and D do not apply. B is too broad.\n\n---\n\n**Correct Answer:**  \n$\\boxed{\\text{A}}$',
      0,
    ],
    [
      'A is right, B and C are wrong, D is unrelated.\n\n**Final Answer:**  \n$\\boxed{\\text{A}}$',
      0,
    ],
    ['A, C and D are weaker than B.\n\n$$\n\\boxed{B}\n$$', 1],
    ['\\boxed{(d)}', 3],
    ['\\boxed{c}', 2],
    ['\\boxed{\\textbf{B. Paris}}', 1],
    ['\\boxed{Paris}', 1],
    ['First guess \\boxed{A}, but after checking: \\boxed{C}', 2],
    ['<think>\\boxed{A}</think>The answer is C', 2],
  ])('\\boxed{} 최종 답 %j → %i', (response, expected) => {
    expect(extractChoice(response, CHOICES)).toBe(expected);
  });

  it.each([
    'The answer is a city in Europe.',
    'A city in Europe.',
    'Either B or C',
    'The answer is E',
    '\\boxed{E}',
    '\\boxed{}',
    'A or B? \\boxed{a city}',
    '',
  ])('답을 확정할 수 없으면 null: %j', (response) => {
    expect(extractChoice(response, CHOICES)).toBeNull();
  });
});

describe('extractFinalAnswer', () => {
  it.each([
    ['The total is \\boxed{42}.', '42'],
    ['The answer is $\\boxed{\\text{Paris}}$', 'Paris'],
    ['step 1...\n#### 1,000', '1,000'],
    ['So the answer is 7 apples.\nDone.', '7 apples.'],
    ['계산하면\n정답: 15', '15'],
    ['first line\n\n  last line  \n', 'last line'],
    ["```python\n'POO'\n```", "'POO'"],
    ["The result is:\n```\n'POO'\n```\n", "'POO'"],
  ])('%j → %j', (response, expected) => {
    expect(extractFinalAnswer(response)).toBe(expected);
  });

  it('빈 응답이면 null', () => {
    expect(extractFinalAnswer('  \n ')).toBeNull();
    expect(extractFinalAnswer('<think>...')).toBeNull();
    expect(extractFinalAnswer('```\n```')).toBeNull();
  });
});

describe('scoreResponse', () => {
  it('객관식 정답이면 선택지 문자와 함께 정답 처리', () => {
    expect(scoreResponse(mcq(), 'The answer is B')).toEqual({
      isCorrect: true,
      answer: 'B',
    });
  });

  it('객관식 오답이면 고른 문자를 남긴다', () => {
    expect(scoreResponse(mcq(), 'C')).toEqual({
      isCorrect: false,
      answer: 'C',
    });
  });

  it('답을 뽑지 못하면 오답이고 answer는 null', () => {
    expect(scoreResponse(mcq(), 'I am not sure.')).toEqual({
      isCorrect: false,
      answer: null,
    });
  });

  it('객관식 정답이 선택지 텍스트로 저장돼 있어도 채점한다', () => {
    expect(scoreResponse(mcq({ answer: 'paris' }), 'B').isCorrect).toBe(true);
  });

  it('정답이 선택지에 없으면 문항 데이터 오류로 RangeError', () => {
    expect(() => scoreResponse(mcq({ answer: 'London' }), 'B')).toThrow(
      RangeError,
    );
    expect(() => scoreResponse(mcq({ answer: 'E' }), 'B')).toThrow(RangeError);
  });

  it('숫자 정답은 쉼표·통화 기호·소수점 표기 차이를 무시한다', () => {
    expect(scoreResponse(open('1000'), '#### $1,000').isCorrect).toBe(true);
    expect(scoreResponse(open('42'), 'The answer is 42.0').isCorrect).toBe(
      true,
    );
    expect(scoreResponse(open('-3'), 'Answer: -3').isCorrect).toBe(true);
    expect(scoreResponse(open('42'), 'Answer: 43').isCorrect).toBe(false);
  });

  it('숫자 정답인데 숫자가 없으면 오답', () => {
    expect(scoreResponse(open('42'), 'Answer: forty-two').isCorrect).toBe(
      false,
    );
  });

  it('문자열 정답은 대소문자·따옴표·끝 마침표를 무시하고 비교한다', () => {
    expect(scoreResponse(open('Paris'), 'Answer: "paris".')).toEqual({
      isCorrect: true,
      answer: '"paris".',
    });
    expect(
      scoreResponse(open('Paris'), 'Answer: Paris, France').isCorrect,
    ).toBe(false);
  });

  it('따옴표로 감싼 파이썬 문자열 정답은 대소문자·공백·기호까지 그대로 비교한다', () => {
    const literal = (answer: string) =>
      open(answer, { benchmark: 'cruxeval-o', purpose: 'coding' });

    expect(scoreResponse(literal("'UppEr'"), "'UppEr'").isCorrect).toBe(true);
    // 따옴표 종류가 달라도 같은 문자열
    expect(scoreResponse(literal("'UppEr'"), '"UppEr"').isCorrect).toBe(true);
    // 대소문자가 다르면 다른 출력
    expect(scoreResponse(literal("'UppEr'"), "'upper'").isCorrect).toBe(false);
    // 기호·공백도 답의 일부
    expect(scoreResponse(literal("',saw'"), "'saw'").isCorrect).toBe(false);
    expect(scoreResponse(literal("'a b'"), "'a  b'").isCorrect).toBe(false);
  });

  it('파이썬 문자열 정답은 설명 문장·코드 블록·따옴표 없는 답에서도 값을 찾는다', () => {
    const literal = open("'POO'", { benchmark: 'cruxeval-o' });

    expect(
      scoreResponse(literal, "The function returns 'POO'.").isCorrect,
    ).toBe(true);
    expect(scoreResponse(literal, '`POO`').isCorrect).toBe(true);
    expect(scoreResponse(literal, "```python\n'POO'\n```").isCorrect).toBe(
      true,
    );
    expect(scoreResponse(literal, 'Answer: POO').isCorrect).toBe(true);
    expect(scoreResponse(literal, "f('   OOP   ') = 'OOP'").isCorrect).toBe(
      false,
    );
  });
});
