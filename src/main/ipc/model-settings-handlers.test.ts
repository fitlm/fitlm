import { describe, expect, it, vi } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { InstalledNotFoundError } from '../services/installed-remove';
import { ModelSettingsValidationError } from '../services/model-settings';
import type { ModelSettingsResponse } from '../../shared/ipc';
import { createModelSettingsHandlers } from './model-settings-handlers';

const RESPONSE: ModelSettingsResponse = {
  ollamaTag: 'qwen3:8b',
  settings: { numCtx: 16384 },
  numCtxRange: { min: 1024, max: 40960 },
  modelId: 'qwen3-8b',
  quantization: 'Q4_K_M',
};

function setup(
  set = vi.fn(async (): Promise<ModelSettingsResponse> => RESPONSE),
) {
  const get = vi.fn(async (): Promise<ModelSettingsResponse> => RESPONSE);
  return { handlers: createModelSettingsHandlers({ get, set }), get, set };
}

describe('modelSettings:get', () => {
  it('앞뒤 공백을 지운 태그로 조회한다', async () => {
    const { handlers, get } = setup();

    await expect(handlers.get({ ollamaTag: ' qwen3:8b ' })).resolves.toEqual({
      ok: true,
      data: RESPONSE,
    });
    expect(get).toHaveBeenCalledWith('qwen3:8b');
  });

  it.each([
    [undefined],
    [{}],
    [{ ollamaTag: '  ' }],
    [{ ollamaTag: 'bad tag' }],
    [{ ollamaTag: 'qwen3:' }],
    [{ ollamaTag: 'qwen3:8b', extra: 1 }],
  ])('잘못된 입력 %#은 VALIDATION_ERROR', async (raw) => {
    const { handlers, get } = setup();
    await expect(handlers.get(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('user.db를 열지 못했으면 INTERNAL_ERROR', async () => {
    const handlers = createModelSettingsHandlers(null);
    await expect(
      handlers.get({ ollamaTag: 'qwen3:8b' }),
    ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });
});

describe('modelSettings:set', () => {
  it('값과 null(기본값으로 되돌리기), 빈 변경을 넘긴다', async () => {
    const { handlers, set } = setup();

    for (const settings of [{ numCtx: 16384 }, { numCtx: null }, {}]) {
      await expect(
        handlers.set({ ollamaTag: 'qwen3:8b', settings }),
      ).resolves.toEqual({ ok: true, data: RESPONSE });
      expect(set).toHaveBeenLastCalledWith({ ollamaTag: 'qwen3:8b', settings });
    }
  });

  it.each([
    [{ ollamaTag: 'qwen3:8b' }],
    [{ ollamaTag: 'qwen3:8b', settings: { numCtx: 4096.5 } }],
    [{ ollamaTag: 'qwen3:8b', settings: { numCtx: '4096' } }],
    // 문맥 길이 말고는 아직 받지 않는다(명세 F4-6)
    [{ ollamaTag: 'qwen3:8b', settings: { temperature: 0.7 } }],
    [{ ollamaTag: 'bad tag', settings: { numCtx: 4096 } }],
  ])('잘못된 입력 %#은 VALIDATION_ERROR', async (raw) => {
    const { handlers, set } = setup();
    await expect(handlers.set(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    [new ModelSettingsValidationError('범위 밖'), 'VALIDATION_ERROR'],
    [new InstalledNotFoundError('hf.co/a/b:Q4_K_M'), 'INSTALLED_NOT_FOUND'],
    [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    [new OllamaError('OLLAMA_TIMEOUT', '응답 없음'), 'OLLAMA_TIMEOUT'],
    [new Error('?'), 'INTERNAL_ERROR'],
  ])('%s는 %s', async (error, code) => {
    const { handlers } = setup(
      vi.fn(async (): Promise<ModelSettingsResponse> => {
        throw error;
      }),
    );
    await expect(
      handlers.set({ ollamaTag: 'qwen3:8b', settings: { numCtx: 4096 } }),
    ).resolves.toMatchObject({ ok: false, code });
  });
});
