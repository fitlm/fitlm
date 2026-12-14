// F4-3 새 버전 확인. hf 행은 로컬 파일의 sha256을 등록 때 넣은 Hugging Face 저장소와 비교한다(명세 F4-3).
// 저장소 쪽 판정(내용 일치, 후속 파일, 계보 확인)은 adapters/hf-hub.ts checkHfFileUpdate가 한다.
// ollama 행 판정은 services/installed-update-ollama.ts가 한다.
import path from 'node:path';
import type {
  HfFileHashCache,
  InstalledModelRecord,
} from '../db/installed-repository';
import type { UpdateCheckResponse } from '../../shared/ipc';
import type { OllamaUpdateInput } from './installed-update-ollama';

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
  // 스트리밍 sha256(소문자 hex). 읽기가 실패하거나 멈추면 던진다(adapters/local-file.ts sha256File)
  hashFile: (filePath: string) => Promise<string>;
  // 저장소와 비교한다. 401·403·404는 판정 보류로 돌려주고, 연결 실패·한도는 HfHubError로 던진다
  checkHf: (input: HfFileCheckInput) => Promise<UpdateCheckResponse>;
  // 레지스트리와 비교한다. 없는 태그는 판정 보류로 돌려주고, 연결 실패·한도는 OllamaRegistryError로,
  // 태그·digest가 비었으면 OllamaRecordInvalidError로 던진다
  checkOllama: (input: OllamaUpdateInput) => Promise<UpdateCheckResponse>;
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
  // 버튼을 연달아 눌러도 큰 파일의 해시는 한 번만 계산한다. 같이 쓰는 것은 해시뿐이고,
  // 저장소 비교는 부를 때마다 그때의 설치 기록으로 한다. 확인 도중 다시 등록해 저장소를
  // 바꾸면 그 뒤의 확인은 새 저장소와 비교해야 하기 때문이다.
  // 멈춰서 먼저 끝낸 stat·해시는 여기서 지워도 된다. 운영체제 호출이 돌아올 때까지 같은 경로를
  // 다시 열지 않는 것은 statFile·hashFile(adapters/local-file.ts createFileAccessGuard)이 맡는다.
  const hashing = new Map<string, Promise<string>>();

  // 경로와 크기·수정 시각이 모두 같을 때만 같은 내용으로 본다(해시 캐시와 같은 기준).
  function hashOnce(
    filePath: string,
    stat: { sizeBytes: number; mtimeMs: number },
  ): Promise<string> {
    const key = JSON.stringify([filePath, stat.sizeBytes, stat.mtimeMs]);
    const running = hashing.get(key);
    if (running !== undefined) return running;
    const current = deps.hashFile(filePath).finally(() => {
      hashing.delete(key);
    });
    hashing.set(key, current);
    return current;
  }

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
      sha256 = await hashOnce(filePath, before);
    } catch {
      // stat 뒤에 지워졌거나, 읽을 권한이 없거나, 읽기가 멈췄다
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

  async function checkHfRow(
    record: InstalledModelRecord,
  ): Promise<UpdateCheckResponse> {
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

  async function run(installedId: number): Promise<UpdateCheckResponse> {
    const record = deps.getActiveById(installedId);
    if (record === null) throw new UpdateTargetNotFoundError(installedId);
    // 출처를 모두 적는다. 출처가 늘면 여기서 타입 오류가 나서 다른 출처를 hf로 보내지 않는다.
    switch (record.source) {
      case 'ollama':
        return deps.checkOllama({
          ollamaTag: record.ollamaTag,
          digest: record.digest,
        });
      case 'hf':
        return checkHfRow(record);
    }
  }

  return {
    check(installedId: number): Promise<UpdateCheckResponse> {
      return run(installedId);
    },
  };
}
