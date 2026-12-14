import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OllamaError, type OllamaShowResult } from '../adapters/ollama';
import { IN_MEMORY, openUserDb } from '../db/connection';
import {
  createModelSettingsRepository,
  type ModelSettingsRepository,
} from '../db/model-settings-repository';
import type { SeedModel } from '../seed/models';
import { InstalledNotFoundError } from './installed-remove';
import {
  ModelSettingsService,
  ModelSettingsValidationError,
  NUM_CTX_MAX,
  NUM_CTX_MIN,
} from './model-settings';

const MODEL: SeedModel = {
  id: 'test-model-8b',
  name: 'Test Model 8B',
  hfRepoId: null,
  paramsB: 8,
  languages: ['en'],
  purposes: ['general'],
  maxContext: 32768,
  license: 'apache-2.0',
  numLayers: 36,
  numKvHeads: 8,
  headDim: 128,
  arenaNames: [],
  variants: [
    {
      quantization: 'Q4_K_M',
      fileSizeBytes: 5_000_000_000,
      ollamaTag: 'test:8b',
    },
    { quantization: 'Q8_0', fileSizeBytes: 9_000_000_000, ollamaTag: null },
  ],
};

const SHOW: OllamaShowResult = {
  parameterSize: '1B',
  quantization: 'Q4_K_M',
  template: null,
  parameters: null,
  contextLength: 8192,
};

const HF_TAG = 'hf.co/someone/Some-Model-GGUF:Q4_K_M';

describe('ModelSettingsService', () => {
  let db: DatabaseSync;
  let repo: ModelSettingsRepository;
  let shown: OllamaShowResult | null | Error;
  let showCalls: string[];
  let service: ModelSettingsService;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    repo = createModelSettingsRepository(db);
    shown = SHOW;
    showCalls = [];
    service = new ModelSettingsService({
      repo,
      loadModels: () => [MODEL],
      showModel: async (tag) => {
        showCalls.push(tag);
        if (shown instanceof Error) throw shown;
        return shown;
      },
    });
  });

  afterEach(() => {
    db.close();
  });

  describe('get', () => {
    it('카탈로그 모델은 Ollama를 부르지 않고 maxContext와 변형을 돌려준다', async () => {
      await expect(service.get(' TEST:8B ')).resolves.toEqual({
        ollamaTag: 'TEST:8B',
        settings: { numCtx: null },
        numCtxRange: { min: NUM_CTX_MIN, max: 32768 },
        modelId: 'test-model-8b',
        quantization: 'Q4_K_M',
      });
      expect(showCalls).toEqual([]);
    });

    it('hf.co 모델은 Ollama가 알려 준 상한을 쓰고, 미리 보기용 hf: id와 양자화를 돌려준다', async () => {
      await expect(service.get(HF_TAG)).resolves.toEqual({
        ollamaTag: HF_TAG,
        settings: { numCtx: null },
        numCtxRange: { min: NUM_CTX_MIN, max: 8192 },
        modelId: 'hf:someone/Some-Model-GGUF',
        quantization: 'Q4_K_M',
      });
    });

    it('hf.co 태그의 양자화는 후보 넓히기가 쓰는 이름으로 맞추고, 저장소는 태그에 적힌 그대로 쓴다', async () => {
      await expect(
        service.get('hf.co/someone/some-model-gguf:q8_0'),
      ).resolves.toMatchObject({
        modelId: 'hf:someone/some-model-gguf',
        quantization: 'Q8_0',
      });
    });

    it('후보 넓히기가 다루지 않는 양자화의 hf.co 모델과 그 밖의 카탈로그 밖 모델은 모델 정보가 null', async () => {
      for (const tag of [
        'hf.co/someone/Some-Model-GGUF:IQ4_XS',
        'my-custom-model:latest',
      ]) {
        await expect(service.get(tag)).resolves.toMatchObject({
          numCtxRange: { min: NUM_CTX_MIN, max: 8192 },
          modelId: null,
          quantization: null,
        });
      }
    });

    it('hf.co 모델은 저장할 때도 미리 보기용 hf: id와 양자화를 돌려준다', async () => {
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: 4096 } }),
      ).resolves.toMatchObject({
        settings: { numCtx: 4096 },
        modelId: 'hf:someone/Some-Model-GGUF',
        quantization: 'Q4_K_M',
      });
    });

    it('Ollama가 꺼져 있거나 모델이 없어도 저장된 값을 돌려주고 상한만 null', async () => {
      repo.update(HF_TAG, { numCtx: 4096 });
      for (const value of [
        new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패'),
        null,
      ]) {
        shown = value;
        await expect(service.get(HF_TAG)).resolves.toMatchObject({
          settings: { numCtx: 4096 },
          numCtxRange: { min: NUM_CTX_MIN, max: null },
        });
      }
    });
  });

  describe('set', () => {
    it('카탈로그 모델은 1,024~maxContext를 저장하고 밖이면 VALIDATION_ERROR', async () => {
      await expect(
        service.set({ ollamaTag: 'test:8b', settings: { numCtx: 32768 } }),
      ).resolves.toMatchObject({ settings: { numCtx: 32768 } });
      for (const numCtx of [NUM_CTX_MIN - 1, 32769, 4096.5]) {
        await expect(
          service.set({ ollamaTag: 'test:8b', settings: { numCtx } }),
        ).rejects.toBeInstanceOf(ModelSettingsValidationError);
      }
      expect(repo.get('test:8b')?.numCtx).toBe(32768);
      expect(showCalls).toEqual([]);
    });

    it('카탈로그 밖 모델은 Ollama 상한으로 검증한다', async () => {
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: 8192 } }),
      ).resolves.toMatchObject({
        settings: { numCtx: 8192 },
        numCtxRange: { min: NUM_CTX_MIN, max: 8192 },
      });
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: 8193 } }),
      ).rejects.toBeInstanceOf(ModelSettingsValidationError);
    });

    it('카탈로그 밖 모델에 값을 넣을 때 Ollama가 꺼져 있으면 저장하지 않고 OllamaError', async () => {
      shown = new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: 4096 } }),
      ).rejects.toMatchObject({ code: 'OLLAMA_UNAVAILABLE' });
      expect(repo.get(HF_TAG)).toBeNull();
    });

    it('카탈로그 밖 모델이 Ollama에 없으면 INSTALLED_NOT_FOUND', async () => {
      shown = null;
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: 4096 } }),
      ).rejects.toBeInstanceOf(InstalledNotFoundError);
      expect(repo.get(HF_TAG)).toBeNull();
    });

    it('Ollama가 상한을 알려 주지 않는 모델은 앱 최대(1,048,576)까지만 받는다', async () => {
      shown = { ...SHOW, contextLength: null };
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: NUM_CTX_MAX } }),
      ).resolves.toMatchObject({
        settings: { numCtx: NUM_CTX_MAX },
        numCtxRange: { min: NUM_CTX_MIN, max: null },
      });
      for (const numCtx of [NUM_CTX_MIN - 1, NUM_CTX_MAX + 1, 1_000_000_000]) {
        await expect(
          service.set({ ollamaTag: HF_TAG, settings: { numCtx } }),
        ).rejects.toBeInstanceOf(ModelSettingsValidationError);
      }
      expect(repo.get(HF_TAG)?.numCtx).toBe(NUM_CTX_MAX);
    });

    it('모델 상한이 앱 최대보다 크면 앱 최대로 자른다', async () => {
      shown = { ...SHOW, contextLength: 10_485_760 };
      await expect(service.get(HF_TAG)).resolves.toMatchObject({
        numCtxRange: { min: NUM_CTX_MIN, max: NUM_CTX_MAX },
      });
      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: 2_000_000 } }),
      ).rejects.toBeInstanceOf(ModelSettingsValidationError);
    });

    it('기본값으로 되돌리기(null)는 Ollama가 꺼져 있어도 된다', async () => {
      shown = SHOW;
      await service.set({ ollamaTag: HF_TAG, settings: { numCtx: 4096 } });
      shown = new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');

      await expect(
        service.set({ ollamaTag: HF_TAG, settings: { numCtx: null } }),
      ).resolves.toMatchObject({
        settings: { numCtx: null },
        numCtxRange: { min: NUM_CTX_MIN, max: null },
      });
      expect(repo.get(HF_TAG)?.numCtx).toBeNull();
    });
  });

  describe('numCtxFor', () => {
    it('저장한 값을 대소문자·:latest와 관계없이 돌려주고, 없으면 null', async () => {
      await service.set({ ollamaTag: 'test:8b', settings: { numCtx: 16384 } });

      expect(service.numCtxFor('Test:8B')).toBe(16384);
      expect(service.numCtxFor('other:1b')).toBeNull();
    });

    it('설정을 읽지 못하면 null', () => {
      const broken = new ModelSettingsService({
        repo: {
          get: () => {
            throw new Error('database is locked');
          },
          update: repo.update,
        },
        loadModels: () => [MODEL],
        showModel: async () => SHOW,
      });

      expect(broken.numCtxFor('test:8b')).toBeNull();
    });
  });
});
