import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
