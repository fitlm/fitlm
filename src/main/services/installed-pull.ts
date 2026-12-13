// 설치 모델 탭의 모델 받기(F4-4). 시작 전 점검을 하고 PullManager에 맡긴다.
// Ollama·DB·디스크는 주입받아 Electron·네트워크 없이 테스트한다.
import { randomUUID } from 'node:crypto';
import { log } from '../logger';
import type { InstalledPullProgress } from '../../shared/ipc';
import { DiskSpaceInsufficientError } from './chat-compare';
import { ChatSessionNotFoundError } from './chat-service';
import { normalizeOllamaTag } from './installed-sync';
import type { PullCompletedHook, PullManager } from './pull-manager';

export class PullTagNotAllowedError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor(ollamaTag: string) {
    super(`받을 수 없는 태그 형식입니다: ${ollamaTag}`);
    this.name = 'PullTagNotAllowedError';
  }
}

// hf.co/{소유자}/{저장소}:{양자화}. 양자화까지 있어야 Ollama가 파일 하나를 고른다.
const HF_TAG_PATTERN =
  /^hf\.co\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/;

function safeNormalize(ollamaTag: string): string | null {
  try {
    return normalizeOllamaTag(ollamaTag);
  } catch {
    return null;
  }
}

export function isHfTag(ollamaTag: string): boolean {
  return HF_TAG_PATTERN.test(ollamaTag);
}

export type InstalledPullInput = {
  ollamaTag: string;
  sessionId?: number;
};

export type InstalledPullDeps = {
  pull: Pick<PullManager, 'startPull' | 'cancel'>;
  // 꺼져 있으면 OllamaError(OLLAMA_UNAVAILABLE)를 던진다
  getVersion: () => Promise<string>;
  listInstalledTags: () => Promise<string[]>;
  // models.json 태그(정규화)별 파일 크기. 허용 태그 판정과 디스크 사전 점검에 쓴다.
  catalogFileSizes: ReadonlyMap<string, number>;
  // hf.co 태그의 파일 크기(후보 넓히기 F1-3 캐시·저장소 조회). 모르면 null이고 던지지 않는다.
  // 없으면 hf.co 태그는 디스크 사전 점검을 건너뛴다.
  getHfFileSize?: (ollamaTag: string) => Promise<number | null>;
  checkDiskSpace: (
    requiredBytes: number,
  ) => Promise<{ sufficient: boolean; availableBytes: number }>;
  sessionExists: (sessionId: number) => boolean;
  onProgress: (progress: InstalledPullProgress) => void;
  generateJobId?: () => string;
};

export type InstalledPullService = ReturnType<typeof createInstalledPull>;

export function createInstalledPull(deps: InstalledPullDeps) {
  const generateJobId = deps.generateJobId ?? (() => randomUUID());

  return {
    /** 받기를 시작하고 jobId를 바로 돌려준다. 진행·끝은 `onProgress` 이벤트로 간다. */
    async start(input: InstalledPullInput): Promise<{ jobId: string }> {
      const ollamaTag = input.ollamaTag.trim();
      const key = safeNormalize(ollamaTag);
      const catalogSize =
        key === null ? undefined : deps.catalogFileSizes.get(key);
      // models.json 태그와 hf.co 태그만 받는다. 아무 태그나 받게 두지 않는다(명세 F1-3 HF 후보).
      if (key === null || (catalogSize === undefined && !isHfTag(ollamaTag))) {
        throw new PullTagNotAllowedError(ollamaTag);
      }
      if (
        input.sessionId !== undefined &&
        !deps.sessionExists(input.sessionId)
      ) {
        throw new ChatSessionNotFoundError(input.sessionId);
      }

      // 꺼져 있으면 여기서 OLLAMA_UNAVAILABLE을 낸다. 받기를 시작한 뒤에야 알리지 않는다.
      await deps.getVersion();
      const wasInstalled = (await deps.listInstalledTags()).some(
        (tag) => safeNormalize(tag) === key,
      );

      // 비교 단계에서 이미 있는 모델은 받지 않고 바로 끝낸다. 비교 전부터 있던 모델이라
      // 세션 표시를 남기지 않아 F4-5 삭제 대상에서 빠진다(명세 F4-4).
      if (input.sessionId !== undefined && wasInstalled) {
        const jobId = generateJobId();
        // 응답이 렌더러에 닿은 뒤에 이벤트가 가도록 한 박자 늦춘다.
        setTimeout(
          () => deps.onProgress({ jobId, ollamaTag, status: 'success' }),
          0,
        );
        return { jobId };
      }

      // hf.co 태그는 후보 넓히기 값으로 크기를 찾고, 모르면 건너뛴다. 이미 있는 모델을 갱신할 때도
      // 늘어나는 양을 모르므로 건너뛴다.
      const requiredBytes = wasInstalled
        ? undefined
        : (catalogSize ??
          (isHfTag(ollamaTag)
            ? ((await deps.getHfFileSize?.(ollamaTag)) ?? undefined)
            : undefined));
      if (requiredBytes !== undefined && requiredBytes > 0) {
        const disk = await deps.checkDiskSpace(requiredBytes);
        if (!disk.sufficient) {
          throw new DiskSpaceInsufficientError(
            requiredBytes,
            disk.availableBytes,
          );
        }
      }

      const handle = deps.pull.startPull(
        ollamaTag,
        deps.onProgress,
        input.sessionId === undefined
          ? undefined
          : { sessionId: input.sessionId },
      );
      // 실패·취소는 끝 이벤트로 이미 알렸다. 여기서는 처리하지 않은 거부가 남지 않게만 한다.
      handle.completion.catch((e: unknown) => {
        log.warn(`모델 받기 실패 jobId=${handle.jobId}`, e);
      });
      return { jobId: handle.jobId };
    },

    /** 모르는 jobId(이미 끝났거나 없는 값)도 오류가 아니다. */
    cancel(jobId: string): void {
      deps.pull.cancel(jobId);
    },
  };
}

export type PullCompletedDeps = {
  // 설치 모델을 다시 읽어 user.db와 맞춘다. 성공 여부만 돌려준다.
  scan: () => Promise<boolean>;
  markAddedBySession: (ollamaTag: string, sessionId: number) => boolean;
};

/**
 * 받기가 끝난 뒤 스캔하고(F4-1 트리거 "F4-4 완료 직후") 세션 id가 있으면 표시한다.
 * 설치 모델 탭과 F5-3 비교 두 경로가 같은 PullManager를 거치므로 한 곳에서 처리한다.
 */
export function createPullCompletedHook(
  deps: PullCompletedDeps,
): PullCompletedHook {
  return async ({ ollamaTag, sessionId }) => {
    try {
      if (!(await deps.scan())) {
        log.warn('받기 뒤 설치 모델 스캔에 실패했습니다');
        return;
      }
      if (sessionId === undefined) return;
      if (deps.markAddedBySession(ollamaTag, sessionId)) return;
      // 받기가 끝나기 전에 시작한 스캔과 합쳐져 새 모델이 빠졌을 수 있어 한 번 더 읽는다.
      if (
        (await deps.scan()) &&
        deps.markAddedBySession(ollamaTag, sessionId)
      ) {
        return;
      }
      log.warn(`세션 표시를 남기지 못했습니다 sessionId=${sessionId}`);
    } catch (e) {
      log.warn('받기 뒤 후처리 실패', e);
    }
  };
}
