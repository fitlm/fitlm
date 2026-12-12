import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { OllamaLogUnavailableError } from '../adapters/ollama-logs';
import type { OllamaLogs } from '../../shared/ipc';
import { LocalModelLock } from '../services/local-model-lock';
import { createOllamaHandlers } from './ollama-handlers';

const LOGS: OllamaLogs = {
  source: 'file',
  path: '/home/u/.ollama/logs/server.log',
  text: 'line\n',
  nextOffset: 'f:1:5',
  reset: false,
};

function setup(unload: (tag: string) => Promise<void> = async () => {}) {
  const lock = new LocalModelLock();
  const unloaded: string[] = [];
  const handlers = createOllamaHandlers({
    lock,
    unload: async (tag) => {
      unloaded.push(tag);
      await unload(tag);
    },
    readLogs: async () => LOGS,
  });
  return { lock, unloaded, handlers };
}

describe('ollama:unload', () => {
  it('태그 공백을 지우고 메모리에서 내린다', async () => {
    const { handlers, unloaded } = setup();

    await expect(handlers.unload({ ollamaTag: ' qwen3:8b ' })).resolves.toEqual(
      { ok: true, data: null },
    );
    expect(unloaded).toEqual(['qwen3:8b']);
  });

  it('이 모델로 생성 중이면 LOCAL_MODEL_BUSY이고 내리지 않는다', async () => {
    const { handlers, lock, unloaded } = setup();
    lock.acquire('solve', ['qwen3:8b']);

    await expect(
      handlers.unload({ ollamaTag: 'qwen3:8b' }),
    ).resolves.toMatchObject({ ok: false, code: 'LOCAL_MODEL_BUSY' });
    expect(unloaded).toEqual([]);

    // 다른 모델은 내릴 수 있다
    await expect(handlers.unload({ ollamaTag: 'gemma4:e4b' })).resolves.toEqual(
      { ok: true, data: null },
    );
  });

  it.each([
    [undefined],
    [{}],
    [{ ollamaTag: ' ' }],
    [{ ollamaTag: 'a', x: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(setup().handlers.unload(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it.each([
    [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    [new OllamaError('OLLAMA_TIMEOUT', '느림'), 'OLLAMA_TIMEOUT'],
    [new Error('버그'), 'INTERNAL_ERROR'],
  ])('%s → %s', async (error, code) => {
    const { handlers } = setup(async () => {
      throw error;
    });

    await expect(
      handlers.unload({ ollamaTag: 'qwen3:8b' }),
    ).resolves.toMatchObject({ ok: false, code });
  });
});

describe('ollama:logs', () => {
  function logsHandlers(
    readLogs: (fromOffset?: string) => Promise<OllamaLogs>,
  ) {
    return createOllamaHandlers({
      lock: new LocalModelLock(),
      unload: async () => {},
      readLogs,
    });
  }

  it.each([
    [undefined, undefined],
    [{}, undefined],
    [{ fromOffset: 'f:1:5' }, 'f:1:5'],
  ])('입력 %j이면 fromOffset %s로 읽는다', async (raw, expected) => {
    const calls: Array<string | undefined> = [];
    const handlers = logsHandlers(async (fromOffset) => {
      calls.push(fromOffset);
      return LOGS;
    });

    await expect(handlers.logs(raw)).resolves.toEqual({ ok: true, data: LOGS });
    expect(calls).toEqual([expected]);
  });

  it.each([
    [{ fromOffset: '' }],
    [{ fromOffset: 'x'.repeat(1001) }],
    [{ fromOffset: 3 }],
    [{ path: '/etc/passwd' }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(
      logsHandlers(async () => LOGS).logs(raw),
    ).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it('로그를 볼 수 없으면 안내 문구와 함께 LOG_UNAVAILABLE', async () => {
    const handlers = logsHandlers(async () => {
      throw new OllamaLogUnavailableError('권한 안내');
    });

    await expect(handlers.logs({})).resolves.toEqual({
      ok: false,
      code: 'LOG_UNAVAILABLE',
      message: '권한 안내',
    });
  });

  it('그 밖의 실패는 INTERNAL_ERROR', async () => {
    const handlers = logsHandlers(async () => {
      throw new Error('boom');
    });

    await expect(handlers.logs({})).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});
