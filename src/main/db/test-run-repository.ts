import type { DatabaseSync } from 'node:sqlite';
import type {
  TestResultQueries,
  TestRunRecord,
} from '../services/model-test-results';
import type {
  FinishedTestRunStatus,
  TestRunStore,
} from '../services/model-test-runner';
import type {
  TestItemResult,
  TestRunId,
  TestRunStatus,
} from '../../shared/ipc';
import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
  type Row,
} from './rows';

export type TestRunRepository = TestRunStore &
  TestResultQueries & {
    // 앱이 실행 중 종료돼 running으로 남은 실행을 failed로 닫는다. 닫은 개수를 돌려준다.
    failInterruptedRuns: (finishedAt: string) => number;
  };

const STATUSES: readonly TestRunStatus[] = [
  'running',
  'done',
  'cancelled',
  'failed',
];

function readStatus(row: Row): TestRunStatus {
  const value = readString(row, 'status');
  const status = STATUSES.find((s) => s === value);
  if (!status) throw new Error(`알 수 없는 test_runs.status: ${value}`);
  return status;
}

function readStringArray(row: Row, column: string): string[] {
  const parsed: unknown = JSON.parse(readString(row, column));
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === 'string')) {
    throw new Error(`${column}가 문자열 배열이 아님`);
  }
  return parsed;
}

function toRun(row: Row): TestRunRecord {
  return {
    runId: readNumber(row, 'id'),
    purpose: readString(row, 'purpose'),
    modelTags: readStringArray(row, 'model_tags_json'),
    status: readStatus(row),
    startedAt: readString(row, 'started_at'),
    finishedAt: readNullableString(row, 'finished_at'),
  };
}

function toResult(row: Row): TestItemResult {
  const error = readNullableString(row, 'error');
  if (error !== null && error !== 'OLLAMA_TIMEOUT') {
    throw new Error(`알 수 없는 test_results.error: ${error}`);
  }
  return {
    itemId: readString(row, 'item_id'),
    ollamaTag: readString(row, 'ollama_tag'),
    isCorrect: readNumber(row, 'is_correct') === 1,
    answer: readNullableString(row, 'answer'),
    latencyMs: readNullableNumber(row, 'latency_ms'),
    tokensPerSec: readNullableNumber(row, 'tokens_per_sec'),
    responseText: readNullableString(row, 'response_text'),
    error,
  };
}

const RUN_COLUMNS =
  'id, purpose, model_tags_json, status, started_at, finished_at';

export function createTestRunRepository(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): TestRunRepository {
  const insertRun = db.prepare(
    `INSERT INTO test_runs (purpose, model_tags_json, item_ids_json, status, started_at)
     VALUES (?, ?, ?, 'running', ?)`,
  );
  const insertResult = db.prepare(
    `INSERT INTO test_results
       (run_id, item_id, ollama_tag, is_correct, answer, latency_ms,
        tokens_per_sec, response_text, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateFinished = db.prepare(
    'UPDATE test_runs SET status = ?, finished_at = ? WHERE id = ?',
  );
  const selectRun = db.prepare(
    `SELECT ${RUN_COLUMNS} FROM test_runs WHERE id = ?`,
  );
  const selectRuns = db.prepare(
    `SELECT ${RUN_COLUMNS} FROM test_runs ORDER BY started_at DESC, id DESC`,
  );
  const selectResults = db.prepare(
    `SELECT item_id, ollama_tag, is_correct, answer, latency_ms,
            tokens_per_sec, response_text, error
       FROM test_results WHERE run_id = ? ORDER BY id`,
  );
  const failRunning = db.prepare(
    `UPDATE test_runs SET status = 'failed', finished_at = ?
      WHERE status = 'running'`,
  );

  return {
    async createRun({ purpose, modelTags, itemIds, startedAt }) {
      const { lastInsertRowid } = insertRun.run(
        purpose,
        JSON.stringify(modelTags),
        JSON.stringify(itemIds),
        startedAt,
      );
      return Number(lastInsertRowid);
    },

    async saveItemResult(runId, result) {
      insertResult.run(
        runId,
        result.itemId,
        result.ollamaTag,
        result.isCorrect ? 1 : 0,
        result.answer,
        result.latencyMs,
        result.tokensPerSec,
        result.responseText,
        result.error,
        now().toISOString(),
      );
    },

    async finishRun(
      runId: TestRunId,
      status: FinishedTestRunStatus,
      finishedAt: string,
    ) {
      updateFinished.run(status, finishedAt, runId);
    },

    getRun(runId) {
      const row = selectRun.get(runId);
      return row ? toRun(row) : null;
    },

    listRuns() {
      return selectRuns.all().map(toRun);
    },

    getResults(runId) {
      return selectResults.all(runId).map(toResult);
    },

    failInterruptedRuns(finishedAt) {
      return Number(failRunning.run(finishedAt).changes);
    },
  };
}
