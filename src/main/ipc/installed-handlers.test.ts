import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiskSpaceInsufficientError } from '../services/chat-compare';
import { ChatSessionNotFoundError } from '../services/chat-service';
import {
  PullTagNotAllowedError,
  type InstalledPullService,
} from '../services/installed-pull';
import { OllamaError } from '../adapters/ollama';
import type { InstalledModelRecord } from '../db/installed-repository';
import { log } from '../logger';
import type { InstalledScanResult } from '../services/installed-scan';
import {
  createInstalledHandlers,
  toInstalledModel,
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
            installedAt: '2026-12-06T00:00:00.000Z',
            source: 'ollama',
            sizeBytes: 522_000_000,
            filePath: null,
            removedAt: null,
          },
        ],
      },
    });
  });

  it('toInstalledModel은 digest를 뺀다', () => {
    expect(toInstalledModel(RECORD)).not.toHaveProperty('digest');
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
