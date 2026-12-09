import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiskSpaceInsufficientError } from '../services/chat-compare';
import { ChatSessionNotFoundError } from '../services/chat-service';
import {
  PullTagNotAllowedError,
  type InstalledPullService,
} from '../services/installed-pull';
import { HfHubError } from '../adapters/hf-hub';
import { OllamaError } from '../adapters/ollama';
import { OllamaRegistryError } from '../adapters/ollama-registry';
import type { InstalledModelRecord } from '../db/installed-repository';
import { log } from '../logger';
import type { InstalledScanResult } from '../services/installed-scan';
import {
  ManualFileNotFoundError,
  ManualInstalledNotFoundError,
  ManualInvalidRepoError,
  ManualModelNotFoundError,
  ManualNotHfError,
} from '../services/installed-manual';
import {
  InstalledNotFoundError,
  ModelNotRemovableError,
  ModelPullInProgressError,
  type InstalledRemoveService,
} from '../services/installed-remove';
import {
  UpdateFileNotFoundError,
  UpdateTargetNotFoundError,
  type InstalledUpdateService,
} from '../services/installed-update';
import { OllamaRecordInvalidError } from '../services/installed-update-ollama';
import { LocalModelBusyError } from '../services/local-model-lock';
import type { UpdateCheckResponse } from '../../shared/ipc';
import {
  createInstalledHandlers,
  toInstalledModel,
  type ManualInstalledDeps,
} from './installed-handlers';

const RECORD: InstalledModelRecord = {
  id: 1,
  modelId: 'qwen3-0-6b',
  model: 'Qwen3 0.6B',
  ollamaTag: 'qwen3:0.6b',
  quantization: 'Q4_K_M',
  revisionSha: null,
  digest: 'sha256:abc',
  installedAt: '2026-12-06T00:00:00.000Z',
  source: 'ollama',
  sizeBytes: 522_000_000,
  filePath: null,
  hfRepoId: null,
  removedAt: null,
  addedBySessionId: null,
};

function scanResult(): InstalledScanResult {
  return {
    items: [RECORD],
    added: 1,
    updated: 0,
    removed: 0,
    unchanged: 0,
    skippedInvalid: 0,
  };
}

describe('installed:scan', () => {
  beforeEach(() => {
    vi.spyOn(log, 'info').mockImplementation(() => {});
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('items만 돌려주고 digest와 개수는 응답에 넣지 않는다', async () => {
    const handlers = createInstalledHandlers(async () => scanResult());

    const result = await handlers.scan();

    expect(result).toEqual({
      ok: true,
      data: {
        items: [
          {
            id: 1,
            modelId: 'qwen3-0-6b',
            model: 'Qwen3 0.6B',
            ollamaTag: 'qwen3:0.6b',
            quantization: 'Q4_K_M',
            revisionSha: null,
            hfRepoId: null,
            installedAt: '2026-12-06T00:00:00.000Z',
            source: 'ollama',
            sizeBytes: 522_000_000,
            filePath: null,
            removedAt: null,
            fileFound: null,
          },
        ],
      },
    });
  });

  it('toInstalledModel은 digest를 뺀다', () => {
    expect(toInstalledModel(RECORD, null)).not.toHaveProperty('digest');
  });

  it('hf 행은 파일이 있는지 fileFound로 알려 주고 ollama 행은 파일을 보지 않는다', async () => {
    const hf = (id: number, filePath: string): InstalledModelRecord => ({
      ...RECORD,
      id,
      ollamaTag: null,
      source: 'hf',
      filePath,
    });
    const fileExists = vi.fn(async (p: string) => p === '/models/here.gguf');
    const handlers = createInstalledHandlers(
      async () => ({
        ...scanResult(),
        items: [RECORD, hf(2, '/models/here.gguf'), hf(3, '/models/gone.gguf')],
      }),
      null,
      null,
      null,
      null,
      fileExists,
    );

    const result = await handlers.scan();

    expect(
      result.ok && result.data.items.map((i) => [i.id, i.fileFound]),
    ).toEqual([
      [1, null],
      [2, true],
      [3, false],
    ]);
    expect(fileExists).toHaveBeenCalledTimes(2);
  });

  it('스캔 중에 다시 요청하면 새로 시작하지 않고 같은 결과를 받는다', async () => {
    let finish: (value: InstalledScanResult) => void = () => {};
    const scanner = vi.fn(
      () =>
        new Promise<InstalledScanResult>((resolve) => {
          finish = resolve;
        }),
    );
    const handlers = createInstalledHandlers(scanner);

    const first = handlers.scan();
    const second = handlers.scan();
    finish(scanResult());

    expect(await first).toEqual(await second);
    expect(scanner).toHaveBeenCalledTimes(1);

    // 끝난 뒤의 요청은 새로 스캔한다.
    scanner.mockImplementation(async () => scanResult());
    await handlers.scan();
    expect(scanner).toHaveBeenCalledTimes(2);
  });

  it('스캔이 실패해도 다음 요청은 새로 시작한다', async () => {
    const scanner = vi
      .fn<() => Promise<InstalledScanResult>>()
      .mockRejectedValueOnce(new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패'))
      .mockResolvedValueOnce(scanResult());
    const handlers = createInstalledHandlers(scanner);

    expect((await handlers.scan()).ok).toBe(false);
    expect((await handlers.scan()).ok).toBe(true);
  });

  it('Ollama 연결 실패는 OLLAMA_UNAVAILABLE로 돌려준다', async () => {
    const handlers = createInstalledHandlers(async () => {
      throw new OllamaError('OLLAMA_UNAVAILABLE', '/api/tags 연결 실패');
    });

    expect(await handlers.scan()).toEqual({
      ok: false,
      code: 'OLLAMA_UNAVAILABLE',
      message: '/api/tags 연결 실패',
    });
  });

  it('Ollama 무응답은 OLLAMA_TIMEOUT으로 돌려준다', async () => {
    const handlers = createInstalledHandlers(async () => {
      throw new OllamaError('OLLAMA_TIMEOUT', '/api/tags 응답 없음');
    });

    const result = await handlers.scan();

    expect(result.ok === false && result.code).toBe('OLLAMA_TIMEOUT');
  });

  it('그 밖의 오류는 INTERNAL_ERROR로 감싸고 내부 메시지를 숨긴다', async () => {
    const handlers = createInstalledHandlers(async () => {
      throw new Error('SQLITE_BUSY /home/user/user.db');
    });

    const result = await handlers.scan();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INTERNAL_ERROR');
      expect(result.message).not.toContain('user.db');
    }
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR를 돌려준다', async () => {
    const handlers = createInstalledHandlers(null);

    const result = await handlers.scan();

    expect(result.ok === false && result.code).toBe('INTERNAL_ERROR');
  });

  it('시작 스캔은 실패해도 예외를 던지지 않고 로그만 남긴다', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const handlers = createInstalledHandlers(async () => {
      throw new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
    });

    expect(() => handlers.scanInBackground()).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  });
});

describe('installed:pull · installed:pull:cancel', () => {
  beforeEach(() => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fakeService(overrides: Partial<InstalledPullService> = {}) {
    const service: InstalledPullService = {
      start: vi.fn(async () => ({ jobId: 'job-1' })),
      cancel: vi.fn(),
      ...overrides,
    };
    return service;
  }

  it('태그와 sessionId를 서비스에 넘기고 jobId를 돌려준다', async () => {
    const service = fakeService();
    const handlers = createInstalledHandlers(null, service);

    const result = await handlers.pull({
      ollamaTag: ' qwen3:8b ',
      sessionId: 3,
    });

    expect(result).toEqual({ ok: true, data: { jobId: 'job-1' } });
    expect(service.start).toHaveBeenCalledWith({
      ollamaTag: 'qwen3:8b',
      sessionId: 3,
    });
  });

  it('잘못된 요청 값은 서비스를 부르지 않고 VALIDATION_ERROR를 돌려준다', async () => {
    const service = fakeService();
    const handlers = createInstalledHandlers(null, service);

    for (const raw of [
      null,
      {},
      { ollamaTag: '' },
      { ollamaTag: 'a:1', sessionId: 0 },
      { ollamaTag: 'a:1', extra: true },
    ]) {
      const result = await handlers.pull(raw);
      expect(result.ok === false && result.code).toBe('VALIDATION_ERROR');
    }
    expect(service.start).not.toHaveBeenCalled();
  });

  it('서비스 오류를 명세 코드로 바꾼다', async () => {
    const cases: [Error, string][] = [
      [new PullTagNotAllowedError('x:1'), 'VALIDATION_ERROR'],
      [new ChatSessionNotFoundError(9), 'SESSION_NOT_FOUND'],
      [new DiskSpaceInsufficientError(10, 5), 'DISK_SPACE_INSUFFICIENT'],
      [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
    ];
    for (const [error, code] of cases) {
      const handlers = createInstalledHandlers(
        null,
        fakeService({
          start: vi.fn(async () => {
            throw error;
          }),
        }),
      );

      const result = await handlers.pull({ ollamaTag: 'qwen3:8b' });

      expect(result.ok === false && result.code).toBe(code);
    }
  });

  it('알 수 없는 오류는 내부 메시지를 숨기고 INTERNAL_ERROR로 감싼다', async () => {
    const handlers = createInstalledHandlers(
      null,
      fakeService({
        start: vi.fn(async () => {
          throw new Error('/home/user/secret');
        }),
      }),
    );

    const result = await handlers.pull({ ollamaTag: 'qwen3:8b' });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INTERNAL_ERROR');
      expect(result.message).not.toContain('secret');
    }
  });

  it('DB를 열지 못했으면 받기도 취소도 INTERNAL_ERROR다', async () => {
    const handlers = createInstalledHandlers(null, null);

    const pulled = await handlers.pull({ ollamaTag: 'qwen3:8b' });
    const cancelled = await handlers.cancel({ jobId: 'job-1' });

    expect(pulled.ok === false && pulled.code).toBe('INTERNAL_ERROR');
    expect(cancelled.ok === false && cancelled.code).toBe('INTERNAL_ERROR');
  });

  it('취소는 jobId를 서비스에 넘기고 null을 돌려준다', async () => {
    const service = fakeService();
    const handlers = createInstalledHandlers(null, service);

    const result = await handlers.cancel({ jobId: 'job-1' });

    expect(result).toEqual({ ok: true, data: null });
    expect(service.cancel).toHaveBeenCalledWith('job-1');
  });

  it('모르는 jobId 취소도 ok(null)이고, jobId가 비면 VALIDATION_ERROR다', async () => {
    const handlers = createInstalledHandlers(null, fakeService());

    expect(await handlers.cancel({ jobId: '없는-작업' })).toEqual({
      ok: true,
      data: null,
    });
    const invalid = await handlers.cancel({ jobId: '' });
    expect(invalid.ok === false && invalid.code).toBe('VALIDATION_ERROR');
  });
});

describe('installed:list · installed:selectFile · installed:create', () => {
  const HF_RECORD: InstalledModelRecord = {
    ...RECORD,
    id: 2,
    ollamaTag: null,
    source: 'hf',
    filePath: '/models/qwen3-0.6b-q4_k_m.gguf',
    revisionSha: 'abc123',
  };
  const ABSOLUTE_PATH = '/models/qwen3-0.6b-q4_k_m.gguf';
  const VALID_INPUT = {
    modelId: 'qwen3-0-6b',
    quantization: 'Q4_K_M',
    filePath: ABSOLUTE_PATH,
  };

  beforeEach(() => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function manualDeps(overrides: Partial<ManualInstalledDeps> = {}) {
    const deps: ManualInstalledDeps = {
      list: vi.fn(() => [RECORD, HF_RECORD]),
      service: {
        create: vi.fn(async () => ({ record: HF_RECORD, created: true })),
        unregister: vi.fn(),
      },
      ...overrides,
    };
    return deps;
  }

  it('목록은 저장소 항목을 InstalledModel로 바꿔 돌려주고 digest는 뺀다', async () => {
    const handlers = createInstalledHandlers(
      null,
      null,
      manualDeps(),
      null,
      null,
      async () => false,
    );

    const result = await handlers.list();

    expect(
      result.ok && result.data.items.map((i) => [i.id, i.fileFound]),
    ).toEqual([
      [1, null],
      [2, false],
    ]);
    expect(result.ok && result.data.items.some((i) => 'digest' in i)).toBe(
      false,
    );
  });

  it('목록은 저장소의 삭제되지 않은 항목 조회(listActive)만 쓴다', async () => {
    const list = vi.fn(() => []);
    const handlers = createInstalledHandlers(null, null, manualDeps({ list }));

    expect(await handlers.list()).toEqual({ ok: true, data: { items: [] } });
    expect(list).toHaveBeenCalledOnce();
  });

  it('user.db가 없으면 목록·등록은 INTERNAL_ERROR다', async () => {
    const handlers = createInstalledHandlers(null);

    expect(await handlers.list()).toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
    expect(await handlers.create(VALID_INPUT)).toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });

  it('파일 선택을 취소하면 data가 null이다', async () => {
    const handlers = createInstalledHandlers(null);

    expect(await handlers.selectFile(async () => null)).toEqual({
      ok: true,
      data: null,
    });
  });

  it('파일을 고르면 filePath를 돌려준다', async () => {
    const handlers = createInstalledHandlers(null);

    expect(await handlers.selectFile(async () => ABSOLUTE_PATH)).toEqual({
      ok: true,
      data: { filePath: ABSOLUTE_PATH },
    });
  });

  it('대화상자가 실패하면 INTERNAL_ERROR다', async () => {
    const handlers = createInstalledHandlers(null);

    const result = await handlers.selectFile(async () => {
      throw new Error('boom');
    });

    expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });

  it('정상 요청은 서비스에 넘기고 만든 항목과 created를 돌려준다', async () => {
    const deps = manualDeps();
    const handlers = createInstalledHandlers(null, null, deps);

    const result = await handlers.create({
      ...VALID_INPUT,
      quantization: ' Q4_K_M ',
      revisionSha: 'abc123',
    });

    expect(result).toEqual({
      ok: true,
      data: { item: toInstalledModel(HF_RECORD, true), created: true },
    });
    expect(deps.service.create).toHaveBeenCalledWith({
      modelId: 'qwen3-0-6b',
      quantization: 'Q4_K_M',
      revisionSha: 'abc123',
      filePath: ABSOLUTE_PATH,
    });
  });

  it('같은 파일을 다시 등록하면 created: false와 고친 항목을 돌려준다', async () => {
    const handlers = createInstalledHandlers(
      null,
      null,
      manualDeps({
        service: {
          create: vi.fn(async () => ({ record: HF_RECORD, created: false })),
          unregister: vi.fn(),
        },
      }),
    );

    const result = await handlers.create(VALID_INPUT);

    expect(result.ok && result.data.created).toBe(false);
    expect(result.ok && result.data.item.id).toBe(HF_RECORD.id);
  });

  it('hfRepoId는 앞뒤 공백을 지워 서비스에 넘기고, 응답 항목에도 hfRepoId가 있다', async () => {
    const deps = manualDeps({
      service: {
        create: vi.fn(async () => ({
          record: { ...HF_RECORD, hfRepoId: 'owner/repo' },
          created: true,
        })),
        unregister: vi.fn(),
      },
    });
    const handlers = createInstalledHandlers(null, null, deps);

    const result = await handlers.create({
      ...VALID_INPUT,
      hfRepoId: ' https://huggingface.co/owner/repo ',
    });

    expect(deps.service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        hfRepoId: 'https://huggingface.co/owner/repo',
      }),
    );
    expect(result.ok && result.data.item.hfRepoId).toBe('owner/repo');
  });

  it('revisionSha를 생략하면 서비스에도 생략해서 넘긴다', async () => {
    const deps = manualDeps();
    const handlers = createInstalledHandlers(null, null, deps);

    await handlers.create(VALID_INPUT);

    expect(deps.service.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ revisionSha: expect.anything() }),
    );
  });

  it('잘못된 요청은 서비스를 부르지 않고 VALIDATION_ERROR다', async () => {
    const deps = manualDeps();
    const handlers = createInstalledHandlers(null, null, deps);

    for (const raw of [
      null,
      {},
      { ...VALID_INPUT, modelId: '' },
      { ...VALID_INPUT, quantization: '  ' },
      { ...VALID_INPUT, filePath: 'models/a.gguf' },
      { ...VALID_INPUT, filePath: '../a.gguf' },
      { ...VALID_INPUT, filePath: '/models/a.bin' },
      { ...VALID_INPUT, filePath: '/models/a.gguf\0' },
      { ...VALID_INPUT, sizeBytes: 1 },
      { ...VALID_INPUT, hfRepoId: 1 },
      { ...VALID_INPUT, hfRepoId: 'a'.repeat(501) },
    ]) {
      expect(await handlers.create(raw)).toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(deps.service.create).not.toHaveBeenCalled();
  });

  it('.gguf 확장자는 대소문자를 구분하지 않는다', async () => {
    const handlers = createInstalledHandlers(null, null, manualDeps());

    const result = await handlers.create({
      ...VALID_INPUT,
      filePath: '/models/A.GGUF',
    });

    expect(result.ok).toBe(true);
  });

  it('없는 모델·없는 파일은 서비스가 던진 코드로 돌려준다', async () => {
    for (const [error, code] of [
      [new ManualModelNotFoundError('x'), 'MODEL_NOT_FOUND'],
      [new ManualFileNotFoundError(), 'FILE_NOT_FOUND'],
      [new ManualInvalidRepoError(), 'VALIDATION_ERROR'],
    ] as const) {
      const handlers = createInstalledHandlers(
        null,
        null,
        manualDeps({
          service: {
            create: vi.fn(async () => {
              throw error;
            }),
            unregister: vi.fn(),
          },
        }),
      );

      expect(await handlers.create(VALID_INPUT)).toMatchObject({
        ok: false,
        code,
      });
    }
  });

  it('예상하지 못한 오류는 INTERNAL_ERROR이고 로그에 경로를 남기지 않는다', async () => {
    const handlers = createInstalledHandlers(
      null,
      null,
      manualDeps({
        service: {
          create: vi.fn(async () => {
            throw new Error(`disk failure ${ABSOLUTE_PATH}`);
          }),
          unregister: vi.fn(),
        },
      }),
    );

    const result = await handlers.create(VALID_INPUT);

    expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain(
      ABSOLUTE_PATH,
    );
  });
});

describe('installed:unregister', () => {
  beforeEach(() => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function withService(unregister: (installedId: number) => void) {
    const deps: ManualInstalledDeps = {
      list: vi.fn(() => []),
      service: { create: vi.fn(), unregister: vi.fn(unregister) },
    };
    return { deps, handlers: createInstalledHandlers(null, null, deps) };
  }

  it('installedId를 서비스에 넘기고 null을 돌려준다', async () => {
    const { deps, handlers } = withService(() => {});

    expect(await handlers.unregister({ installedId: 2 })).toEqual({
      ok: true,
      data: null,
    });
    expect(deps.service.unregister).toHaveBeenCalledWith(2);
  });

  it('잘못된 요청 값은 서비스를 부르지 않고 VALIDATION_ERROR를 돌려준다', async () => {
    const { deps, handlers } = withService(() => {});

    for (const raw of [
      null,
      {},
      { installedId: 0 },
      { installedId: -1 },
      { installedId: 1.5 },
      { installedId: '1' },
      { installedId: 1, extra: true },
      { ollamaTag: 'qwen3:0.6b' },
    ]) {
      expect(await handlers.unregister(raw)).toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(deps.service.unregister).not.toHaveBeenCalled();
  });

  it('서비스 오류를 명세 코드로 바꾼다', async () => {
    for (const [error, code] of [
      [new ManualInstalledNotFoundError(2), 'INSTALLED_NOT_FOUND'],
      [new ManualNotHfError(), 'VALIDATION_ERROR'],
    ] as const) {
      const { handlers } = withService(() => {
        throw error;
      });

      expect(await handlers.unregister({ installedId: 2 })).toMatchObject({
        ok: false,
        code,
      });
    }
  });

  it('알 수 없는 오류는 내부 메시지를 숨기고 INTERNAL_ERROR로 감싼다', async () => {
    const { handlers } = withService(() => {
      throw new Error('disk I/O error /models/a.gguf');
    });

    const result = await handlers.unregister({ installedId: 2 });

    expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(result)).not.toContain('/models/a.gguf');
    expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain(
      '/models/a.gguf',
    );
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR를 돌려준다', async () => {
    expect(
      await createInstalledHandlers(null).unregister({ installedId: 2 }),
    ).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });
});

describe('installed:remove', () => {
  beforeEach(() => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fakeRemove(
    remove: InstalledRemoveService['remove'] = async (input) => ({
      ollamaTag: input.ollamaTag,
      freedBytes: 5_200_000_000,
    }),
  ) {
    const service: InstalledRemoveService = { remove: vi.fn(remove) };
    return service;
  }

  it('태그(앞뒤 공백 제거)와 sessionId를 서비스에 넘기고 결과를 돌려준다', async () => {
    const service = fakeRemove();
    const handlers = createInstalledHandlers(null, null, null, service);

    const result = await handlers.remove({
      ollamaTag: ' qwen3:8b ',
      sessionId: 3,
    });

    expect(result).toEqual({
      ok: true,
      data: { ollamaTag: 'qwen3:8b', freedBytes: 5_200_000_000 },
    });
    expect(service.remove).toHaveBeenCalledWith({
      ollamaTag: 'qwen3:8b',
      sessionId: 3,
    });
  });

  it('sessionId를 생략하면 서비스에도 생략해서 넘긴다', async () => {
    const service = fakeRemove();
    const handlers = createInstalledHandlers(null, null, null, service);

    await handlers.remove({ ollamaTag: 'qwen3:8b' });

    expect(service.remove).toHaveBeenCalledWith({ ollamaTag: 'qwen3:8b' });
  });

  it('잘못된 요청 값은 서비스를 부르지 않고 VALIDATION_ERROR를 돌려준다', async () => {
    const service = fakeRemove();
    const handlers = createInstalledHandlers(null, null, null, service);

    for (const raw of [
      null,
      {},
      { ollamaTag: '' },
      { ollamaTag: '   ' },
      { ollamaTag: 'qwen3 8b' },
      { ollamaTag: 'qwen3:' },
      { ollamaTag: 'a'.repeat(201) },
      { ollamaTag: 'qwen3:8b', sessionId: 0 },
      { ollamaTag: 'qwen3:8b', sessionId: 1.5 },
      { ollamaTag: 'qwen3:8b', installedId: 1 },
    ]) {
      const result = await handlers.remove(raw);
      expect(result.ok === false && result.code).toBe('VALIDATION_ERROR');
    }
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('서비스 오류를 명세 코드로 바꾼다', async () => {
    const cases: [Error, string][] = [
      [new ChatSessionNotFoundError(9), 'SESSION_NOT_FOUND'],
      [new InstalledNotFoundError('qwen3:8b'), 'INSTALLED_NOT_FOUND'],
      [new ModelNotRemovableError('chosen'), 'MODEL_NOT_REMOVABLE'],
      [new ModelNotRemovableError('notAddedBySession'), 'MODEL_NOT_REMOVABLE'],
      [new LocalModelBusyError('test'), 'LOCAL_MODEL_BUSY'],
      [new ModelPullInProgressError(), 'MODEL_PULL_IN_PROGRESS'],
      [new OllamaError('OLLAMA_UNAVAILABLE', '꺼짐'), 'OLLAMA_UNAVAILABLE'],
      [new OllamaError('OLLAMA_TIMEOUT', '응답 없음'), 'OLLAMA_TIMEOUT'],
    ];
    for (const [error, code] of cases) {
      const handlers = createInstalledHandlers(
        null,
        null,
        null,
        fakeRemove(async () => {
          throw error;
        }),
      );

      const result = await handlers.remove({ ollamaTag: 'qwen3:8b' });

      expect(result).toEqual({ ok: false, code, message: error.message });
    }
  });

  it('알 수 없는 오류는 내부 메시지를 숨기고 INTERNAL_ERROR로 감싼다', async () => {
    const handlers = createInstalledHandlers(
      null,
      null,
      null,
      fakeRemove(async () => {
        throw new Error('/home/user/secret');
      }),
    );

    const result = await handlers.remove({ ollamaTag: 'qwen3:8b' });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INTERNAL_ERROR');
      expect(result.message).not.toContain('secret');
    }
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR를 돌려준다', async () => {
    const handlers = createInstalledHandlers(null);

    const result = await handlers.remove({ ollamaTag: 'qwen3:8b' });

    expect(result.ok === false && result.code).toBe('INTERNAL_ERROR');
  });
});

describe('installed:checkUpdate', () => {
  const RESPONSE: UpdateCheckResponse = {
    installedRevision: 'aaaaaaaaaaaa',
    latestRevision: 'bbbbbbbbbbbb',
    hasUpdate: true,
    changedFiles: [{ fileName: 'model-Q4_K_M.gguf', sizeBytes: 10 }],
    downloadSizeBytes: 10,
    undeterminedReason: null,
  };

  beforeEach(() => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function withService(check: InstalledUpdateService['check']) {
    const service: InstalledUpdateService = { check: vi.fn(check) };
    return {
      service,
      handlers: createInstalledHandlers(null, null, null, null, service),
    };
  }

  it('installedId를 서비스에 넘기고 판정을 그대로 돌려준다', async () => {
    const { service, handlers } = withService(async () => RESPONSE);

    expect(await handlers.checkUpdate({ installedId: 2 })).toEqual({
      ok: true,
      data: RESPONSE,
    });
    expect(service.check).toHaveBeenCalledWith(2);
  });

  it('잘못된 요청 값은 서비스를 부르지 않고 VALIDATION_ERROR다', async () => {
    const { service, handlers } = withService(async () => RESPONSE);

    for (const raw of [
      null,
      {},
      { installedId: 0 },
      { installedId: 1.5 },
      { installedId: '1' },
      { installedId: 1, extra: true },
    ]) {
      expect(await handlers.checkUpdate(raw)).toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(service.check).not.toHaveBeenCalled();
  });

  it('user.db가 없으면 INTERNAL_ERROR다', async () => {
    const handlers = createInstalledHandlers(null);

    expect(await handlers.checkUpdate({ installedId: 1 })).toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });

  it('서비스·어댑터 오류를 명세 코드로 돌려준다', async () => {
    for (const [error, code] of [
      [new UpdateTargetNotFoundError(2), 'INSTALLED_NOT_FOUND'],
      [new UpdateFileNotFoundError(), 'FILE_NOT_FOUND'],
      [
        new HfHubError('NETWORK_UNAVAILABLE', '연결 실패'),
        'NETWORK_UNAVAILABLE',
      ],
      [
        new HfHubError('UPSTREAM_RATE_LIMITED', '요청 한도'),
        'UPSTREAM_RATE_LIMITED',
      ],
      [
        new OllamaRegistryError('NETWORK_UNAVAILABLE', '연결 실패'),
        'NETWORK_UNAVAILABLE',
      ],
      [
        new OllamaRegistryError('UPSTREAM_RATE_LIMITED', '요청 한도', {
          statusCode: 429,
        }),
        'UPSTREAM_RATE_LIMITED',
      ],
    ] as const) {
      const { handlers } = withService(async () => {
        throw error;
      });

      expect(await handlers.checkUpdate({ installedId: 2 })).toMatchObject({
        ok: false,
        code,
      });
    }
  });

  it('그 밖의 오류는 INTERNAL_ERROR이고 로그에 메시지(경로가 섞일 수 있음)를 남기지 않는다', async () => {
    for (const error of [
      new HfHubError('VALIDATION_ERROR', '/models/secret.gguf'),
      new Error('/models/secret.gguf'),
    ]) {
      const { handlers } = withService(async () => {
        throw error;
      });

      expect(await handlers.checkUpdate({ installedId: 2 })).toMatchObject({
        ok: false,
        code: 'INTERNAL_ERROR',
      });
    }
    expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain(
      '/models/secret.gguf',
    );
  });

  it('설치 기록 값이 잘못됐으면 INTERNAL_ERROR이고 로그로 오류 종류를 구분할 수 있다', async () => {
    const { handlers } = withService(async () => {
      throw new OllamaRecordInvalidError('digest');
    });

    expect(await handlers.checkUpdate({ installedId: 2 })).toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('OllamaRecordInvalidError'),
    );
  });
});
