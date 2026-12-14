import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import {
  OllamaError,
  type OllamaGenerateRequest,
  type OllamaGenerateResult,
} from '../adapters/ollama';
import { LocalModelBusyError, LocalModelLock } from './local-model-lock';
import { GENERATE_SYSTEM_INSTRUCTION } from './model-test-custom';
import type { TestItem } from './model-test-scoring';
import {
  normalizeOllamaTag,
  TestModelNotInstalledError,
  TestRunInProgressError,
  TestRunInputError,
  TestRunner,
  type CustomTestDeps,
  type ItemScoreUpdate,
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
  return {
    response: letter,
    evalCount: 10,
    evalDurationNs: 500_000_000,
    doneReason: 'stop',
  };
}

function setup(
  overrides: {
    generate?: Generate;
    loadModel?: TestRunnerDeps['loadModel'];
    installed?: string[];
    custom?: CustomTestDeps;
    items?: TestItem[];
    localModelLock?: LocalModelLock;
  } = {},
) {
  const saved: TestItemResult[] = [];
  const progress: TestRunProgress[] = [];
  const finished: { status: string; finishedAt: string }[] = [];
  const created: unknown[] = [];
  const updates: unknown[] = [];
  const scores: { ollamaTag: string; scores: ItemScoreUpdate[] }[] = [];
  let clock = 0;

  const deps: TestRunnerDeps = {
    listInstalledModels: async () =>
      overrides.installed ?? ['qwen2.5:7b', 'llama3.1:latest'],
    getTestItems: async () => overrides.items ?? ITEMS,
    generate: overrides.generate ?? (async () => answer('B')),
    loadModel: overrides.loadModel,
    custom: overrides.custom,
    localModelLock: overrides.localModelLock,
    store: {
      createRun: async (run) => {
        created.push(run);
        return 7;
      },
      updateRunItems: async (_runId, update) => {
        updates.push(update);
      },
      saveItemResult: async (_runId, result) => {
        saved.push(result);
      },
      saveItemScores: async (_runId, ollamaTag, s) => {
        scores.push({ ollamaTag, scores: s });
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
  return {
    runner: new TestRunner(deps),
    saved,
    progress,
    finished,
    created,
    updates,
    scores,
  };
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
        fallbackReason: null,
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
      finishReason: 'stop',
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
    // 맞춤 테스트를 직접 지정했는데 문제 요약이 있는 세션이 없으면 막는다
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

describe('TestRunner 로컬 모델 잠금', () => {
  it('해결 대화가 생성 중이면 LOCAL_MODEL_BUSY로 시작하지 않는다', async () => {
    const lock = new LocalModelLock();
    lock.acquire('solve');
    const { runner, created } = setup({ localModelLock: lock });

    await expect(
      runner.start({ modelTags: ['qwen2.5:7b'], purpose: 'general' }),
    ).rejects.toBeInstanceOf(LocalModelBusyError);
    expect(created).toEqual([]);
  });

  it('실행하는 동안 잠그고 끝나면 푼다', async () => {
    const lock = new LocalModelLock();
    const { generate, calls } = controllableGenerate();
    const { runner } = setup({ generate, localModelLock: lock });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    expect(lock.holder).toBe('test');
    expect(lock.holderUsing('qwen2.5:7b')).toBe('test');

    runner.cancel(run.runId);
    await run.finished;
    expect(calls.length).toBeGreaterThan(0);
    expect(lock.holder).toBeNull();
  });

  it('시작 전 확인에서 실패해도 잠금을 푼다', async () => {
    const lock = new LocalModelLock();
    const { runner } = setup({ installed: [], localModelLock: lock });

    await expect(
      runner.start({ modelTags: ['qwen2.5:7b'], purpose: 'general' }),
    ).rejects.toBeInstanceOf(TestModelNotInstalledError);
    expect(lock.holder).toBeNull();
  });
});

describe('TestRunner 실패·취소', () => {
  it('길이 제한으로 끊긴 응답은 finishReason length로 저장한다', async () => {
    const { runner, saved } = setup({
      generate: async () => ({ ...answer('C'), doneReason: 'length' }),
    });

    const { finished } = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    await finished;

    expect(saved.map((r) => r.finishReason)).toEqual(['length', 'length']);
  });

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
        finishReason: 'error',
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
        updateRunItems: async () => {},
        saveItemResult: async () => {
          throw new Error('disk full');
        },
        saveItemScores: async () => {},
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

// 채점 요청 입력({ items: [{ itemId, ... }] })에서 문항 id만 꺼낸다
const GradeInputSchema = z.object({
  items: z.array(z.object({ itemId: z.string() })),
});
function gradedItemIds(input: unknown): string[] {
  return GradeInputSchema.parse(input).items.map((i) => i.itemId);
}

describe('TestRunner 모델 예열', () => {
  it('모델마다 문항보다 먼저 한 번씩 메모리에 올린다', async () => {
    const order: string[] = [];
    const { runner, saved } = setup({
      loadModel: async (req) => {
        order.push(`load:${req.model}`);
      },
      generate: async (req) => {
        order.push(`gen:${req.model}`);
        return answer('B');
      },
    });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b', 'llama3.1'],
      purpose: 'general',
    });

    await expect(run.finished).resolves.toBe('done');
    expect(order).toEqual([
      'load:qwen2.5:7b',
      'gen:qwen2.5:7b',
      'gen:qwen2.5:7b',
      'load:llama3.1',
      'gen:llama3.1',
      'gen:llama3.1',
    ]);
    // 예열은 결과로 남기지 않는다
    expect(saved).toHaveLength(4);
  });

  it('예열이 시간 초과여도 문항은 그대로 실행한다', async () => {
    const { runner, saved } = setup({
      loadModel: async () => {
        throw new OllamaError('OLLAMA_TIMEOUT', '응답 없음');
      },
    });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });

    await expect(run.finished).resolves.toBe('done');
    expect(saved.map((r) => r.error)).toEqual([null, null]);
  });

  it('예열에서 Ollama 연결이 끊기면 실행 전체를 failed로 끝낸다', async () => {
    let generated = 0;
    const { runner, finished } = setup({
      loadModel: async () => {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
      },
      generate: async () => {
        generated += 1;
        return answer('B');
      },
    });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });

    await expect(run.finished).resolves.toBe('failed');
    expect(generated).toBe(0);
    expect(finished.map((f) => f.status)).toEqual(['failed']);
  });

  it('예열 중에 취소하면 문항을 실행하지 않고 cancelled로 끝낸다', async () => {
    let loadSignal: AbortSignal | undefined;
    let generated = 0;
    const { runner, saved } = setup({
      loadModel: (req) =>
        new Promise((_resolve, reject) => {
          loadSignal = req.signal;
          req.signal?.addEventListener('abort', () =>
            reject(req.signal?.reason),
          );
        }),
      generate: async () => {
        generated += 1;
        return answer('B');
      },
    });

    const run = await runner.start({
      modelTags: ['qwen2.5:7b'],
      purpose: 'general',
    });
    await flush();
    expect(runner.cancel(run.runId)).toBe(true);

    await expect(run.finished).resolves.toBe('cancelled');
    expect(loadSignal?.aborted).toBe(true);
    expect(generated).toBe(0);
    expect(saved).toEqual([]);
  });
});

describe('TestRunner 맞춤 테스트', () => {
  const SUMMARY = '회의록을 세 줄로 요약하고 싶다';
  const GENERATED = {
    items: [
      { question: '회의록 A를 요약하세요', rubric: '결정 사항' },
      { question: '회의록 B를 요약하세요', rubric: '담당자' },
    ],
  };

  // 출제·채점 요청을 지시문으로 구분해 각각의 응답을 돌려준다.
  function gemini(
    options: {
      key?: string | null;
      summary?: string | null;
      generateError?: GeminiError;
      gradeError?: GeminiError;
    } = {},
  ) {
    const requests: { kind: 'generate' | 'grade'; input: unknown }[] = [];
    const custom: CustomTestDeps = {
      loadKey: async () =>
        options.key === undefined ? 'AIzaKEY' : options.key,
      getProblemSummary: (id) =>
        id === 3
          ? options.summary === undefined
            ? SUMMARY
            : options.summary
          : null,
      generateJson: async <T>(req: GeminiJsonRequest<T>) => {
        const kind =
          req.systemInstruction === GENERATE_SYSTEM_INSTRUCTION
            ? 'generate'
            : 'grade';
        const input: unknown = JSON.parse(req.input);
        requests.push({ kind, input });
        if (kind === 'generate') {
          if (options.generateError) throw options.generateError;
          return req.parse(GENERATED);
        }
        if (options.gradeError) throw options.gradeError;
        return req.parse({
          grades: gradedItemIds(input).map((itemId) => ({
            itemId,
            accuracy: 8,
            completeness: 8,
            instruction: 6,
            fluency: 6,
            reason: `${itemId} 채점`,
          })),
        });
      },
    };
    return { custom, requests };
  }

  const START = {
    modelTags: ['qwen2.5:7b', 'llama3.1'],
    purpose: 'general',
    sessionId: 3,
  };

  it('세션 요약과 키가 있으면 Gemini가 낸 문항으로 돌리고 모델별로 따로 채점한다', async () => {
    const prompts: string[] = [];
    const { custom, requests } = gemini();
    const { runner, created, updates, saved, scores, finished } = setup({
      custom,
      generate: async (req) => {
        prompts.push(`${req.model}|${req.prompt}`);
        return answer(`${req.model} 답`);
      },
    });

    const started = await runner.start(START);
    await expect(started.finished).resolves.toBe('done');

    expect(started.mode).toBe('custom');
    // 출제 전에는 문항이 없다
    expect(created[0]).toMatchObject({
      mode: 'custom',
      itemIds: [],
      sessionId: 3,
    });
    expect(updates).toEqual([
      {
        mode: 'custom',
        fallbackReason: null,
        itemIds: ['custom-1', 'custom-2'],
      },
    ]);
    // 형식 지시 없이 질문만 보낸다
    expect(prompts).toEqual([
      'qwen2.5:7b|회의록 A를 요약하세요',
      'qwen2.5:7b|회의록 B를 요약하세요',
      'llama3.1|회의록 A를 요약하세요',
      'llama3.1|회의록 B를 요약하세요',
    ]);
    expect(saved[0]).toMatchObject({
      itemId: 'custom-1',
      question: '회의록 A를 요약하세요',
      isCorrect: null,
      answer: null,
      score: null,
    });
    // 출제 1번 + 모델마다 채점 1번. 한 번의 채점에는 한 모델의 응답만 들어간다
    expect(requests.map((r) => r.kind)).toEqual(['generate', 'grade', 'grade']);
    expect(requests[1]!.input).toEqual({
      items: [
        {
          itemId: 'custom-1',
          question: '회의록 A를 요약하세요',
          rubric: '결정 사항',
          response: 'qwen2.5:7b 답',
        },
        {
          itemId: 'custom-2',
          question: '회의록 B를 요약하세요',
          rubric: '담당자',
          response: 'qwen2.5:7b 답',
        },
      ],
    });
    expect(scores).toEqual([
      {
        ollamaTag: 'qwen2.5:7b',
        scores: [
          { itemId: 'custom-1', score: 7, judgeReason: 'custom-1 채점' },
          { itemId: 'custom-2', score: 7, judgeReason: 'custom-2 채점' },
        ],
      },
      expect.objectContaining({ ollamaTag: 'llama3.1' }),
    ]);
    expect(finished.map((f) => f.status)).toEqual(['done']);
  });

  it('출제 요청에는 목적·문제 요약·문항 수만 보낸다', async () => {
    const { custom, requests } = gemini();
    const { runner } = setup({ custom });

    await (
      await runner.start({ ...START, itemCount: 2 })
    ).finished;

    expect(requests[0]!.input).toEqual({
      purpose: 'general',
      problemSummary: SUMMARY,
      itemCount: 2,
    });
  });

  it('키가 없으면 Gemini를 부르지 않고 기본 테스트로 하며 NO_KEY를 남긴다', async () => {
    const { custom, requests } = gemini({ key: null });
    const { runner, created } = setup({ custom });

    const started = await runner.start(START);
    await started.finished;

    expect(started.mode).toBe('benchmark');
    expect(created[0]).toMatchObject({
      mode: 'benchmark',
      fallbackReason: 'NO_KEY',
    });
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['세션 없음', { ...START, sessionId: undefined }, undefined],
    ['요약 없음', START, null],
  ])(
    '%s이면 기본 테스트이고 실패가 아니므로 fallbackReason이 없다',
    async (_label, input, summary) => {
      const { custom, requests } = gemini({ summary });
      const { runner, created } = setup({ custom });

      const started = await runner.start(input);
      await started.finished;

      expect(started.mode).toBe('benchmark');
      expect(created[0]).toMatchObject({ fallbackReason: null });
      expect(requests).toHaveLength(0);
    },
  );

  it('mode를 benchmark로 지정하면 요약과 키가 있어도 기본 테스트다', async () => {
    const { custom, requests } = gemini();
    const { runner } = setup({ custom });

    const started = await runner.start({ ...START, mode: 'benchmark' });
    await started.finished;

    expect(started.mode).toBe('benchmark');
    expect(requests).toHaveLength(0);
  });

  it('출제가 실패하면 같은 사유로 기본 테스트로 바꿔 계속한다', async () => {
    const { custom } = gemini({
      generateError: new GeminiError('OFFLINE', '연결 실패'),
    });
    const { runner, updates, saved } = setup({ custom });

    const started = await runner.start(START);
    await expect(started.finished).resolves.toBe('done');

    // 시작할 때는 맞춤 테스트였고, 결과(F1-7)의 mode가 최종이다
    expect(started.mode).toBe('custom');
    expect(updates).toEqual([
      { mode: 'benchmark', fallbackReason: 'OFFLINE', itemIds: ['q1', 'q2'] },
    ]);
    expect(saved.map((r) => r.itemId)).toEqual(['q1', 'q2', 'q1', 'q2']);
    expect(saved[0]).toMatchObject({ isCorrect: true, score: 10 });
  });

  it('출제가 실패했는데 기본 문항도 없으면 실행이 실패한다', async () => {
    const { custom } = gemini({
      generateError: new GeminiError('TIMEOUT', '무응답'),
    });
    const { runner, finished } = setup({ custom, items: [] });

    const started = await runner.start(START);

    await expect(started.finished).resolves.toBe('failed');
    expect(finished.map((f) => f.status)).toEqual(['failed']);
  });

  it('기본 문항이 없어도 맞춤 테스트는 시작할 수 있다', async () => {
    const { custom } = gemini();
    const { runner } = setup({ custom, items: [] });

    const started = await runner.start(START);

    await expect(started.finished).resolves.toBe('done');
  });

  it('채점이 실패해도 실행은 끝나고 응답·속도는 남으며 점수만 비어 있다', async () => {
    const { custom } = gemini({
      gradeError: new GeminiError('RATE_LIMITED', '한도'),
    });
    const { runner, saved, scores } = setup({ custom });

    const started = await runner.start(START);

    await expect(started.finished).resolves.toBe('done');
    expect(saved).toHaveLength(4);
    expect(saved.every((r) => r.tokensPerSec !== null)).toBe(true);
    expect(scores).toEqual([]);
  });

  it('타임아웃 문항은 isCorrect null로 저장하고 채점에 보내지 않는다', async () => {
    const { custom, requests } = gemini();
    let calls = 0;
    const { runner, saved } = setup({
      custom,
      generate: async () => {
        calls += 1;
        if (calls === 1) throw new OllamaError('OLLAMA_TIMEOUT', '30초');
        return answer('답');
      },
    });

    await (
      await runner.start({ ...START, modelTags: ['qwen2.5:7b'] })
    ).finished;

    expect(saved[0]).toMatchObject({
      itemId: 'custom-1',
      isCorrect: null,
      score: null,
      error: 'OLLAMA_TIMEOUT',
      finishReason: 'error',
    });
    const graded = requests.find((r) => r.kind === 'grade');
    expect(gradedItemIds(graded?.input)).toEqual(['custom-2']);
  });

  it('출제 중에 취소하면 cancelled로 끝나고 기본 테스트로 바꾸지 않는다', async () => {
    let release: () => void = () => {};
    const custom: CustomTestDeps = {
      loadKey: async () => 'k',
      getProblemSummary: () => SUMMARY,
      generateJson: (req) =>
        new Promise((_resolve, reject) => {
          release = () => reject(new GeminiError('TIMEOUT', '중단'));
          req.signal?.addEventListener('abort', () => release());
        }),
    };
    const { runner, updates, saved } = setup({ custom });

    const started = await runner.start(START);
    expect(runner.cancel(started.runId)).toBe(true);

    await expect(started.finished).resolves.toBe('cancelled');
    expect(updates).toEqual([]);
    expect(saved).toEqual([]);
  });
});
