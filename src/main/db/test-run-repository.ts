import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './connection';
import type {
  TestResultQueries,
  TestRunRecord,
} from '../services/model-test-results';
import {
  TestSessionNotFoundError,
  type FinishedTestRunStatus,
  type TestRunStore,
} from '../services/model-test-runner';
import type {
  FallbackReason,
  TestItemId,
  TestFinishReason,
  TestItemResult,
  TestRunId,
  TestRunMode,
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

const MODES: readonly TestRunMode[] = ['custom', 'benchmark'];

const FALLBACK_REASONS: readonly FallbackReason[] = [
  'NO_KEY',
  'OFFLINE',
  'KEY_INVALID',
  'RATE_LIMITED',
  'TIMEOUT',
  'BAD_RESPONSE',
];

function readStatus(row: Row): TestRunStatus {
  const value = readString(row, 'status');
  const status = STATUSES.find((s) => s === value);
  if (!status) throw new Error(`알 수 없는 test_runs.status: ${value}`);
  return status;
}

function readMode(row: Row): TestRunMode {
  const value = readString(row, 'mode');
  const mode = MODES.find((m) => m === value);
  if (!mode) throw new Error(`알 수 없는 test_runs.mode: ${value}`);
  return mode;
}

function readFallbackReason(row: Row): FallbackReason | null {
  const value = readNullableString(row, 'fallback_reason');
  if (value === null) return null;
  const reason = FALLBACK_REASONS.find((r) => r === value);
  if (!reason) {
    throw new Error(`알 수 없는 test_runs.fallback_reason: ${value}`);
  }
  return reason;
}

function readNullableBoolean(row: Row, column: string): boolean | null {
  const value = readNullableNumber(row, column);
  return value === null ? null : value === 1;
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
    mode: readMode(row),
    fallbackReason: readFallbackReason(row),
    sessionId: readNullableNumber(row, 'session_id'),
    modelTags: readStringArray(row, 'model_tags_json'),
    status: readStatus(row),
    startedAt: readString(row, 'started_at'),
    finishedAt: readNullableString(row, 'finished_at'),
  };
}

function readFinishReason(row: Row): TestFinishReason | null {
  const value = readNullableString(row, 'finish_reason');
  if (value !== null && !FINISH_REASONS.includes(value as TestFinishReason)) {
    throw new Error(`알 수 없는 test_results.finish_reason: ${value}`);
  }
  return value as TestFinishReason | null;
}

const FINISH_REASONS: readonly TestFinishReason[] = ['stop', 'length', 'error'];

function toResult(
  row: Row,
  questionOf: (itemId: TestItemId) => string | null,
): TestItemResult {
  const error = readNullableString(row, 'error');
  if (error !== null && error !== 'OLLAMA_TIMEOUT') {
    throw new Error(`알 수 없는 test_results.error: ${error}`);
  }
  const itemId = readString(row, 'item_id');
  return {
    itemId,
    // 0003 이전 행은 question이 NULL이라 기준 데이터에서 채운다(docs/db-schema.md 6.8)
    question: readNullableString(row, 'question') ?? questionOf(itemId),
    ollamaTag: readString(row, 'ollama_tag'),
    isCorrect: readNullableBoolean(row, 'is_correct'),
    answer: readNullableString(row, 'answer'),
    score: readNullableNumber(row, 'score'),
    judgeReason: readNullableString(row, 'judge_reason'),
    latencyMs: readNullableNumber(row, 'latency_ms'),
    tokensPerSec: readNullableNumber(row, 'tokens_per_sec'),
    responseText: readNullableString(row, 'response_text'),
    error,
    finishReason: readFinishReason(row),
  };
}

const RUN_COLUMNS =
  'id, purpose, mode, fallback_reason, session_id, model_tags_json, status, started_at, finished_at';

// questionOf: question이 비어 있는 예전 행의 문항 원문을 기준 데이터에서 찾는다.
// db/가 seed/에 의존하지 않도록 호출하는 쪽(ipc/test.ts)에서 넘긴다.
export function createTestRunRepository(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
  questionOf: (itemId: TestItemId) => string | null = () => null,
): TestRunRepository {
  const insertRun = db.prepare(
    `INSERT INTO test_runs
       (purpose, mode, fallback_reason, session_id, model_tags_json, item_ids_json,
        status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`,
  );
  const selectSession = db.prepare('SELECT 1 FROM chat_sessions WHERE id = ?');
  const insertResult = db.prepare(
    `INSERT INTO test_results
       (run_id, item_id, ollama_tag, question, is_correct, answer, score,
        judge_reason, latency_ms, tokens_per_sec, response_text, error,
        finish_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateItems = db.prepare(
    `UPDATE test_runs SET mode = ?, fallback_reason = ?, item_ids_json = ?
      WHERE id = ?`,
  );
  const updateScore = db.prepare(
    `UPDATE test_results SET score = ?, judge_reason = ?
      WHERE run_id = ? AND ollama_tag = ? AND item_id = ?`,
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
    `SELECT item_id, question, ollama_tag, is_correct, answer, score,
            judge_reason, latency_ms, tokens_per_sec, response_text, error,
            finish_reason
       FROM test_results WHERE run_id = ? ORDER BY id`,
  );
  const failRunning = db.prepare(
    `UPDATE test_runs SET status = 'failed', finished_at = ?
      WHERE status = 'running'`,
  );

  return {
    async createRun({
      purpose,
      mode,
      fallbackReason,
      sessionId,
      modelTags,
      itemIds,
      startedAt,
    }) {
      // 외래 키 오류(INTERNAL_ERROR) 대신 명세의 SESSION_NOT_FOUND로 알리기 위해 먼저 확인한다
      if (sessionId !== null && !selectSession.get(sessionId)) {
        throw new TestSessionNotFoundError(sessionId);
      }
      const { lastInsertRowid } = insertRun.run(
        purpose,
        mode,
        fallbackReason,
        sessionId,
        JSON.stringify(modelTags),
        JSON.stringify(itemIds),
        startedAt,
      );
      return Number(lastInsertRowid);
    },

    async updateRunItems(runId, { mode, fallbackReason, itemIds }) {
      updateItems.run(mode, fallbackReason, JSON.stringify(itemIds), runId);
    },

    // 한 모델의 채점을 한 번에 반영해, 일부만 점수가 들어간 상태가 남지 않게 한다
    async saveItemScores(runId, ollamaTag, scores) {
      withTransaction(db, () => {
        for (const s of scores) {
          updateScore.run(s.score, s.judgeReason, runId, ollamaTag, s.itemId);
        }
      });
    },

    async saveItemResult(runId, result) {
      insertResult.run(
        runId,
        result.itemId,
        result.ollamaTag,
        result.question,
        result.isCorrect === null ? null : result.isCorrect ? 1 : 0,
        result.answer,
        result.score,
        result.judgeReason,
        result.latencyMs,
        result.tokensPerSec,
        result.responseText,
        result.error,
        result.finishReason,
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
      return selectResults.all(runId).map((row) => toResult(row, questionOf));
    },

    failInterruptedRuns(finishedAt) {
      return Number(failRunning.run(finishedAt).changes);
    },
  };
}
