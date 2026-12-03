// F1-7 테스트 결과 조회. 모델별 요약은 저장하지 않고 문항 결과로 매번 계산한다.
import type {
  FallbackReason,
  TestItemResult,
  TestModelSummary,
  TestRunId,
  TestRunMode,
  TestRunResult,
  TestRunStatus,
} from '../../shared/ipc';
import { summarizeModels } from './model-test-metrics';
import { normalizeOllamaTag } from './model-test-runner';

export type TestRunRecord = {
  runId: TestRunId;
  purpose: string;
  mode: TestRunMode;
  fallbackReason: FallbackReason | null;
  sessionId: number | null;
  modelTags: string[];
  status: TestRunStatus;
  startedAt: string;
  finishedAt: string | null;
};

export type TestResultQueries = {
  getRun: (runId: TestRunId) => TestRunRecord | null;
  listRuns: () => TestRunRecord[];
  getResults: (runId: TestRunId) => TestItemResult[];
};

export function buildTestRunResult(
  run: TestRunRecord,
  items: TestItemResult[],
): TestRunResult {
  return {
    runId: run.runId,
    purpose: run.purpose,
    mode: run.mode,
    fallbackReason: run.fallbackReason,
    sessionId: run.sessionId,
    status: run.status,
    models: summarizeModels(run.modelTags, items),
    items,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

export function getTestRunResult(
  queries: TestResultQueries,
  runId: TestRunId,
): TestRunResult | null {
  const run = queries.getRun(runId);
  return run ? buildTestRunResult(run, queries.getResults(runId)) : null;
}

// 최신순. 명세의 응답 형식대로 문항 결과까지 포함한다.
export function listTestRunResults(queries: TestResultQueries): {
  items: TestRunResult[];
} {
  return {
    items: queries
      .listRuns()
      .map((run) => buildTestRunResult(run, queries.getResults(run.runId))),
  };
}

// F1-4 설명 근거. 태그마다 그 태그를 포함한 가장 최근 완료(done) 실행의 요약을 고른다.
// "llama3.1"과 "llama3.1:latest"를 같은 모델로 보고, 결과의 ollamaTag는 요청한 표기로 돌려준다.
export function findLatestModelSummaries(
  queries: TestResultQueries,
  ollamaTags: string[],
): TestModelSummary[] {
  const wanted = new Map<string, string>();
  for (const tag of ollamaTags) wanted.set(normalizeOllamaTag(tag), tag);

  const found: TestModelSummary[] = [];
  for (const run of queries.listRuns()) {
    if (wanted.size === 0) break;
    if (run.status !== 'done') continue;
    const matches = run.modelTags.filter((tag) =>
      wanted.has(normalizeOllamaTag(tag)),
    );
    if (matches.length === 0) continue;
    const summaries = summarizeModels(
      run.modelTags,
      queries.getResults(run.runId),
    );
    for (const tag of matches) {
      const key = normalizeOllamaTag(tag);
      const requested = wanted.get(key);
      const summary = summaries.find((s) => s.ollamaTag === tag);
      if (requested === undefined || !summary || summary.total === 0) continue;
      found.push({ ...summary, ollamaTag: requested });
      wanted.delete(key);
    }
  }
  return found;
}
