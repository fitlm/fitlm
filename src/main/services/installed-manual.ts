// F4-2 수동 등록. Ollama 밖에서 받은 GGUF 파일을 source 'hf'로 저장한다.
import type {
  CreateManualInstalledInput,
  InstalledModelRecord,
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

export type ManualInstalledDeps = {
  findModelName: (modelId: string) => string | null;
  statFile: (filePath: string) => Promise<{ sizeBytes: number } | null>;
  createManualHf: (input: CreateManualInstalledInput) => InstalledModelRecord;
};

export type ManualInstalledInput = {
  modelId: string;
  quantization: string;
  revisionSha?: string;
  filePath: string;
};

export function createManualInstalled(deps: ManualInstalledDeps) {
  return {
    async create(input: ManualInstalledInput): Promise<InstalledModelRecord> {
      const model = deps.findModelName(input.modelId);
      if (model === null) throw new ManualModelNotFoundError(input.modelId);
      const file = await deps.statFile(input.filePath);
      if (file === null) throw new ManualFileNotFoundError();
      return deps.createManualHf({
        modelId: input.modelId,
        model,
        filePath: input.filePath,
        quantization: input.quantization,
        revisionSha: input.revisionSha ?? null,
        sizeBytes: file.sizeBytes,
      });
    },
  };
}

export type ManualInstalledService = ReturnType<typeof createManualInstalled>;
