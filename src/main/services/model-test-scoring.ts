// F1-6 테스트 문항 선택·프롬프트·채점. Ollama·DB에 의존하지 않는 순수 로직이다.

import type { TestItemId } from '../../shared/ipc';

export type { TestItemId } from '../../shared/ipc';

export type TestItem = {
  id: TestItemId;
  purpose: string;
  benchmark: string;
  question: string;
  // null이거나 비어 있으면 정답 문자열 문항이다.
  choices: string[] | null;
  // 객관식: 선택지 문자('B') 또는 선택지 텍스트. 주관식: 정답 문자열·숫자.
  answer: string;
};

export type ScoreResult = {
  isCorrect: boolean;
  // 응답에서 뽑은 답. 객관식은 선택지 문자, 뽑지 못하면 null.
  answer: string | null;
};

export const DEFAULT_ITEM_COUNT = 10;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function compareIds(a: TestItemId, b: TestItemId) {
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

// 같은 목적이면 매번 같은 문항이 나와야 실행 간 결과를 비교할 수 있으므로
// 무작위가 아니라 id 순으로 고른다.
export function selectTestItems(
  items: TestItem[],
  purpose: string,
  itemCount: number = DEFAULT_ITEM_COUNT,
): TestItem[] {
  if (!Number.isInteger(itemCount) || itemCount < 1) {
    throw new RangeError(`itemCount는 1 이상의 정수여야 함: ${itemCount}`);
  }
  return items
    .filter((item) => item.purpose === purpose)
    .sort((a, b) => compareIds(a.id, b.id))
    .slice(0, itemCount);
}

function isMultipleChoice(item: TestItem): item is TestItem & {
  choices: string[];
} {
  return item.choices !== null && item.choices.length > 0;
}

function assertChoiceCount(item: TestItem & { choices: string[] }) {
  if (item.choices.length > LETTERS.length) {
    throw new RangeError(`선택지가 너무 많음: itemId=${item.id}`);
  }
}

// 답을 문자 하나·최종 답 한 줄로 받도록 유도해야 자동 채점 정확도가 올라간다.
// 벤치마크 문항이 대부분 영어라 지시문도 영어로 둔다.
export function buildTestPrompt(item: TestItem): string {
  if (isMultipleChoice(item)) {
    assertChoiceCount(item);
    const options = item.choices
      .map((choice, i) => `${LETTERS[i]}. ${choice}`)
      .join('\n');
    return [
      item.question.trim(),
      '',
      options,
      '',
      'Answer with only the letter of the correct choice.',
      'Answer:',
    ].join('\n');
  }
  return [
    item.question.trim(),
    '',
    'Give only the final answer, without explanation.',
    'Answer:',
  ].join('\n');
}

// 추론 모델(qwen3, deepseek-r1 등)은 <think> 블록에 풀이를 먼저 쓴다.
// 풀이 속 선택지 언급을 답으로 오인하지 않도록 지운다.
export function stripReasoning(text: string): string {
  const withoutClosed = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // 닫히지 않은 블록은 출력이 잘린 것이므로 그 뒤에 답이 없다.
  const open = withoutClosed.search(/<think>/i);
  return (open === -1 ? withoutClosed : withoutClosed.slice(0, open)).trim();
}

function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[*_`"'“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!。]+$/, '')
    .trim();
}

function lastMatch(text: string, pattern: RegExp): RegExpExecArray | null {
  let last: RegExpExecArray | null = null;
  for (const m of text.matchAll(pattern)) last = m;
  return last;
}

// LaTeX 최종 답 표기. \boxed{\text{A}}처럼 중괄호가 한 겹 더 있는 경우까지 받는다.
const BOXED = /\\boxed\{((?:[^{}]|\{[^{}]*\})*)\}/g;
const LATEX_TEXT = /\\(?:text|textbf|mathrm|mathbf)\{([^{}]*)\}/g;

// 마지막 \boxed{} 안의 값. \text{A} 같은 글꼴 명령은 벗긴다. 없으면 null
function lastBoxed(text: string): string | null {
  const inner = lastMatch(text, BOXED)?.[1];
  return inner === undefined ? null : inner.replace(LATEX_TEXT, '$1').trim();
}

// 관사 "a"를 선택지 A로 읽지 않도록 소문자는 "(c)"처럼 괄호로 감싼 경우만 인정한다.
const EXPLICIT_ANSWER =
  /(?:[Aa]nswer\s*(?:is|:)|ANSWER\s*(?:IS|:)|정답\s*(?:은|는|:))\s*:?\s*(?:\(([A-Za-z])\)|([A-Z])(?![A-Za-z]))/g;

function correctChoiceIndex(item: TestItem & { choices: string[] }): number {
  const raw = item.answer.trim();
  const letterIndex = LETTERS.indexOf(raw.toUpperCase());
  if (
    raw.length === 1 &&
    letterIndex !== -1 &&
    letterIndex < item.choices.length
  ) {
    return letterIndex;
  }
  const target = normalizeText(raw);
  const textIndex = item.choices.findIndex((c) => normalizeText(c) === target);
  if (textIndex === -1) {
    throw new RangeError(`정답이 선택지에 없음: itemId=${item.id}`);
  }
  return textIndex;
}

export function extractChoice(
  response: string,
  choices: string[],
): number | null {
  const text = stripReasoning(response);
  const inRange = (letter: string) => {
    const i = LETTERS.indexOf(letter.toUpperCase());
    return i !== -1 && i < choices.length ? i : null;
  };

  // 0) "$\boxed{\text{A}}$", "\boxed{(d)}", "\boxed{Paris}"
  // 풀이를 길게 쓰는 모델은 선택지 A~D를 모두 언급해 아래 3)으로는 답을 못 정한다.
  // \boxed{}는 모델이 직접 밝힌 최종 답이므로 있으면 그것만 보고, 선택지로 읽을 수 없으면 null이다.
  const boxed = lastBoxed(text);
  if (boxed !== null) {
    const byText = choices.findIndex(
      (c) => normalizeText(c) === normalizeText(boxed),
    );
    if (byText !== -1) return byText;
    // \boxed{} 안에서는 소문자 "c"도 선택지로 인정한다. 다만 "a city"의 관사는 글자 뒤가
    // 공백이라 받지 않는다(글자 단독이거나 "B. Paris"처럼 .):가 붙어야 한다).
    const letter = /^\(?([A-Za-z])\)?(?=$|[.):])/.exec(boxed)?.[1];
    return letter === undefined ? null : inRange(letter);
  }

  // 1) "The answer is B", "Answer: (c)", "정답은 B"
  const explicit = lastMatch(text, EXPLICIT_ANSWER);
  const explicitLetter = explicit?.[1] ?? explicit?.[2];
  if (explicitLetter) {
    const i = inRange(explicitLetter);
    if (i !== null) return i;
  }

  // 2) "B", "B.", "(B) Paris"처럼 문자로 시작. "A cat..."의 관사 A는 제외한다.
  const leading = /^(?:\(([A-Z])\)|([A-Z])(?=$|[.):]))/.exec(text);
  const leadingLetter = leading?.[1] ?? leading?.[2];
  if (leadingLetter) {
    const i = inRange(leadingLetter);
    if (i !== null) return i;
  }

  // 3) 범위 안의 단독 대문자가 한 종류만 있을 때.
  // "A cat", "I think"의 관사·대명사는 선택지로 세지 않는다.
  const standalone = new Set<number>();
  for (const m of text.matchAll(/\b([A-Z])\b(\s+[a-z])?/g)) {
    const letter = m[1];
    if (letter === undefined) continue;
    if ((letter === 'A' || letter === 'I') && m[2] !== undefined) continue;
    const i = inRange(letter);
    if (i !== null) standalone.add(i);
  }
  if (standalone.size === 1) return [...standalone][0] ?? null;

  // 4) 문자 없이 선택지 텍스트만 답한 경우
  const normalized = normalizeText(text);
  const byText = choices.findIndex((c) => normalizeText(c) === normalized);
  return byText === -1 ? null : byText;
}

function parseNumber(text: string): number | null {
  const cleaned = text.replace(/[,$%\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

const FINAL_ANSWER_PATTERNS = [
  /####\s*(.+)/g,
  /(?:answer\s*(?:is|:)|정답\s*(?:은|는|:))\s*:?\s*(.+)/gi,
];

// 코드 블록 울타리 줄(```, ```python)
const CODE_FENCE_LINE = /^```/;

// 풀이를 길게 쓰는 모델이 많아 명시적 최종 답 표기를 우선하고, 없으면 마지막 줄을 쓴다.
// 답을 코드 블록에 담는 모델이 있어 울타리 줄은 마지막 줄로 고르지 않는다.
export function extractFinalAnswer(response: string): string | null {
  const text = stripReasoning(response);
  const boxed = lastBoxed(text);
  if (boxed) return boxed;
  for (const pattern of FINAL_ANSWER_PATTERNS) {
    const m = lastMatch(text, pattern);
    const value = m?.[1]?.split('\n')[0]?.trim();
    if (value) return value;
  }
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !CODE_FENCE_LINE.test(line));
  return lines.at(-1) ?? null;
}

const NUMBER_IN_TEXT = /-?\d[\d,]*(?:\.\d+)?/g;

// 정답이 따옴표로 감싼 파이썬 문자열(CRUXEval-O 등 코드 출력 문항)이면 그 안의 값
const QUOTED_LITERAL = /^(['"])([\s\S]*)\1$/;
const QUOTED_IN_TEXT = /(['"])((?:(?!\1)[^\n])*)\1/g;

function quotedLiteralValue(answer: string): string | null {
  return QUOTED_LITERAL.exec(answer.trim())?.[2] ?? null;
}

// 코드 출력은 대소문자·공백·기호가 답의 일부라 정규화하지 않고 그대로 비교한다.
// 모델이 따옴표를 붙였으면 마지막 따옴표 값을, 안 붙였으면 앞뒤 공백·백틱만 지운 값을 쓴다.
function matchesQuotedLiteral(extracted: string, expected: string): boolean {
  const quoted = lastMatch(extracted, QUOTED_IN_TEXT)?.[2];
  const actual = quoted ?? extracted.trim().replace(/^`+|`+$/g, '');
  return actual === expected;
}

function matchesStringAnswer(extracted: string, answer: string): boolean {
  const literal = quotedLiteralValue(answer);
  if (literal !== null) return matchesQuotedLiteral(extracted, literal);
  const expectedNumber = parseNumber(answer);
  if (expectedNumber !== null) {
    // "The total is $1,000." 같은 문장에서 마지막 숫자를 답으로 본다.
    const found = lastMatch(extracted, NUMBER_IN_TEXT)?.[0];
    const actual = found === undefined ? null : parseNumber(found);
    return actual !== null && Math.abs(actual - expectedNumber) < 1e-9;
  }
  return normalizeText(extracted) === normalizeText(answer);
}

export function scoreResponse(item: TestItem, response: string): ScoreResult {
  if (isMultipleChoice(item)) {
    assertChoiceCount(item);
    const expected = correctChoiceIndex(item);
    const picked = extractChoice(response, item.choices);
    return {
      isCorrect: picked === expected,
      answer: picked === null ? null : (LETTERS[picked] ?? null),
    };
  }
  const extracted = extractFinalAnswer(response);
  return {
    isCorrect:
      extracted !== null && matchesStringAnswer(extracted, item.answer),
    answer: extracted,
  };
}
