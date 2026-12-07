// F1-6 기본 테스트 문항 기준 데이터(docs/db-schema.md 5.3). 원본은 모두 MIT 라이선스다.
// - general: MMLU(cais/mmlu) 10개 과목에서 과목별 test 분할 첫 문항
// - coding: CRUXEval-O(cruxeval-org/cruxeval) sample_0부터, 출력이 문자열·정수이고
//   함수가 12줄 이하인 첫 10개(공백뿐인 출력 제외). 리스트 출력은 표기 차이로 오채점돼 뺐다.
import { z } from 'zod';
import type { TestItem } from '../services/model-test-scoring';
import raw from './test-items.json';

const SLUG = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const TestItemSchema = z
  .strictObject({
    id: z.string().regex(SLUG, 'kebab-case slug'),
    purpose: z.string().min(1),
    benchmark: z.string().min(1),
    question: z.string().min(1),
    choices: z.array(z.string().min(1)).min(2).max(LETTERS.length).nullable(),
    answer: z.string().min(1),
  })
  // 객관식 정답은 선택지 문자로 통일한다(5.3).
  .refine(
    (item) =>
      item.choices === null ||
      (item.answer.length === 1 &&
        LETTERS.indexOf(item.answer) !== -1 &&
        LETTERS.indexOf(item.answer) < item.choices.length),
    {
      message: '객관식 answer는 선택지 범위 안의 문자여야 함',
      path: ['answer'],
    },
  );

export const TestItemsSchema = z
  .array(TestItemSchema)
  .refine((items) => new Set(items.map((i) => i.id)).size === items.length, {
    message: '문항 id 중복',
  });

// 빌드에 포함되는 데이터라 앱 실행 중 바뀌지 않는다. 처음 한 번만 검증한다.
let cached: TestItem[] | null = null;

export function loadTestItems(): TestItem[] {
  cached ??= TestItemsSchema.parse(raw);
  return cached;
}

export async function getTestItems(purpose: string): Promise<TestItem[]> {
  return loadTestItems().filter((item) => item.purpose === purpose);
}
