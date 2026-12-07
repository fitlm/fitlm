import { LocalModelBusyError } from '../services/local-model-lock';
import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import type { TestResultQueries } from '../services/model-test-results';
import {
  TestModelNotInstalledError,
  TestRunInProgressError,
  TestRunInputError,
  TestSessionNotFoundError,
  type StartedTestRun,
  type TestRunInput,
} from '../services/model-test-runner';
import { createTestHandlers, type TestHandlerDeps } from './test-handlers';

const RUN = {
  runId: 5,
  purpose: 'general',
  mode: 'benchmark' as const,
  fallbackReason: null,
  sessionId: null,
  modelTags: ['a:7b'],
  status: 'done' as const,
  startedAt: '2026-12-03T00:00:00.000Z',
  finishedAt: '2026-12-03T00:01:00.000Z',
};

const queries: TestResultQueries = {
  getRun: (id) => (id === 5 ? RUN : null),
  listRuns: () => [RUN],
  getResults: () => [],
};

function deps(
  start: (input: TestRunInput) => Promise<StartedTestRun> = async () => ({
    runId: 5,
    mode: 'benchmark',
    finished: Promise.resolve('done'),
  }),
  cancel: (runId: number) => boolean = () => false,
): TestHandlerDeps {
  return { runner: { start, cancel }, queries };
}

const VALID = { modelTags: ['a:7b'], purpose: 'general' };

describe('test:run', () => {
  it('검증한 입력으로 실행을 시작하고 runId와 정해진 방식을 돌려준다', async () => {
    const received: TestRunInput[] = [];
    const handlers = createTestHandlers(
      deps(async (input) => {
        received.push(input);
        return {
          runId: 5,
          mode: 'benchmark',
          finished: Promise.resolve('done'),
        };
      }),
    );

    const input = { ...VALID, itemCount: 3, mode: 'auto', sessionId: 2 };
    const res = await handlers.run(input);

    expect(res).toEqual({ ok: true, data: { runId: 5, mode: 'benchmark' } });
    expect(received).toEqual([input]);
  });

  it.each([
    [undefined],
    [{ purpose: 'general' }],
    [{ modelTags: [], purpose: 'general' }],
    [{ modelTags: [''], purpose: 'general' }],
    [{ modelTags: ['a'], purpose: '' }],
    [{ ...VALID, itemCount: 0 }],
    [{ ...VALID, itemCount: 2.5 }],
    [{ ...VALID, extra: true }],
    [{ ...VALID, mode: 'fast' }],
    [{ ...VALID, sessionId: 0 }],
    [{ ...VALID, sessionId: 1.5 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    const res = await createTestHandlers(deps()).run(raw);

    expect(res).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it.each([
    [new TestRunInputError('문항 없음'), 'VALIDATION_ERROR'],
    [new TestModelNotInstalledError(['x:1b']), 'TEST_MODEL_NOT_INSTALLED'],
    [new TestRunInProgressError(4), 'TEST_RUN_IN_PROGRESS'],
    [new LocalModelBusyError('solve'), 'LOCAL_MODEL_BUSY'],
    [new TestSessionNotFoundError(9), 'SESSION_NOT_FOUND'],
    [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    [new OllamaError('OLLAMA_TIMEOUT', '느림'), 'OLLAMA_TIMEOUT'],
    [new Error('예상 못 함'), 'INTERNAL_ERROR'],
  ])('실행기 예외 %s → %s', async (error, code) => {
    const handlers = createTestHandlers(
      deps(async () => {
        throw error;
      }),
    );

    await expect(handlers.run(VALID)).resolves.toMatchObject({
      ok: false,
      code,
    });
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR', async () => {
    await expect(createTestHandlers(null).run(VALID)).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('test:run:cancel', () => {
  it('실행 중인 실행을 취소한다', async () => {
    const cancelled: number[] = [];
    const handlers = createTestHandlers(
      deps(undefined, (runId) => {
        cancelled.push(runId);
        return true;
      }),
    );

    await expect(handlers.cancel({ runId: 7 })).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(cancelled).toEqual([7]);
  });

  it('이미 끝난 실행 취소는 성공으로 본다', async () => {
    await expect(
      createTestHandlers(deps()).cancel({ runId: 5 }),
    ).resolves.toEqual({ ok: true, data: null });
  });

  it('없는 실행이면 TEST_RUN_NOT_FOUND', async () => {
    await expect(
      createTestHandlers(deps()).cancel({ runId: 99 }),
    ).resolves.toMatchObject({ ok: false, code: 'TEST_RUN_NOT_FOUND' });
  });

  it.each([[undefined], [{ runId: '5' }], [{ runId: 0 }], [{ runId: 1.5 }]])(
    '잘못된 입력 %j는 VALIDATION_ERROR',
    async (raw) => {
      await expect(
        createTestHandlers(deps()).cancel(raw),
      ).resolves.toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    },
  );
});

describe('test:getResult / test:listRuns', () => {
  it('결과를 조회한다', async () => {
    const res = await createTestHandlers(deps()).getResult({ runId: 5 });

    expect(res).toMatchObject({
      ok: true,
      data: { runId: 5, status: 'done', models: [{ ollamaTag: 'a:7b' }] },
    });
  });

  it('없는 실행이면 TEST_RUN_NOT_FOUND', async () => {
    await expect(
      createTestHandlers(deps()).getResult({ runId: 99 }),
    ).resolves.toMatchObject({ ok: false, code: 'TEST_RUN_NOT_FOUND' });
  });

  it('조회 중 예외는 INTERNAL_ERROR로 감싼다', async () => {
    const broken: TestHandlerDeps = {
      ...deps(),
      queries: {
        ...queries,
        getRun: () => {
          throw new Error('disk');
        },
        listRuns: () => {
          throw new Error('disk');
        },
      },
    };
    const handlers = createTestHandlers(broken);

    await expect(handlers.getResult({ runId: 5 })).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
    await expect(handlers.listRuns()).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });

  it('실행 목록을 items로 감싸 돌려준다', async () => {
    const res = await createTestHandlers(deps()).listRuns();

    expect(res).toMatchObject({ ok: true, data: { items: [{ runId: 5 }] } });
  });
});
