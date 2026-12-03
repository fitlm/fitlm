import { describe, expect, it } from 'vitest';
import {
  OllamaError,
  type OllamaGenerateRequest,
  type OllamaGenerateResult,
} from '../adapters/ollama';
import type { TestItem } from './model-test-scoring';
import {
  normalizeOllamaTag,
  TestModelNotInstalledError,
  TestRunInProgressError,
  TestRunInputError,
  TestRunner,
  type TestItemResult,
  type TestRunnerDeps,
  type TestRunProgress,
} from './model-test-runner';

function item(n: number, answer = 'B', purpose = 'general'): TestItem {
  return {
    id: `q${n}`,
    purpose,
    benchmark: 'mmlu',
    question: `Q${n}`,
    choices: ['w', 'x', 'y', 'z'],
    answer,
  };
}

const ITEMS = [item(1, 'B'), item(2, 'C'), item(3, 'A', 'coding')];

type Generate = (req: OllamaGenerateRequest) => Promise<OllamaGenerateResult>;

function answer(letter: string): OllamaGenerateResult {
  return { response: letter, evalCount: 10, evalDurationNs: 500_000_000 };
}

function setup(overrides: { generate?: Generate; installed?: string[] } = {}) {
  const saved: TestItemResult[] = [];
  const progress: TestRunProgress[] = [];
  const finished: { status: string; finishedAt: string }[] = [];
  const created: unknown[] = [];
  let clock = 0;

  const deps: TestRunnerDeps = {
    listInstalledModels: async () =>
      overrides.installed ?? ['qwen2.5:7b', 'llama3.1:latest'],
    getTestItems: async () => ITEMS,
    generate: overrides.generate ?? (async () => answer('B')),
    store: {
      createRun: async (run) => {
        created.push(run);
        return 7;
      },
      saveItemResult: async (_runId, result) => {
        saved.push(result);
      },
      finishRun: async (_runId, status, finishedAt) => {
        finished.push({ status, finishedAt });
      },
    },
    onProgress: (p) => progress.push(p),
    // generate 한 번마다 250ms가 흐른 것처럼 보이게 한다.
    monotonicNow: () => (clock += 250),
    now: () => new Date('2026-12-02T00:00:00.000Z'),
  };
  return { runner: new TestRunner(deps), saved, progress, finished, created };
}

// 취소·동시 실행 시나리오에서 generate가 끝나는 시점을 테스트가 정한다.
function controllableGenerate() {
  const calls: {
    req: OllamaGenerateRequest;
    resolve: (r: OllamaGenerateResult) => void;
  }[] = [];
  const generate: Generate = (req) =>
    new Promise((resolve, reject) => {
      calls.push({ req, resolve });
      req.signal?.addEventListener('abort', () => reject(req.signal?.reason));
    });
  return { generate, calls };
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('normalizeOllamaTag', () => {
  it.each([
    ['llama3.1', 'llama3.1:latest'],
    ['llama3.1:8b', 'llama3.1:8b'],
    [' qwen2.5:7b ', 'qwen2.5:7b'],
    ['registry.local:5000/team/model', 'registry.local:5000/team/model:latest'],
  ])('%j → %j', (input, expected) => {
    expect(normalizeOllamaTag(input)).toBe(expected);
  });
});

describe('TestRunner.start', () => {
  it('모델을 순서대로 실행해 문항별 결과를 저장하고 진행률을 보낸다', async () => {
    const order: string[] = [];
    const { runner, saved, progress, finished, created } = setup({
      generate: async (req) => {
        order.push(`${req.model}:${req.prompt.split('\n')[0]}`);
        return answer('B');
      },
    });

    const { runId, finished: done } = await runner.start({
      modelTags: ['qwen2.5:7b', 'llama3.1'],
      purpose: 'general',
    });

    expect(runId).toBe(7);
    await expect(done).resolves.toBe('done');
    expect(created).toEqual([
      {
        purpose: 'general',
        mode: 'benchmark',
        sessionId: null,
        modelTags: ['qwen2.5:7b', 'llama3.1'],
        itemIds: ['q1', 'q2'],
        startedAt: '2026-12-02T00:00:00.000Z',
      },
    ]);
    // 두 모델을 섞지 않고 한 모델의 문항을 모두 끝낸 뒤 다음 모델로 넘어간다.
    expect(order).toEqual([
      'qwen2.5:7b:Q1',
      'qwen2.5:7b:Q2',
      'llama3.1:Q1',
      'llama3.1:Q2',
    ]);
    expect(saved[0]).toEqual({
      itemId: 'q1',
      question: 'Q1',
      ollamaTag: 'qwen2.5:7b',
      isCorrect: true,
      answer: 'B',
      score: 10,
      judgeReason: null,
      latencyMs: 250,
      tokensPerSec: 20,
      responseText: 'B',
      error: null,
    });
    expect(saved.map((r) => r.isCorrect)).toEqual([true, false, true, false]);
    // 기본 테스트는 정답 10·오답 0
    expect(saved.map((r) => r.score)).toEqual([10, 0, 10, 0]);
    expect(progress).toEqual([
      { runId: 7, ollamaTag: 'qwen2.5:7b', done: 1, total: 2 },
      { runId: 7, ollamaTag: 'qwen2.5:7b', done: 2, total: 2 },
      { runId: 7, ollamaTag: 'llama3.1', done: 1, total: 2 },
      { runId: 7, ollamaTag: 'llama3.1', done: 2, total: 2 },
    ]);
    expect(finished).toEqual([
      { status: 'done', finishedAt: '2026-12-02T00:00:00.000Z' },
    ]);
    expect(runner.activeRunId).toBeNull();
  });

  it('itemCount만큼만 실행한다', async () => {
    const { runner, saved } = setup();

    const { finished } = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
      itemCount: 1,
    });
    await finished;

    expect(saved.map((r) => r.itemId)).toEqual(['q1']);
  });

  it('설치되지 않은 모델이 있으면 실행을 만들지 않고 TEST_MODEL_NOT_INSTALLED', async () => {
    const { runner, created } = setup();

    const error = await runner
      .start({ modelTags: ['qwen2.5:7b', 'gemma3:4b'], purpose: 'general' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TestModelNotInstalledError);
    expect(error).toMatchObject({
      code: 'TEST_MODEL_NOT_INSTALLED',
      missingTags: ['gemma3:4b'],
    });
    expect(created).toEqual([]);
    expect(runner.activeRunId).toBeNull();
  });

  it.each([
    [{ modelTags: [], purpose: 'general' }],
    [{ modelTags: ['  '], purpose: 'general' }],
    [{ modelTags: ['qwen2.5:7b'], purpose: ' ' }],
    [{ modelTags: ['qwen2.5:7b'], purpose: 'general', itemCount: 0 }],
    [{ modelTags: ['qwen2.5:7b'], purpose: 'unknown' }],
    [{ modelTags: ['qwen2.5:7b'], purpose: 'general', sessionId: 0 }],
    // 맞춤 테스트는 아직 구현 전이라 직접 지정하면 막는다
    [
      {
        modelTags: ['qwen2.5:7b'],
        purpose: 'general',
        mode: 'custom' as const,
      },
    ],
  ])('입력이 잘못되면 VALIDATION_ERROR: %j', async (input) => {
    const { runner } = setup();

    await expect(runner.start(input)).rejects.toBeInstanceOf(TestRunInputError);
  });

  it.each([['auto' as const], ['benchmark' as const], [undefined]])(
    'mode %s는 기본 테스트로 정하고 세션 id를 실행에 남긴다',
    async (mode) => {
      const { runner, created } = setup();

      const started = await runner.start({
        modelTags: ['qwen2.5:7b'],
        purpose: 'general',
        mode,
        sessionId: 3,
      });

      expect(started.mode).toBe('benchmark');
      expect(created[0]).toMatchObject({ mode: 'benchmark', sessionId: 3 });
      await started.finished;
    },
  );

  it('중복된 모델 태그는 한 번만 실행한다', async () => {
    const { runner, created } = setup();

    const { finished } = await runner.start({
      modelTags: ['qwen2.5:7b', 'qwen2.5:7b'],
      purpose: 'general',
    });
    await finished;

    expect(created[0]).toMatchObject({ modelTags: ['qwen2.5:7b'] });
  });

  it('실행 중에 다시 시작하면 TEST_RUN_IN_PROGRESS', async () => {
    const { generate, calls } = controllableGenerate();
    const { runner } = setup({ generate });

    const first = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    await expect(
      runner.start({ modelTags: ['qwen2.5:7b'], purpose: 'general' }),
    ).rejects.toMatchObject({ code: 'TEST_RUN_IN_PROGRESS', activeRunId: 7 });

    runner.cancel(first.runId);
    await first.finished;
    expect(calls).toHaveLength(1);
  });

  it('사전 확인 중에 들어온 두 번째 요청도 막는다', async () => {
    const { runner } = setup();

    const first = runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    const second = runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });

    await expect(second).rejects.toBeInstanceOf(TestRunInProgressError);
    await (
      await first
    ).finished;
  });
});

describe('TestRunner 실패·취소', () => {
  it('타임아웃 문항은 실패로 저장하고 다음 문항을 계속한다', async () => {
    let call = 0;
    const { runner, saved, progress } = setup({
      generate: async () => {
        call += 1;
        if (call === 1) throw new OllamaError('OLLAMA_TIMEOUT', '응답 없음');
        return answer('C');
      },
    });

    const { finished } = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });

    await expect(finished).resolves.toBe('done');
    expect(saved).toEqual([
      {
        itemId: 'q1',
        question: 'Q1',
        ollamaTag: 'qwen2.5:7b',
        isCorrect: false,
        answer: null,
        score: null,
        judgeReason: null,
        latencyMs: null,
        tokensPerSec: null,
        responseText: null,
        error: 'OLLAMA_TIMEOUT',
      },
      expect.objectContaining({ itemId: 'q2', isCorrect: true, error: null }),
    ]);
    expect(progress.map((p) => p.done)).toEqual([1, 2]);
  });

  it('Ollama 연결이 끊기면 실행 전체를 failed로 끝낸다', async () => {
    const { runner, saved, finished } = setup({
      generate: async () => {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
      },
    });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });

    await expect(run.finished).resolves.toBe('failed');
    expect(saved).toEqual([]);
    expect(finished.map((f) => f.status)).toEqual(['failed']);
    expect(runner.activeRunId).toBeNull();
  });

  it('결과 저장이 실패해도 finished는 reject되지 않고 failed', async () => {
    const { runner } = setup();
    const broken = new TestRunner({
      listInstalledModels: async () => ['m:latest'],
      getTestItems: async () => ITEMS,
      generate: async () => answer('B'),
      store: {
        createRun: async () => 1,
        saveItemResult: async () => {
          throw new Error('disk full');
        },
        finishRun: async () => {
          throw new Error('disk full');
        },
      },
      onProgress: () => {},
    });

    const run = await broken.start({ modelTags: ['m'], purpose: 'general' });

    await expect(run.finished).resolves.toBe('failed');
    expect(broken.activeRunId).toBeNull();
    expect(runner.activeRunId).toBeNull();
  });

  it('취소하면 진행 중인 요청을 중단하고 cancelled로 끝낸다', async () => {
    const { generate, calls } = controllableGenerate();
    const { runner, saved, finished } = setup({ generate });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b', 'llama3.1'],
      purpose: 'general',
    });
    calls[0]?.resolve(answer('B'));
    await flush();
    expect(calls).toHaveLength(2);

    expect(runner.cancel(run.runId)).toBe(true);

    await expect(run.finished).resolves.toBe('cancelled');
    expect(calls[1]?.req.signal?.aborted).toBe(true);
    // 취소 전에 끝난 문항만 남는다.
    expect(saved.map((r) => r.itemId)).toEqual(['q1']);
    expect(finished.map((f) => f.status)).toEqual(['cancelled']);
    expect(runner.activeRunId).toBeNull();
  });

  it('실행 중이 아닌 runId 취소는 false', async () => {
    const { runner } = setup();

    expect(runner.cancel(7)).toBe(false);
    const run = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    expect(runner.cancel(8)).toBe(false);
    await run.finished;
    expect(runner.cancel(7)).toBe(false);
  });

  it('끝난 뒤에는 새 실행을 시작할 수 있다', async () => {
    const { runner } = setup();

    await (
      await runner.start({ modelTags: ['qwen2.5:7b'], purpose: 'general' })
    ).finished;
    const second = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });

    await expect(second.finished).resolves.toBe('done');
  });
});
