// F1-7 테스트 결과 조회. 모델별 요약은 저장하지 않고 문항 결과로 매번 계산한다.
import type {
  TestItemResult,
  TestRunId,
  TestRunResult,
  TestRunStatus,
} from '../../shared/ipc';
import { summarizeModels } from './model-test-metrics';

export type TestRunRecord = {
  runId: TestRunId;
  purpose: string;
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
