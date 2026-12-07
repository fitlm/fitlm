// test:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import {
  getTestRunResult,
  listTestRunResults,
  type TestResultQueries,
} from '../services/model-test-results';
import {
  TestModelNotInstalledError,
  TestRunInProgressError,
  TestRunInputError,
  TestSessionNotFoundError,
  type TestRunner,
} from '../services/model-test-runner';
import { LocalModelBusyError } from '../services/local-model-lock';
import type {
  IpcResult,
  TestRunId,
  TestRunMode,
  TestRunResult,
} from '../../shared/ipc';
import { fail, ok } from './result';

export const TestRunInputSchema = z.strictObject({
  modelTags: z.array(z.string().min(1)).min(1),
  purpose: z.string().min(1),
  itemCount: z.number().int().min(1).optional(),
  mode: z.enum(['auto', 'custom', 'benchmark']).optional(),
  sessionId: z.number().int().positive().optional(),
});

const RunIdInputSchema = z.strictObject({
  runId: z.number().int().positive(),
});

export type TestHandlerDeps = {
  runner: Pick<TestRunner, 'start' | 'cancel'>;
  queries: TestResultQueries;
};

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

function validationError<T>(error: z.ZodError): IpcResult<T> {
  return fail('VALIDATION_ERROR', z.prettifyError(error));
}

function runNotFound<T>(runId: TestRunId): IpcResult<T> {
  return fail('TEST_RUN_NOT_FOUND', `runId=${runId}`);
}

// 실행기가 던지는 예외를 명세 9장 에러 코드로 바꾼다.
function toRunError(e: unknown): IpcResult<never> {
  if (e instanceof TestRunInputError) return fail(e.code, e.message);
  if (e instanceof TestModelNotInstalledError) return fail(e.code, e.message);
  if (e instanceof TestRunInProgressError) return fail(e.code, e.message);
  if (e instanceof LocalModelBusyError) return fail(e.code, e.message);
  if (e instanceof TestSessionNotFoundError) return fail(e.code, e.message);
  if (e instanceof OllamaError) return fail(e.code, e.message);
  log.error('테스트 시작 실패', e);
  return fail('INTERNAL_ERROR', '테스트를 시작하지 못했습니다');
}

export function createTestHandlers(deps: TestHandlerDeps | null) {
  return {
    async run(
      raw: unknown,
    ): Promise<IpcResult<{ runId: TestRunId; mode: TestRunMode }>> {
      const input = TestRunInputSchema.safeParse(raw);
      if (!input.success) return validationError(input.error);
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        const { runId, mode } = await deps.runner.start(input.data);
        return ok({ runId, mode });
      } catch (e) {
        return toRunError(e);
      }
    },

    async cancel(raw: unknown): Promise<IpcResult<null>> {
      const input = RunIdInputSchema.safeParse(raw);
      if (!input.success) return validationError(input.error);
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      const { runId } = input.data;
      if (deps.runner.cancel(runId)) return ok(null);
      try {
        // 이미 끝난 실행의 취소는 결과가 같으므로 성공으로 본다.
        return deps.queries.getRun(runId) ? ok(null) : runNotFound(runId);
      } catch (e) {
        log.error('테스트 취소 확인 실패', e);
        return fail('INTERNAL_ERROR', '테스트를 취소하지 못했습니다');
      }
    },

    async getResult(raw: unknown): Promise<IpcResult<TestRunResult>> {
      const input = RunIdInputSchema.safeParse(raw);
      if (!input.success) return validationError(input.error);
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        const result = getTestRunResult(deps.queries, input.data.runId);
        return result ? ok(result) : runNotFound(input.data.runId);
      } catch (e) {
        log.error('테스트 결과 조회 실패', e);
        return fail('INTERNAL_ERROR', '테스트 결과를 불러오지 못했습니다');
      }
    },

    async listRuns(): Promise<IpcResult<{ items: TestRunResult[] }>> {
      if (!deps) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(listTestRunResults(deps.queries));
      } catch (e) {
        log.error('테스트 실행 목록 조회 실패', e);
        return fail('INTERNAL_ERROR', '테스트 실행 목록을 불러오지 못했습니다');
      }
    },
  };
}
