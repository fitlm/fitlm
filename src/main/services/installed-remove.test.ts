import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import { ChatSessionNotFoundError } from './chat-service';
import {
  InstalledNotFoundError,
  ModelNotRemovableError,
  ModelPullInProgressError,
  createInstalledRemove,
  estimateFreedBytes,
  type InstalledRemoveDeps,
} from './installed-remove';
import { normalizeOllamaTag } from './installed-sync';
import { LocalModelBusyError, LocalModelLock } from './local-model-lock';

type FakeRow = {
  id: number;
  ollamaTag: string;
  addedBySessionId: number | null;
};

type TagEntry = {
  name: string;
  sizeBytes: number | null;
  digest: string | null;
};

const QWEN: TagEntry = {
  name: 'qwen3:8b',
  sizeBytes: 5_200_000_000,
  digest: 'digest-qwen',
};
const GEMMA: TagEntry = {
  name: 'gemma3:4b',
  sizeBytes: 3_300_000_000,
  digest: 'digest-gemma',
};

type SetupOptions = {
  models?: TagEntry[];
  rows?: FakeRow[];
  sessions?: Record<number, { chosenOllamaTag: string | null }>;
  pulling?: string[];
  lock?: LocalModelLock;
  deps?: Partial<InstalledRemoveDeps>;
};

function setup(options: SetupOptions = {}) {
  const models = options.models ?? [QWEN, GEMMA];
  const rows = options.rows ?? [];
  const removed: number[] = [];
  const deleted: string[] = [];
  const calls = { listModels: 0 };
  const deps: InstalledRemoveDeps = {
    lock: options.lock ?? new LocalModelLock(),
    isPulling: (tag) =>
      (options.pulling ?? []).some(
        (p) => normalizeOllamaTag(p) === normalizeOllamaTag(tag),
      ),
    listModels: async () => {
      calls.listModels += 1;
      return models;
    },
    deleteModel: async (model) => {
      deleted.push(model);
      return true;
    },
    getSession: (id) => options.sessions?.[id] ?? null,
    getActiveByTag: (tag) =>
      rows.find(
        (r) =>
          !removed.includes(r.id) &&
          normalizeOllamaTag(r.ollamaTag) === normalizeOllamaTag(tag),
      ) ?? null,
    markRemoved: (id) => {
      if (removed.includes(id)) return false;
      removed.push(id);
      return true;
    },
    ...options.deps,
  };
  return { service: createInstalledRemove(deps), removed, deleted, calls };
}

describe('createInstalledRemove', () => {
  beforeEach(() => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('삭제 성공', () => {
    it('Ollama가 준 원문 이름으로 지우고 설치 기록에 removedAt을 찍은 뒤 요청 태그와 용량을 돌려준다', async () => {
      const { service, removed, deleted } = setup({
        models: [{ ...QWEN, name: 'Qwen3:8B' }, GEMMA],
        rows: [{ id: 7, ollamaTag: 'Qwen3:8B', addedBySessionId: null }],
      });

      const result = await service.remove({ ollamaTag: ' qwen3:8b ' });

      expect(result).toEqual({
        ollamaTag: 'qwen3:8b',
        freedBytes: 5_200_000_000,
      });
      expect(deleted).toEqual(['Qwen3:8B']);
      expect(removed).toEqual([7]);
    });

    it('예전 대소문자 중복으로 같은 태그의 활성 행이 여럿이면 모두 removedAt을 찍는다', async () => {
      const rows = [
        { id: 2, ollamaTag: 'Qwen3:8B', addedBySessionId: null },
        { id: 1, ollamaTag: 'qwen3:8b', addedBySessionId: null },
      ];
      const deletedCase = setup({ rows });
      await deletedCase.service.remove({ ollamaTag: 'qwen3:8b' });
      expect(deletedCase.removed).toEqual([2, 1]);

      const missingCase = setup({ models: [GEMMA], rows });
      await expect(
        missingCase.service.remove({ ollamaTag: 'qwen3:8b' }),
      ).rejects.toBeInstanceOf(InstalledNotFoundError);
      expect(missingCase.removed).toEqual([2, 1]);
    });

    it('설치 기록을 찍지 못하면 되풀이하지 않고 멈춘 뒤 삭제 결과는 그대로 돌려준다', async () => {
      const { service, deleted } = setup({
        rows: [{ id: 7, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
        deps: { markRemoved: () => false },
      });

      await expect(service.remove({ ollamaTag: 'qwen3:8b' })).resolves.toEqual({
        ollamaTag: 'qwen3:8b',
        freedBytes: 5_200_000_000,
      });
      expect(deleted).toEqual(['qwen3:8b']);
    });

    it('sessionId 없이 부르면 비교 전부터 있던 모델도 지운다(설치 모델 탭)', async () => {
      const { service, deleted } = setup({
        rows: [{ id: 1, ollamaTag: 'qwen3:8b', addedBySessionId: 3 }],
        sessions: { 3: { chosenOllamaTag: 'qwen3:8b' } },
      });

      await service.remove({ ollamaTag: 'qwen3:8b' });

      expect(deleted).toEqual(['qwen3:8b']);
    });

    it('설치 기록이 아직 없어도 Ollama에 있으면 지운다', async () => {
      const { service, deleted, removed } = setup({ rows: [] });

      await expect(service.remove({ ollamaTag: 'gemma3:4b' })).resolves.toEqual(
        { ollamaTag: 'gemma3:4b', freedBytes: 3_300_000_000 },
      );
      expect(deleted).toEqual(['gemma3:4b']);
      expect(removed).toEqual([]);
    });

    it(':latest를 생략한 요청도 같은 모델로 본다', async () => {
      const { service, deleted } = setup({
        models: [{ ...QWEN, name: 'qwen3:latest' }],
      });

      await service.remove({ ollamaTag: 'qwen3' });

      expect(deleted).toEqual(['qwen3:latest']);
    });

    it('설치 기록 갱신이 실패해도 Ollama에서 지웠으면 성공으로 돌려준다', async () => {
      const { service, deleted } = setup({
        rows: [{ id: 1, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
        deps: {
          markRemoved: () => {
            throw new Error('database is locked');
          },
        },
      });

      await expect(service.remove({ ollamaTag: 'qwen3:8b' })).resolves.toEqual({
        ollamaTag: 'qwen3:8b',
        freedBytes: 5_200_000_000,
      });
      expect(deleted).toEqual(['qwen3:8b']);
      expect(log.warn).toHaveBeenCalled();
    });
  });

  describe('없는 모델', () => {
    it('Ollama에 없고 DB에 활성 행이 있으면 removedAt을 찍고 INSTALLED_NOT_FOUND', async () => {
      const { service, removed, deleted } = setup({
        models: [GEMMA],
        rows: [{ id: 4, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
      });

      await expect(service.remove({ ollamaTag: 'qwen3:8b' })).rejects.toThrow(
        InstalledNotFoundError,
      );
      expect(removed).toEqual([4]);
      expect(deleted).toEqual([]);
    });

    it('Ollama에도 DB에도 없으면 INSTALLED_NOT_FOUND', async () => {
      const { service, removed } = setup({ models: [GEMMA] });

      const error = await service
        .remove({ ollamaTag: 'qwen3:8b' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InstalledNotFoundError);
      expect(error).toMatchObject({ code: 'INSTALLED_NOT_FOUND' });
      expect(removed).toEqual([]);
    });

    it('목록을 본 뒤 지우기 전에 사라져 404면 기록을 정리하고 INSTALLED_NOT_FOUND', async () => {
      const { service, removed } = setup({
        rows: [{ id: 2, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
        deps: { deleteModel: async () => false },
      });

      await expect(service.remove({ ollamaTag: 'qwen3:8b' })).rejects.toThrow(
        InstalledNotFoundError,
      );
      expect(removed).toEqual([2]);
    });
  });

  describe('세션 안전장치(명세 F4-5)', () => {
    const SESSIONS = { 3: { chosenOllamaTag: 'gemma3:4b' } };

    it('없는 세션이면 Ollama를 부르지 않고 SESSION_NOT_FOUND', async () => {
      const { service, calls, deleted } = setup({ sessions: SESSIONS });

      await expect(
        service.remove({ ollamaTag: 'qwen3:8b', sessionId: 99 }),
      ).rejects.toThrow(ChatSessionNotFoundError);
      expect(calls.listModels).toBe(0);
      expect(deleted).toEqual([]);
    });

    it('이 세션이 새로 받은 모델이면 지운다', async () => {
      const { service, deleted, removed } = setup({
        sessions: SESSIONS,
        rows: [{ id: 5, ollamaTag: 'qwen3:8b', addedBySessionId: 3 }],
      });

      await service.remove({ ollamaTag: 'qwen3:8b', sessionId: 3 });

      expect(deleted).toEqual(['qwen3:8b']);
      expect(removed).toEqual([5]);
    });

    it('비교 전부터 있던 모델·다른 세션이 받은 모델은 MODEL_NOT_REMOVABLE', async () => {
      for (const addedBySessionId of [null, 4]) {
        const { service, deleted } = setup({
          sessions: SESSIONS,
          rows: [{ id: 5, ollamaTag: 'qwen3:8b', addedBySessionId }],
        });

        await expect(
          service.remove({ ollamaTag: 'qwen3:8b', sessionId: 3 }),
        ).rejects.toThrow(ModelNotRemovableError);
        expect(deleted).toEqual([]);
      }
    });

    it('최종 선택 모델은 이 세션이 받았어도 MODEL_NOT_REMOVABLE(대소문자·:latest 무시)', async () => {
      const { service, deleted } = setup({
        models: [{ ...GEMMA, name: 'gemma3:latest' }],
        sessions: { 3: { chosenOllamaTag: 'Gemma3' } },
        rows: [{ id: 6, ollamaTag: 'gemma3:latest', addedBySessionId: 3 }],
      });

      const error = await service
        .remove({ ollamaTag: 'gemma3:latest', sessionId: 3 })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ModelNotRemovableError);
      expect(error).toMatchObject({ code: 'MODEL_NOT_REMOVABLE' });
      expect(deleted).toEqual([]);
    });

    it('설치 기록이 없으면 이 세션이 받았다는 근거가 없어 MODEL_NOT_REMOVABLE', async () => {
      const { service, deleted } = setup({ sessions: SESSIONS, rows: [] });

      await expect(
        service.remove({ ollamaTag: 'qwen3:8b', sessionId: 3 }),
      ).rejects.toThrow(ModelNotRemovableError);
      expect(deleted).toEqual([]);
    });

    it('Ollama에 없으면 안전장치보다 INSTALLED_NOT_FOUND가 먼저이고 기록도 정리한다', async () => {
      const { service, removed } = setup({
        models: [GEMMA],
        sessions: SESSIONS,
        rows: [{ id: 5, ollamaTag: 'qwen3:8b', addedBySessionId: 4 }],
      });

      await expect(
        service.remove({ ollamaTag: 'qwen3:8b', sessionId: 3 }),
      ).rejects.toThrow(InstalledNotFoundError);
      expect(removed).toEqual([5]);
    });

    it('안전장치에 걸리면 생성 중이어도 MODEL_NOT_REMOVABLE이 먼저다', async () => {
      const lock = new LocalModelLock();
      lock.acquire('test', ['qwen3:8b']);
      const { service } = setup({
        lock,
        sessions: SESSIONS,
        rows: [{ id: 5, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
      });

      await expect(
        service.remove({ ollamaTag: 'qwen3:8b', sessionId: 3 }),
      ).rejects.toThrow(ModelNotRemovableError);
    });
  });

  describe('사용 중(명세 12장 "동시 실행")', () => {
    it('테스트·해결 대화가 이 모델로 생성 중이면 LOCAL_MODEL_BUSY이고 지우지 않는다', async () => {
      const lock = new LocalModelLock();
      lock.acquire('solve', ['qwen3:8b']);
      const { service, deleted, removed } = setup({
        lock,
        rows: [{ id: 1, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
      });

      const error = await service
        .remove({ ollamaTag: 'qwen3:8b' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LocalModelBusyError);
      expect(error).toMatchObject({ code: 'LOCAL_MODEL_BUSY' });
      expect(deleted).toEqual([]);
      expect(removed).toEqual([]);
    });

    it('잠금이 Ollama 이름으로 잡혀 있으면 요청 태그의 대소문자가 달라도 막는다', async () => {
      const lock = new LocalModelLock();
      lock.acquire('test', ['Qwen3:8B']);
      const { service, deleted } = setup({
        lock,
        models: [{ ...QWEN, name: 'Qwen3:8B' }],
      });

      await expect(service.remove({ ollamaTag: 'qwen3:8b' })).rejects.toThrow(
        LocalModelBusyError,
      );
      expect(deleted).toEqual([]);
    });

    it('다른 모델로 생성 중이면 막지 않는다', async () => {
      const lock = new LocalModelLock();
      lock.acquire('test', ['gemma3:4b']);
      const { service, deleted } = setup({ lock });

      await service.remove({ ollamaTag: 'qwen3:8b' });

      expect(deleted).toEqual(['qwen3:8b']);
    });

    it('받는 중이거나 줄 서 있는 모델이면 MODEL_PULL_IN_PROGRESS이고 지우지 않는다', async () => {
      const { service, deleted } = setup({ pulling: ['QWEN3:8b'] });

      const error = await service
        .remove({ ollamaTag: 'qwen3:8b' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ModelPullInProgressError);
      expect(error).toMatchObject({ code: 'MODEL_PULL_IN_PROGRESS' });
      expect(deleted).toEqual([]);
    });
  });

  describe('Ollama 오류', () => {
    it('Ollama가 꺼져 있으면 OLLAMA_UNAVAILABLE을 그대로 던지고 기록을 건드리지 않는다', async () => {
      const { service, removed } = setup({
        rows: [{ id: 1, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
        deps: {
          listModels: async () => {
            throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/tags 연결 실패');
          },
        },
      });

      await expect(
        service.remove({ ollamaTag: 'qwen3:8b' }),
      ).rejects.toMatchObject({ code: 'OLLAMA_UNAVAILABLE' });
      expect(removed).toEqual([]);
    });

    it('지우는 중 연결이 끊기면 그 오류를 던지고 기록을 건드리지 않는다', async () => {
      const { service, removed } = setup({
        rows: [{ id: 1, ollamaTag: 'qwen3:8b', addedBySessionId: null }],
        deps: {
          deleteModel: async () => {
            throw new OllamaError(
              'OLLAMA_UNAVAILABLE',
              '/api/delete 연결 실패',
            );
          },
        },
      });

      await expect(
        service.remove({ ollamaTag: 'qwen3:8b' }),
      ).rejects.toMatchObject({ code: 'OLLAMA_UNAVAILABLE' });
      expect(removed).toEqual([]);
    });
  });
});

describe('estimateFreedBytes', () => {
  it('같은 digest의 다른 이름이 남아 있으면 지워지는 블롭이 없어 0', () => {
    const alias = { ...QWEN, name: 'qwen3:8b-q4_K_M' };

    expect(estimateFreedBytes(alias, [QWEN, alias, GEMMA])).toBe(0);
  });

  it('digest를 함께 쓰는 다른 이름이 없으면 /api/tags 크기', () => {
    expect(estimateFreedBytes(QWEN, [QWEN, GEMMA])).toBe(5_200_000_000);
  });

  it('digest를 모르면 공유 여부를 판정하지 않고 크기, 크기를 모르면 0', () => {
    const noDigest = { ...QWEN, digest: null };
    const noSize = { ...QWEN, sizeBytes: null };

    expect(
      estimateFreedBytes(noDigest, [noDigest, { ...GEMMA, digest: null }]),
    ).toBe(5_200_000_000);
    expect(estimateFreedBytes(noSize, [noSize])).toBe(0);
  });
});
