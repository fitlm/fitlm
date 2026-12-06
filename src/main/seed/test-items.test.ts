import { describe, expect, it } from 'vitest';
import { scoreResponse } from '../services/model-test-scoring';
import { getTestItems, loadTestItems, TestItemsSchema } from './test-items';

const valid = {
  id: 'mmlu-cs-0001',
  purpose: 'coding',
  benchmark: 'mmlu',
  question: 'Q?',
  choices: ['a', 'b', 'c', 'd'],
  answer: 'B',
};

describe('test-items.json', () => {
  it('배포되는 문항 데이터가 스키마를 통과한다', () => {
    expect(() => loadTestItems()).not.toThrow();
  });

  it('목적마다 기본 테스트 한 번 분량(10개)의 문항이 있다', () => {
    const count = (purpose: string) =>
      loadTestItems().filter((i) => i.purpose === purpose).length;

    expect(count('general')).toBe(10);
    expect(count('coding')).toBe(10);
  });

  it('모든 문항은 정답을 그대로 답하면 정답, 엉뚱한 답이면 오답으로 채점된다', () => {
    for (const item of loadTestItems()) {
      expect(scoreResponse(item, item.answer).isCorrect, item.id).toBe(true);
      expect(scoreResponse(item, 'Answer: ???').isCorrect, item.id).toBe(false);
    }
  });

  it('목적이 같은 문항만 돌려준다', async () => {
    const all = loadTestItems();
    const general = await getTestItems('general');

    expect(general).toEqual(all.filter((i) => i.purpose === 'general'));
  });
});

describe('TestItemsSchema', () => {
  it('객관식·주관식 문항을 받는다', () => {
    expect(
      TestItemsSchema.safeParse([
        valid,
        { ...valid, id: 'gsm8k-0001', choices: null, answer: '72' },
      ]).success,
    ).toBe(true);
  });

  it.each([
    ['id 중복', [valid, valid]],
    ['slug가 아닌 id', [{ ...valid, id: 'MMLU 1' }]],
    ['선택지 범위 밖 정답', [{ ...valid, answer: 'E' }]],
    ['선택지 텍스트 정답', [{ ...valid, answer: 'b' }]],
    ['선택지 1개', [{ ...valid, choices: ['a'] }]],
    ['빈 질문', [{ ...valid, question: '' }]],
    ['모르는 필드', [{ ...valid, extra: 1 }]],
  ])('%s는 거부한다', (_label, items) => {
    expect(TestItemsSchema.safeParse(items).success).toBe(false);
  });
});
