import type { TestModelSummary } from '../../../shared/ipc';

const answered = (s: TestModelSummary) =>
  s.total > 0 && s.avgLatencyMs !== null;
const scored = (s: TestModelSummary) => answered(s) && s.avgScore !== null;

// "우세" 배지를 붙일 모델. Main의 F1-8 대체 규칙(rankByTestResults)과 같은 순서:
// 점수 있음 → 응답 있음 → 평균 점수 → 토큰/초 → 응답 시간. 완전히 같으면 배지를 붙이지 않는다
export function leaderTag(models: TestModelSummary[]): string | null {
  if (models.length < 2) return null;
  const cmp = (a: TestModelSummary, b: TestModelSummary) =>
    Number(scored(b)) - Number(scored(a)) ||
    Number(answered(b)) - Number(answered(a)) ||
    (b.avgScore ?? -1) - (a.avgScore ?? -1) ||
    (b.avgTokensPerSec ?? -1) - (a.avgTokensPerSec ?? -1) ||
    (a.avgLatencyMs ?? Infinity) - (b.avgLatencyMs ?? Infinity);
  const [first, second] = [...models].sort(cmp);
  return cmp(first, second) === 0 ? null : first.ollamaTag;
}
