import { describe, expect, it, vi } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { LocalModelBusyError } from '../services/local-model-lock';
import { TestModelNotInstalledError } from '../services/model-test-runner';
import { createCompareHandlers } from './compare-handlers';

function setup(send = vi.fn(async () => ({ compareId: 'cmp-1' }))) {
  const cancel = vi.fn();
  return { handlers: createCompareHandlers({ send, cancel }), send, cancel };
}

const INPUT = { modelTags: ['a:1b', 'b:2b'], prompt: ' 안녕 ' };

describe('compare:send', () => {
  it('앞뒤 공백을 지우고 빈 시스템 지시문은 빼서 넘긴다', async () => {
    const { handlers, send } = setup();

    await expect(handlers.send({ ...INPUT, system: '  ' })).resolves.toEqual({
      ok: true,
      data: { compareId: 'cmp-1' },
    });
    expect(send).toHaveBeenCalledWith({
      modelTags: ['a:1b', 'b:2b'],
      prompt: '안녕',
      system: undefined,
    });
  });

  it.each([
    [undefined],
    [{ ...INPUT, modelTags: ['a:1b'] }],
    [{ ...INPUT, modelTags: ['a:1b', 'b:2b', 'c:3b'] }],
    [{ ...INPUT, modelTags: ['gemma3', 'gemma3:latest'] }],
    [{ ...INPUT, prompt: '   ' }],
    [{ ...INPUT, prompt: 'x'.repeat(8001) }],
    [{ ...INPUT, system: 'x'.repeat(8001) }],
    [{ ...INPUT, extra: 1 }],
  ])('잘못된 입력 %#은 VALIDATION_ERROR', async (raw) => {
    const { handlers, send } = setup();
    await expect(handlers.send(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [new TestModelNotInstalledError(['b:2b']), 'TEST_MODEL_NOT_INSTALLED'],
    [new LocalModelBusyError('test'), 'LOCAL_MODEL_BUSY'],
    [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    [new Error('?'), 'INTERNAL_ERROR'],
  ])('%s는 %s', async (error, code) => {
    const { handlers } = setup(
      vi.fn(async () => {
        throw error;
      }),
    );
    await expect(handlers.send(INPUT)).resolves.toMatchObject({
      ok: false,
      code,
    });
  });
});

describe('compare:send:cancel', () => {
  it('취소를 넘기고 ok', async () => {
    const { handlers, cancel } = setup();
    await expect(handlers.cancel({ compareId: 'cmp-1' })).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(cancel).toHaveBeenCalledWith('cmp-1');
  });

  it.each([[undefined], [{}], [{ compareId: '' }]])(
    '잘못된 입력 %j는 VALIDATION_ERROR',
    async (raw) => {
      const { handlers } = setup();
      await expect(handlers.cancel(raw)).resolves.toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
      });
    },
  );
});
