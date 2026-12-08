// 설치 모델 삭제(F4-5). 비교 뒤 고르지 않은 모델 정리와 설치 모델 탭의 "삭제" 버튼이 쓴다.
// Ollama·DB·잠금은 주입받아 Electron·네트워크 없이 테스트한다.
// Ollama 모델(source 'ollama')만 지운다. hf 행은 파일을 지우지 않고 목록에서만 빼므로
// installed:unregister(installed-manual.ts)가 맡는다.
import type { OllamaModelInfo } from '../adapters/ollama';
import type { InstalledModelRecord } from '../db/installed-repository';
import { log } from '../logger';
import { ChatSessionNotFoundError } from './chat-service';
import { normalizeOllamaTag } from './installed-sync';
import { LocalModelBusyError, type LocalModelLock } from './local-model-lock';

export class InstalledNotFoundError extends Error {
  readonly code = 'INSTALLED_NOT_FOUND';
  constructor(ollamaTag: string) {
    super(`Ollama에 없는 모델입니다: ${ollamaTag}`);
    this.name = 'InstalledNotFoundError';
  }
}

export class ModelNotRemovableError extends Error {
  readonly code = 'MODEL_NOT_REMOVABLE';
  constructor(reason: 'chosen' | 'notAddedBySession') {
    super(
      reason === 'chosen'
        ? '이 세션에서 최종 선택한 모델이라 지우지 않습니다'
        : '이 세션에서 새로 받은 모델이 아니라 지우지 않습니다',
    );
    this.name = 'ModelNotRemovableError';
  }
}

// 받는 중(이미 있는 모델의 업데이트 포함)에 지우면 받기가 끝날 때 매니페스트를 다시 써서 모델이
// 되살아나거나, 받기가 다시 쓰려던 블롭이 지워져 깨질 수 있고, 받기 뒤 스캔과 삭제 표시도 엇갈린다.
// 다른 기능(F5-3 비교)이 건 받기일 수 있어 몰래 취소하지 않고 막는다. 생성 잠금(LOCAL_MODEL_BUSY)과
// 다른 코드를 쓰는 이유: 화면이 받기 진행률을 보여 주고 받기 취소를 안내할 수 있어야 한다(명세 11장).
export class ModelPullInProgressError extends Error {
  readonly code = 'MODEL_PULL_IN_PROGRESS';
  constructor() {
    super('이 모델을 받는 중입니다. 받기가 끝나거나 취소한 뒤 다시 시도하세요');
    this.name = 'ModelPullInProgressError';
  }
}

export type InstalledRemoveInput = {
  ollamaTag: string;
  sessionId?: number;
};

export type InstalledRemoveResult = {
  // 요청한 태그(앞뒤 공백 제거). 화면이 보낸 값과 맞춰 보기 쉽게 돌려준다.
  ollamaTag: string;
  freedBytes: number;
};

type TagListEntry = Pick<OllamaModelInfo, 'name' | 'sizeBytes' | 'digest'>;

export type InstalledRemoveDeps = {
  // main.ts의 LocalModelLock 하나를 넘긴다. 테스트·해결 대화가 생성 중인 모델이면 막는다.
  lock: Pick<LocalModelLock, 'holderUsing'>;
  // 줄 서 있거나 받는 중이거나 받은 뒤 후처리 중인 태그면 true(PullManager.isPulling)
  isPulling: (ollamaTag: string) => boolean;
  // Ollama GET /api/tags. 꺼져 있으면 OllamaError(OLLAMA_UNAVAILABLE)
  listModels: () => Promise<TagListEntry[]>;
  // Ollama DELETE /api/delete. 없는 모델(404)이면 false
  deleteModel: (model: string) => Promise<boolean>;
  getSession: (sessionId: number) => { chosenOllamaTag: string | null } | null;
  getActiveByTag: (
    ollamaTag: string,
  ) => Pick<
    InstalledModelRecord,
    'id' | 'ollamaTag' | 'addedBySessionId'
  > | null;
  markRemoved: (id: number) => boolean;
};

/**
 * 지워서 디스크에서 돌려받는 용량을 삭제 전 /api/tags로 어림한다(명세 F4-5 `freedBytes`).
 * Ollama는 다른 모델이 함께 쓰지 않는 블롭만 지운다. 같은 digest(같은 매니페스트)의 다른 이름이
 * 남아 있으면 지워지는 블롭이 없으므로 0이다(qwen3:8b와 qwen3:8b-q4_K_M 같은 별칭, 실기 확인).
 * 디스크 여유 공간의 전후 차이는 쓰지 않는다. 다른 모델을 받는 중이거나 다른 프로그램이 쓰면 값이
 * 섞이고, 앱이 Ollama 모델 폴더를 확실히 알 수 없다(Linux 서비스 설치, OLLAMA_MODELS).
 * 남는 오차: 매니페스트는 달라도 가중치 블롭을 함께 쓰는 모델(`ollama create`의 FROM)이 남아 있으면
 * 실제보다 크게 잡힌다. 레이어 목록은 HTTP API로 알 수 없다.
 */
export function estimateFreedBytes(
  target: TagListEntry,
  models: readonly TagListEntry[],
): number {
  const targetKey = tagKey(target.name);
  const shared =
    target.digest !== null &&
    models.some(
      (m) => m.digest === target.digest && tagKey(m.name) !== targetKey,
    );
  if (shared) return 0;
  // 크기를 모르면 돌려받았다고 말할 근거가 없어 0으로 둔다(/api/tags는 보통 size를 준다).
  return target.sizeBytes !== null && target.sizeBytes > 0
    ? target.sizeBytes
    : 0;
}

// 형식이 이상한 이름은 어떤 요청 태그와도 같지 않게 둔다(/api/tags에 그런 이름이 와도 삭제를 막지 않게).
function tagKey(ollamaTag: string): string | null {
  try {
    return normalizeOllamaTag(ollamaTag);
  } catch {
    return null;
  }
}

export type InstalledRemoveService = ReturnType<typeof createInstalledRemove>;

export function createInstalledRemove(deps: InstalledRemoveDeps) {
  // Ollama에서 사라진 태그의 활성 행에 removedAt을 찍어 스캔을 기다리지 않고 목록에서 빠지게 한다.
  // 실패해도 Ollama 쪽 결과(삭제됨·없음)를 뒤집지 않는다. 다음 스캔(F4-1)이 같은 표시를 남긴다.
  // 예전 대소문자 중복으로 같은 태그의 활성 행이 여럿일 수 있어(스캔 전까지) 남김없이 찍는다.
  function markGone(ollamaTag: string): void {
    try {
      for (
        let row = deps.getActiveByTag(ollamaTag);
        row !== null;
        row = deps.getActiveByTag(ollamaTag)
      ) {
        // 찍지 못했는데 같은 행이 다시 나오면 끝나지 않으므로 멈춘다.
        if (!deps.markRemoved(row.id)) break;
      }
    } catch (e) {
      log.warn('삭제한 모델의 설치 기록을 갱신하지 못했습니다', e);
    }
  }

  return {
    /**
     * 판정 순서: 세션 존재 → Ollama 목록(꺼짐·없음) → 세션 안전장치 → 사용 중(생성·받기) → 삭제.
     * 없는 모델은 안전장치보다 먼저 알린다. 지울 것이 없으니 지켜야 할 것도 없고, DB 행도 정리한다.
     * 사용 중 확인은 삭제 직전에 한다. 확인과 삭제 사이에 다른 작업이 끼어들 틈을 줄이기 위해서다.
     */
    async remove(input: InstalledRemoveInput): Promise<InstalledRemoveResult> {
      const ollamaTag = input.ollamaTag.trim();
      // 핸들러가 zod로 형식을 확인했다. 여기서 던지면 INTERNAL_ERROR가 된다.
      const key = normalizeOllamaTag(ollamaTag);
      const sessionId = input.sessionId;

      // F4-4 installed:pull과 같이 없는 세션은 Ollama를 부르기 전에 막는다.
      let session: { chosenOllamaTag: string | null } | null = null;
      if (sessionId !== undefined) {
        session = deps.getSession(sessionId);
        if (session === null) throw new ChatSessionNotFoundError(sessionId);
      }

      const models = await deps.listModels();
      const target = models.find((m) => tagKey(m.name) === key);
      if (target === undefined) {
        markGone(ollamaTag);
        throw new InstalledNotFoundError(ollamaTag);
      }

      const row = deps.getActiveByTag(ollamaTag);
      if (session !== null) {
        if (
          session.chosenOllamaTag !== null &&
          tagKey(session.chosenOllamaTag) === key
        ) {
          throw new ModelNotRemovableError('chosen');
        }
        // DB 행이 없으면 이 세션이 받았다는 근거가 없다. 받기 뒤 스캔이 실패해 표시를 못 남긴 경우로,
        // 지우지 않는 쪽이 안전하다. 설치 모델 탭에서 sessionId 없이 지울 수 있다.
        if (row === null || row.addedBySessionId !== sessionId) {
          throw new ModelNotRemovableError('notAddedBySession');
        }
      }

      // 잠금은 생성에 쓰는 태그를 원문 그대로(공백·:latest만 맞춰) 비교하므로, 대소문자가 다르게
      // 들어온 경우를 줄이려고 요청 값·Ollama 이름·저장된 이름을 모두 확인한다.
      for (const name of new Set([ollamaTag, target.name, row?.ollamaTag])) {
        if (name === undefined || name === null) continue;
        const holder = deps.lock.holderUsing(name);
        if (holder !== null) throw new LocalModelBusyError(holder);
      }
      if (deps.isPulling(ollamaTag)) throw new ModelPullInProgressError();

      const freedBytes = estimateFreedBytes(target, models);
      // Ollama가 준 원문 이름을 보낸다(저장·요청은 원문, 비교만 정규화).
      const deleted = await deps.deleteModel(target.name);
      // 기다리는 동안 스캔이 행을 바꿨을 수 있어 다시 찾는다.
      markGone(ollamaTag);
      if (!deleted) throw new InstalledNotFoundError(ollamaTag);
      // 모델 실행 설정(model_settings)은 지우지 않는다. 같은 태그를 다시 받으면 그대로 쓴다(명세 F4-5).
      return { ollamaTag, freedBytes };
    },
  };
}
