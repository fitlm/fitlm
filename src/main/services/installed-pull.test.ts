import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { log } from '../logger';
import type { InstalledPullProgress } from '../../shared/ipc';
import { DiskSpaceInsufficientError } from './chat-compare';
import { ChatSessionNotFoundError } from './chat-service';
import {
  PullTagNotAllowedError,
  createInstalledPull,
  createPullCompletedHook,
  isHfTag,
  type InstalledPullDeps,
} from './installed-pull';
import type { PullJobOutcome, StartPullOptions } from './pull-manager';

const CATALOG = new Map([['qwen3:8b-q4_k_m', 5_000_000_000]]);
const CATALOG_TAG = 'qwen3:8b-q4_K_M';
const HF_TAG = 'hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M';

type StartCall = {
  tag: string;
  options: StartPullOptions | undefined;
};

function setup(overrides: Partial<InstalledPullDeps> = {}) {
  const starts: StartCall[] = [];
  const cancels: string[] = [];
  const events: InstalledPullProgress[] = [];
  const diskChecks: number[] = [];
  const deps: InstalledPullDeps = {
    pull: {
      startPull: (tag, _onProgress, options) => {
        starts.push({ tag, options });
        const outcome: PullJobOutcome = {
          status: 'completed',
          jobId: 'job-1',
          ollamaTag: tag,
        };
        return {
          jobId: 'job-1',
          ollamaTag: tag,
          completion: Promise.resolve(outcome),
        };
      },
      cancel: (jobId) => {
        cancels.push(jobId);
        return true;
      },
    },
    getVersion: async () => '0.40.20',
    listInstalledTags: async () => [],
    catalogFileSizes: CATALOG,
    checkDiskSpace: async (bytes) => {
      diskChecks.push(bytes);
      return { sufficient: true, availableBytes: 100e9 };
    },
    sessionExists: () => true,
    onProgress: (progress) => events.push(progress),
    generateJobId: () => 'skip-job',
    ...overrides,
  };
  return {
    service: createInstalledPull(deps),
    starts,
    cancels,
    events,
    diskChecks,
  };
}

describe('createInstalledPull', () => {
  beforeEach(() => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('허용 태그 검증', () => {
    it('models.json 태그는 대소문자·:latest가 달라도 받을 수 있고 Ollama에는 보낸 원문을 쓴다', async () => {
      const { service, starts } = setup();

      await service.start({ ollamaTag: 'QWEN3:8B-Q4_K_M' });

      expect(starts).toEqual([{ tag: 'QWEN3:8B-Q4_K_M', options: undefined }]);
    });

    it('models.json에도 hf.co 형식에도 없는 태그는 VALIDATION_ERROR로 막고 아무것도 호출하지 않는다', async () => {
      const getVersion = vi.fn(async () => '0.40.20');
      const { service, starts } = setup({ getVersion });

      for (const tag of [
        'llama3:70b',
        'a b',
        'hf.co/only-owner:Q4',
        'hf.co/a/b',
      ]) {
        await expect(service.start({ ollamaTag: tag })).rejects.toBeInstanceOf(
          PullTagNotAllowedError,
        );
      }
      expect(getVersion).not.toHaveBeenCalled();
      expect(starts).toEqual([]);
    });

    it('hf.co/{소유자}/{저장소}:{양자화} 형식만 hf 태그로 본다', () => {
      expect(isHfTag(HF_TAG)).toBe(true);
      expect(isHfTag('hf.co/o/r:IQ3_XXS')).toBe(true);
      expect(isHfTag('hf.co/o/r')).toBe(false);
      expect(isHfTag('hf.co/o/r:')).toBe(false);
      expect(isHfTag('hf.co/o/r/extra:Q4')).toBe(false);
      expect(isHfTag('https://hf.co/o/r:Q4')).toBe(false);
      expect(isHfTag('hf.co/o/r:Q4 K')).toBe(false);
    });
  });

  describe('시작 전 점검', () => {
    it('없는 sessionId는 SESSION_NOT_FOUND다', async () => {
      const { service, starts } = setup({ sessionExists: () => false });

      await expect(
        service.start({ ollamaTag: CATALOG_TAG, sessionId: 99 }),
      ).rejects.toBeInstanceOf(ChatSessionNotFoundError);
      expect(starts).toEqual([]);
    });

    it('Ollama가 꺼져 있으면 OLLAMA_UNAVAILABLE이고 받기를 시작하지 않는다', async () => {
      const { service, starts, diskChecks } = setup({
        getVersion: async () => {
          throw new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
        },
      });

      await expect(
        service.start({ ollamaTag: CATALOG_TAG }),
      ).rejects.toMatchObject({ code: 'OLLAMA_UNAVAILABLE' });
      expect(starts).toEqual([]);
      expect(diskChecks).toEqual([]);
    });

    it('카탈로그 태그는 파일 크기로 디스크를 점검하고 부족하면 DISK_SPACE_INSUFFICIENT로 막는다', async () => {
      const { service, starts, diskChecks } = setup({
        checkDiskSpace: async () => ({
          sufficient: false,
          availableBytes: 1e9,
        }),
      });

      const error = await service
        .start({ ollamaTag: CATALOG_TAG })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(DiskSpaceInsufficientError);
      expect(error).toMatchObject({
        code: 'DISK_SPACE_INSUFFICIENT',
        requiredBytes: 5_000_000_000,
        availableBytes: 1e9,
      });
      expect(starts).toEqual([]);
      expect(diskChecks).toEqual([]);
    });

    it('여유 공간이 충분하면 점검한 크기로 받기를 시작한다', async () => {
      const { service, starts, diskChecks } = setup();

      const result = await service.start({ ollamaTag: CATALOG_TAG });

      expect(result).toEqual({ jobId: 'job-1' });
      expect(diskChecks).toEqual([5_000_000_000]);
      expect(starts).toHaveLength(1);
    });

    it('hf.co 태그는 후보 넓히기 값으로 크기를 찾아 디스크를 미리 확인한다', async () => {
      const seen: string[] = [];
      const { service, diskChecks } = setup({
        getHfFileSize: async (tag) => {
          seen.push(tag);
          return 4_900_000_000;
        },
        checkDiskSpace: async (bytes) => {
          diskChecks.push(bytes);
          return { sufficient: false, availableBytes: 1e9 };
        },
      });

      await expect(service.start({ ollamaTag: HF_TAG })).rejects.toMatchObject({
        code: 'DISK_SPACE_INSUFFICIENT',
      });
      expect(seen).toEqual([HF_TAG]);
      expect(diskChecks).toEqual([4_900_000_000]);
    });

    it('hf.co 태그 크기를 모르면(null) 디스크 사전 점검을 건너뛴다', async () => {
      const { service, starts, diskChecks } = setup({
        getHfFileSize: async () => null,
      });

      await service.start({ ollamaTag: HF_TAG });

      expect(diskChecks).toEqual([]);
      expect(starts).toHaveLength(1);
    });

    it('hf.co 태그는 크기를 몰라 디스크 사전 점검을 건너뛴다', async () => {
      const { service, starts, diskChecks } = setup();

      await service.start({ ollamaTag: HF_TAG });

      expect(diskChecks).toEqual([]);
      expect(starts).toEqual([{ tag: HF_TAG, options: undefined }]);
    });

    it('이미 설치된 태그를 다시 받을 때는 늘어나는 양을 몰라 디스크 점검을 건너뛴다', async () => {
      const { service, diskChecks, starts } = setup({
        listInstalledTags: async () => ['qwen3:8b-q4_K_M'],
      });

      await service.start({ ollamaTag: CATALOG_TAG });

      expect(diskChecks).toEqual([]);
      expect(starts).toHaveLength(1);
    });
  });

  describe('세션과 함께 받을 때', () => {
    it('sessionId를 PullManager에 넘겨 받은 뒤 표시하게 한다', async () => {
      const { service, starts } = setup();

      await service.start({ ollamaTag: CATALOG_TAG, sessionId: 4 });

      expect(starts).toEqual([{ tag: CATALOG_TAG, options: { sessionId: 4 } }]);
    });

    it('이미 있는 태그면 받지 않고 success 이벤트만 보낸다(비교 전부터 있던 모델)', async () => {
      vi.useFakeTimers();
      const { service, starts, events, diskChecks } = setup({
        listInstalledTags: async () => ['Qwen3:8B-Q4_K_M'],
      });

      const result = await service.start({
        ollamaTag: CATALOG_TAG,
        sessionId: 4,
      });

      // 응답보다 이벤트가 먼저 가지 않는다
      expect(result).toEqual({ jobId: 'skip-job' });
      expect(events).toEqual([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual([
        { jobId: 'skip-job', ollamaTag: CATALOG_TAG, status: 'success' },
      ]);
      expect(starts).toEqual([]);
      expect(diskChecks).toEqual([]);
    });
  });

  it('completion이 거부돼도 처리하지 않은 거부가 남지 않는다', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { service } = setup({
      pull: {
        startPull: (tag) => ({
          jobId: 'job-x',
          ollamaTag: tag,
          completion: Promise.reject(new Error('실패')),
        }),
        cancel: () => true,
      },
    });

    await service.start({ ollamaTag: CATALOG_TAG });

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  });

  it('취소는 PullManager.cancel로 넘기고 모르는 jobId여도 던지지 않는다', () => {
    const { service, cancels } = setup({
      pull: {
        startPull: () => {
          throw new Error('사용 안 함');
        },
        cancel: () => false,
      },
    });

    expect(() => service.cancel('없는-작업')).not.toThrow();
    expect(cancels).toEqual([]);
  });
});

describe('createPullCompletedHook', () => {
  beforeEach(() => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('받기가 끝나면 스캔하고, 세션이 없으면 표시하지 않는다', async () => {
    const scan = vi.fn(async () => true);
    const mark = vi.fn(() => true);
    const hook = createPullCompletedHook({ scan, markAddedBySession: mark });

    await hook({ ollamaTag: CATALOG_TAG });

    expect(scan).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
  });

  it('세션 id가 있으면 스캔한 뒤에 표시한다', async () => {
    const order: string[] = [];
    const hook = createPullCompletedHook({
      scan: async () => {
        order.push('scan');
        return true;
      },
      markAddedBySession: (tag, sessionId) => {
        order.push(`mark:${tag}:${sessionId}`);
        return true;
      },
    });

    await hook({ ollamaTag: CATALOG_TAG, sessionId: 4 });

    expect(order).toEqual(['scan', `mark:${CATALOG_TAG}:4`]);
  });

  it('첫 표시가 실패하면(합쳐진 옛 스캔) 한 번 더 스캔하고 다시 표시한다', async () => {
    const scan = vi.fn(async () => true);
    const mark = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const hook = createPullCompletedHook({ scan, markAddedBySession: mark });

    await hook({ ollamaTag: CATALOG_TAG, sessionId: 4 });

    expect(scan).toHaveBeenCalledTimes(2);
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('스캔이 실패하면 표시하지 않고 던지지도 않는다', async () => {
    const mark = vi.fn(() => true);
    const hook = createPullCompletedHook({
      scan: async () => false,
      markAddedBySession: mark,
    });

    await expect(
      hook({ ollamaTag: CATALOG_TAG, sessionId: 4 }),
    ).resolves.toBeUndefined();
    expect(mark).not.toHaveBeenCalled();
  });

  it('스캔이 예외를 던져도 후처리는 던지지 않는다', async () => {
    const hook = createPullCompletedHook({
      scan: async () => {
        throw new Error('DB 오류');
      },
      markAddedBySession: () => true,
    });

    await expect(
      hook({ ollamaTag: CATALOG_TAG, sessionId: 4 }),
    ).resolves.toBeUndefined();
  });
});
