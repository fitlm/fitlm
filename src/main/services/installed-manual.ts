// F4-2 수동 등록과 등록 해제. Ollama 밖에서 받은 GGUF 파일을 source 'hf'로 저장한다.
import type {
  CreateManualInstalledInput,
  InstalledModelRecord,
  ManualHfUpsertResult,
} from '../db/installed-repository';

export class ManualModelNotFoundError extends Error {
  readonly code = 'MODEL_NOT_FOUND';
  constructor(modelId: string) {
    super(`modelId=${modelId}`);
  }
}

export class ManualFileNotFoundError extends Error {
  readonly code = 'FILE_NOT_FOUND';
  constructor() {
    // 사용자 파일 경로는 메시지에 넣지 않는다(로그·응답 모두)
    super('파일을 찾을 수 없거나 읽을 수 없습니다');
  }
}

export class ManualInstalledNotFoundError extends Error {
  readonly code = 'INSTALLED_NOT_FOUND';
  constructor(installedId: number) {
    super(`설치 기록이 없거나 이미 뺀 항목입니다: installedId=${installedId}`);
  }
}

// Ollama 모델은 Ollama에서 지워야 기록과 맞으므로 installed:remove(F4-5)로 보낸다.
export class ManualNotHfError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor() {
    super('Ollama 모델은 등록 해제하지 않고 installed:remove로 지웁니다');
  }
}

export type ManualInstalledDeps = {
  findModelName: (modelId: string) => string | null;
  statFile: (filePath: string) => Promise<{ sizeBytes: number } | null>;
  // 던지지 않는다(adapters/local-file.ts resolveRealFilePath)
  resolveRealPath: (filePath: string) => Promise<string>;
  upsertManualHf: (input: CreateManualInstalledInput) => ManualHfUpsertResult;
  getActiveById: (id: number) => InstalledModelRecord | null;
  unregisterHf: (id: number) => boolean;
};

export type ManualInstalledInput = {
  modelId: string;
  quantization: string;
  revisionSha?: string;
  filePath: string;
};

export function createManualInstalled(deps: ManualInstalledDeps) {
  return {
    // 같은 파일(실제 경로가 같음)을 다시 등록하면 새 행을 만들지 않고 기존 행을 입력으로 고친다.
    // 저장하는 filePath는 실제 경로다. 링크나 ..이 다른 경로로 골라도 같은 행이 된다.
    async create(input: ManualInstalledInput): Promise<ManualHfUpsertResult> {
      const model = deps.findModelName(input.modelId);
      if (model === null) throw new ManualModelNotFoundError(input.modelId);
      const file = await deps.statFile(input.filePath);
      if (file === null) throw new ManualFileNotFoundError();
      return deps.upsertManualHf({
        modelId: input.modelId,
        model,
        filePath: await deps.resolveRealPath(input.filePath),
        quantization: input.quantization,
        revisionSha: input.revisionSha ?? null,
        sizeBytes: file.sizeBytes,
      });
    },

    // 목록에서만 뺀다. 파일은 앱이 받은 것이 아니고 다른 도구가 같이 쓸 수 있어 지우지 않는다.
    // 파일이 없어도 뺄 수 있다.
    unregister(installedId: number): void {
      const record = deps.getActiveById(installedId);
      if (record === null) throw new ManualInstalledNotFoundError(installedId);
      if (record.source !== 'hf') throw new ManualNotHfError();
      if (!deps.unregisterHf(installedId)) {
        throw new ManualInstalledNotFoundError(installedId);
      }
    },
  };
}

export type ManualInstalledService = ReturnType<typeof createManualInstalled>;
