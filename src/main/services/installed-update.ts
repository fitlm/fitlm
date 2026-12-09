// F4-3 새 버전 확인. hf 행은 로컬 파일의 sha256을 등록 때 넣은 Hugging Face 저장소와 비교한다(명세 F4-3).
// 저장소 쪽 판정(내용 일치, 후속 파일, 계보 확인)은 adapters/hf-hub.ts checkHfFileUpdate가 한다.
// Ollama 행 판정은 아직 없다.
import path from 'node:path';
import type {
  HfFileHashCache,
  InstalledModelRecord,
} from '../db/installed-repository';
import type { UpdateCheckResponse } from '../../shared/ipc';

export class UpdateTargetNotFoundError extends Error {
  readonly code = 'INSTALLED_NOT_FOUND';
  constructor(installedId: number) {
    super(`설치 기록이 없거나 이미 뺀 항목입니다: installedId=${installedId}`);
    this.name = 'UpdateTargetNotFoundError';
  }
}

export class UpdateFileNotFoundError extends Error {
  readonly code = 'FILE_NOT_FOUND';
  constructor() {
    // 사용자 파일 경로는 메시지에 넣지 않는다(로그·응답 모두)
    super('등록한 파일을 찾을 수 없거나 읽을 수 없습니다');
    this.name = 'UpdateFileNotFoundError';
  }
}

export class UpdateNotSupportedError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor() {
    super('Ollama 모델의 업데이트 확인은 아직 지원하지 않습니다');
    this.name = 'UpdateNotSupportedError';
  }
}

export type HfFileCheckInput = {
  repoId: string;
  sha256: string;
  sizeBytes: number;
  fileName: string;
  quantization: string | null;
};

export type InstalledUpdateDeps = {
  getActiveById: (id: number) => InstalledModelRecord | null;
  getHfFileHash: (id: number) => HfFileHashCache | null;
  saveHfFileHash: (id: number, cache: HfFileHashCache) => boolean;
  // 일반 파일이 아니거나 없으면 null. 던지지 않는다(adapters/local-file.ts statFileForHash)
  statFile: (
    filePath: string,
  ) => Promise<{ sizeBytes: number; mtimeMs: number } | null>;
  // 스트리밍 sha256(소문자 hex). 읽기 실패면 던진다(adapters/local-file.ts sha256File)
  hashFile: (filePath: string) => Promise<string>;
  // 저장소와 비교한다. 401·403·404는 판정 보류로 돌려주고, 연결 실패·한도는 HfHubError로 던진다
  checkHf: (input: HfFileCheckInput) => Promise<UpdateCheckResponse>;
};

// 저장소를 넣지 않은 행은 비교할 곳이 없다. 해시도 계산하지 않는다(큰 파일이면 수십 초가 걸린다).
const NO_SOURCE: UpdateCheckResponse = {
  installedRevision: null,
  latestRevision: null,
  hasUpdate: false,
  changedFiles: [],
  downloadSizeBytes: 0,
  undeterminedReason: 'no_source',
};

export type InstalledUpdateService = ReturnType<
  typeof createInstalledUpdateCheck
>;

export function createInstalledUpdateCheck(deps: InstalledUpdateDeps) {
  // 버튼을 연달아 눌러도 큰 파일의 해시는 한 번만 계산한다.
  const inFlight = new Map<number, Promise<UpdateCheckResponse>>();

  // 크기와 수정 시각이 저장한 값과 같으면 해시를 다시 계산하지 않는다.
  // 같은 경로에 새 파일을 받아 덮어쓰면 둘 중 하나는 바뀌므로 낡은 해시가 남지 않는다.
  async function localSha256(
    id: number,
    filePath: string,
  ): Promise<{ sha256: string; sizeBytes: number }> {
    const before = await deps.statFile(filePath);
    if (before === null) throw new UpdateFileNotFoundError();
    const cached = deps.getHfFileHash(id);
    if (
      cached !== null &&
      cached.sizeBytes === before.sizeBytes &&
      cached.mtimeMs === before.mtimeMs
    ) {
      return { sha256: cached.sha256, sizeBytes: before.sizeBytes };
    }

    let sha256: string;
    try {
      sha256 = await deps.hashFile(filePath);
    } catch {
      // stat 뒤에 지워졌거나 읽을 권한이 없다
      throw new UpdateFileNotFoundError();
    }
    // 계산하는 동안 파일이 바뀌었으면(받는 중이거나 덮어씀) 어느 내용의 해시인지 알 수 없어 저장하지 않는다.
    // 이번 비교에는 쓴다. 섞인 내용의 해시는 저장소 어느 파일과도 맞지 않아 판정 보류로만 끝난다.
    const after = await deps.statFile(filePath);
    if (
      after !== null &&
      after.sizeBytes === before.sizeBytes &&
      after.mtimeMs === before.mtimeMs
    ) {
      deps.saveHfFileHash(id, {
        sha256,
        sizeBytes: before.sizeBytes,
        mtimeMs: before.mtimeMs,
      });
    }
    return { sha256, sizeBytes: before.sizeBytes };
  }

  async function run(installedId: number): Promise<UpdateCheckResponse> {
    const record = deps.getActiveById(installedId);
    if (record === null) throw new UpdateTargetNotFoundError(installedId);
    if (record.source !== 'hf') throw new UpdateNotSupportedError();
    if (record.hfRepoId === null) return NO_SOURCE;
    if (record.filePath === null) throw new UpdateFileNotFoundError();

    const local = await localSha256(record.id, record.filePath);
    return deps.checkHf({
      repoId: record.hfRepoId,
      sha256: local.sha256,
      sizeBytes: local.sizeBytes,
      fileName: path.basename(record.filePath),
      quantization: record.quantization,
    });
  }

  return {
    check(installedId: number): Promise<UpdateCheckResponse> {
      const running = inFlight.get(installedId);
      if (running !== undefined) return running;
      const current = run(installedId).finally(() => {
        inFlight.delete(installedId);
      });
      inFlight.set(installedId, current);
      return current;
    },
  };
}
