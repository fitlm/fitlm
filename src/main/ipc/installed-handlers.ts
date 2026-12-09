// installed:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import path from 'node:path';
import { z } from 'zod';
import { HfHubError } from '../adapters/hf-hub';
import { statRegularFile } from '../adapters/local-file';
import { OllamaError } from '../adapters/ollama';
import { OllamaRegistryError } from '../adapters/ollama-registry';
import type { InstalledModelRecord } from '../db/installed-repository';
import { log } from '../logger';
import { DiskSpaceInsufficientError } from '../services/chat-compare';
import { ChatSessionNotFoundError } from '../services/chat-service';
import type { InstalledPullService } from '../services/installed-pull';
import { PullTagNotAllowedError } from '../services/installed-pull';
import {
  ManualFileNotFoundError,
  ManualInstalledNotFoundError,
  ManualInvalidRepoError,
  ManualModelNotFoundError,
  ManualNotHfError,
  type ManualInstalledService,
} from '../services/installed-manual';
import type { InstalledScanResult } from '../services/installed-scan';
import {
  InstalledNotFoundError,
  ModelNotRemovableError,
  ModelPullInProgressError,
  type InstalledRemoveService,
} from '../services/installed-remove';
import { normalizeOllamaTag } from '../services/installed-sync';
import {
  UpdateFileNotFoundError,
  UpdateTargetNotFoundError,
  type InstalledUpdateService,
} from '../services/installed-update';
import { LocalModelBusyError } from '../services/local-model-lock';
import type {
  InstalledCreateResponse,
  InstalledModel,
  InstalledRemoveResponse,
  IpcResult,
  UpdateCheckResponse,
} from '../../shared/ipc';
import { fail, ok } from './result';

const PullInputSchema = z.strictObject({
  ollamaTag: z.string().trim().min(1).max(200),
  sessionId: z.number().int().positive().optional(),
});

// 비교할 때 쓰는 정규화가 실패하는 태그(내부 공백, 콜론 뒤가 빔 등)는 Ollama 태그가 아니다.
const RemoveInputSchema = z.strictObject({
  ollamaTag: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((tag) => {
      try {
        normalizeOllamaTag(tag);
        return true;
      } catch {
        return false;
      }
    }, 'Ollama 태그 형식이 아닙니다'),
  sessionId: z.number().int().positive().optional(),
});

const PullCancelInputSchema = z.strictObject({
  jobId: z.string().min(1),
});

// 렌더러 값은 믿지 않는다. 절대 경로와 .gguf 확장자(대소문자 무시)만 받는다.
// .gguf 검사는 명세 F4-2에 없는 추가 검증이다.
const CreateInputSchema = z.strictObject({
  modelId: z.string().trim().min(1).max(200),
  quantization: z.string().trim().min(1).max(50),
  revisionSha: z.string().trim().min(1).max(200).optional(),
  // 형식(주소나 owner/repo) 검사는 서비스가 한다. 빈 값은 저장소를 넣지 않은 것이다.
  hfRepoId: z.string().trim().max(500).optional(),
  filePath: z
    .string()
    .min(1)
    .max(4096)
    .refine((p) => !p.includes('\0'), '경로에 널 문자를 쓸 수 없습니다')
    .refine((p) => path.isAbsolute(p), '절대 경로여야 합니다')
    .refine(
      (p) => p.toLowerCase().endsWith('.gguf'),
      '.gguf 파일이어야 합니다',
    ),
});

const InstalledIdInputSchema = z.strictObject({
  installedId: z.number().int().positive(),
});

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export type ManualInstalledDeps = {
  list: () => InstalledModelRecord[];
  service: ManualInstalledService;
};

export type InstalledScanner = () => Promise<InstalledScanResult>;

// hf 행의 파일이 지금 있는지(InstalledModel.fileFound). 던지지 않는다.
export type FileExists = (filePath: string) => Promise<boolean>;

const fileExistsOnDisk: FileExists = async (filePath) =>
  (await statRegularFile(filePath)) !== null;

// digest 같은 저장소 내부 값은 명세 InstalledModel에 없어 뺀다.
export function toInstalledModel(
  record: InstalledModelRecord,
  fileFound: boolean | null,
): InstalledModel {
  return {
    id: record.id,
    modelId: record.modelId,
    model: record.model,
    ollamaTag: record.ollamaTag,
    quantization: record.quantization,
    revisionSha: record.revisionSha,
    hfRepoId: record.hfRepoId,
    installedAt: record.installedAt,
    source: record.source,
    sizeBytes: record.sizeBytes,
    filePath: record.filePath,
    removedAt: record.removedAt,
    fileFound,
  };
}

// hf 행만 파일을 확인한다(행끼리 동시에). ollama 행의 파일은 Ollama가 관리하므로 null이다.
async function toInstalledModels(
  records: readonly InstalledModelRecord[],
  fileExists: FileExists,
): Promise<InstalledModel[]> {
  return Promise.all(
    records.map(async (record) =>
      toInstalledModel(
        record,
        record.source === 'hf'
          ? record.filePath !== null && (await fileExists(record.filePath))
          : null,
      ),
    ),
  );
}

// user.db를 열지 못했으면 scanner·pullService·removeService·updateService가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function createInstalledHandlers(
  scanner: InstalledScanner | null,
  pullService: InstalledPullService | null = null,
  manual: ManualInstalledDeps | null = null,
  removeService: InstalledRemoveService | null = null,
  updateService: InstalledUpdateService | null = null,
  fileExists: FileExists = fileExistsOnDisk,
) {
  // 앱 시작 스캔과 탭 진입 스캔이 겹치면 새로 시작하지 않고 진행 중인 결과를 함께 쓴다.
  let inFlight: Promise<InstalledScanResult> | null = null;

  function scanOnce(run: InstalledScanner): Promise<InstalledScanResult> {
    if (inFlight === null) {
      const current = run().finally(() => {
        inFlight = null;
      });
      inFlight = current;
    }
    return inFlight;
  }

  async function scan(): Promise<IpcResult<{ items: InstalledModel[] }>> {
    if (scanner === null) {
      return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    }
    try {
      const result = await scanOnce(scanner);
      log.info(
        `설치 모델 스캔: 추가 ${result.added}, 갱신 ${result.updated}, 삭제 ${result.removed}, 변경 없음 ${result.unchanged}, 건너뜀 ${result.skippedInvalid}`,
      );
      return ok({ items: await toInstalledModels(result.items, fileExists) });
    } catch (e) {
      if (e instanceof OllamaError) {
        return fail(e.code, e.message);
      }
      log.error('설치 모델 스캔 실패', e);
      return fail('INTERNAL_ERROR', '설치 모델을 확인하지 못했습니다');
    }
  }

  async function pull(raw: unknown): Promise<IpcResult<{ jobId: string }>> {
    const input = PullInputSchema.safeParse(raw);
    if (!input.success) return fail('VALIDATION_ERROR', input.error.message);
    if (pullService === null) {
      return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    }
    try {
      return ok(await pullService.start(input.data));
    } catch (e) {
      if (
        e instanceof PullTagNotAllowedError ||
        e instanceof ChatSessionNotFoundError ||
        e instanceof DiskSpaceInsufficientError ||
        e instanceof OllamaError
      ) {
        return fail(e.code, e.message);
      }
      log.error('모델 받기 시작 실패', e);
      return fail('INTERNAL_ERROR', '모델 받기를 시작하지 못했습니다');
    }
  }

  // 모르는 jobId(이미 끝났거나 없는 값)도 성공이다. 취소 버튼과 끝 이벤트가 엇갈릴 수 있다.
  async function cancel(raw: unknown): Promise<IpcResult<null>> {
    const input = PullCancelInputSchema.safeParse(raw);
    if (!input.success) return fail('VALIDATION_ERROR', input.error.message);
    if (pullService === null) {
      return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    }
    pullService.cancel(input.data.jobId);
    return ok(null);
  }

  async function remove(
    raw: unknown,
  ): Promise<IpcResult<InstalledRemoveResponse>> {
    const input = RemoveInputSchema.safeParse(raw);
    if (!input.success) {
      return fail('VALIDATION_ERROR', z.prettifyError(input.error));
    }
    if (removeService === null) {
      return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    }
    try {
      return ok(await removeService.remove(input.data));
    } catch (e) {
      if (
        e instanceof InstalledNotFoundError ||
        e instanceof ModelNotRemovableError ||
        e instanceof ModelPullInProgressError ||
        e instanceof LocalModelBusyError ||
        e instanceof ChatSessionNotFoundError ||
        e instanceof OllamaError
      ) {
        return fail(e.code, e.message);
      }
      log.error('모델 삭제 실패', e);
      return fail('INTERNAL_ERROR', '모델을 삭제하지 못했습니다');
    }
  }

  // user.db만 읽는다. Ollama는 부르지 않는다(명세 F4-2).
  async function list(): Promise<IpcResult<{ items: InstalledModel[] }>> {
    if (manual === null) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    try {
      return ok({ items: await toInstalledModels(manual.list(), fileExists) });
    } catch (e) {
      log.error('설치 모델 목록 조회 실패', e);
      return fail('INTERNAL_ERROR', '설치 모델 목록을 불러오지 못했습니다');
    }
  }

  // 대화상자는 부모 창이 필요해 Electron 쪽(ipc/installed.ts)이 pick으로 넘긴다. 취소면 null.
  async function selectFile(
    pick: () => Promise<string | null>,
  ): Promise<IpcResult<{ filePath: string } | null>> {
    try {
      const filePath = await pick();
      return ok(filePath === null ? null : { filePath });
    } catch (e) {
      log.error('파일 선택 대화상자 실패', e);
      return fail('INTERNAL_ERROR', '파일 선택 창을 열지 못했습니다');
    }
  }

  async function create(
    raw: unknown,
  ): Promise<IpcResult<InstalledCreateResponse>> {
    const input = CreateInputSchema.safeParse(raw);
    if (!input.success) {
      return fail('VALIDATION_ERROR', z.prettifyError(input.error));
    }
    if (manual === null) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    try {
      const { record, created } = await manual.service.create(input.data);
      // 서비스가 방금 stat한 파일이다
      return ok({ item: toInstalledModel(record, true), created });
    } catch (e) {
      if (
        e instanceof ManualModelNotFoundError ||
        e instanceof ManualFileNotFoundError ||
        e instanceof ManualInvalidRepoError
      ) {
        return fail(e.code, e.message);
      }
      // 메시지에 파일 경로가 섞일 수 있어 오류 객체 대신 이름만 남긴다.
      log.error(
        `설치 모델 수동 등록 실패: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return fail('INTERNAL_ERROR', '설치 모델을 등록하지 못했습니다');
    }
  }

  async function unregister(raw: unknown): Promise<IpcResult<null>> {
    const input = InstalledIdInputSchema.safeParse(raw);
    if (!input.success) {
      return fail('VALIDATION_ERROR', z.prettifyError(input.error));
    }
    if (manual === null) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    try {
      manual.service.unregister(input.data.installedId);
      return ok(null);
    } catch (e) {
      if (
        e instanceof ManualInstalledNotFoundError ||
        e instanceof ManualNotHfError
      ) {
        return fail(e.code, e.message);
      }
      log.error(
        `설치 모델 등록 해제 실패: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return fail('INTERNAL_ERROR', '설치 모델을 목록에서 빼지 못했습니다');
    }
  }

  // 연결 실패·요청 한도는 그대로 알린다. 그 밖의 어댑터 오류는 저장한 값이 틀린 것이라 내부 오류다.
  async function checkUpdate(
    raw: unknown,
  ): Promise<IpcResult<UpdateCheckResponse>> {
    const input = InstalledIdInputSchema.safeParse(raw);
    if (!input.success) {
      return fail('VALIDATION_ERROR', z.prettifyError(input.error));
    }
    if (updateService === null) {
      return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    }
    try {
      return ok(await updateService.check(input.data.installedId));
    } catch (e) {
      if (
        e instanceof UpdateTargetNotFoundError ||
        e instanceof UpdateFileNotFoundError ||
        e instanceof OllamaRegistryError ||
        (e instanceof HfHubError &&
          (e.code === 'NETWORK_UNAVAILABLE' ||
            e.code === 'UPSTREAM_RATE_LIMITED'))
      ) {
        return fail(e.code, e.message);
      }
      // 메시지에 파일 경로가 섞일 수 있어 오류 객체 대신 이름만 남긴다.
      log.error(
        `업데이트 확인 실패: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return fail('INTERNAL_ERROR', '업데이트를 확인하지 못했습니다');
    }
  }

  return {
    scan,
    list,
    selectFile,
    create,
    unregister,
    checkUpdate,
    pull,
    cancel,
    remove,

    /** 앱 시작 때 부른다. 기다리지 않고 시작하며 실패는 로그만 남긴다. */
    scanInBackground(): void {
      void scan().then((result) => {
        if (!result.ok) {
          log.warn(`시작 때 설치 모델 스캔 실패: ${result.code}`);
        }
      });
    },
  };
}
