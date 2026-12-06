import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { LocalModelLock } from '../services/local-model-lock';
import { createOllamaHandlers } from './ollama-handlers';

function setup(unload: (tag: string) => Promise<void> = async () => {}) {
  const lock = new LocalModelLock();
  const unloaded: string[] = [];
  const handlers = createOllamaHandlers({
    lock,
    unload: async (tag) => {
      unloaded.push(tag);
      await unload(tag);
    },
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
