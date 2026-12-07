import { describe, expect, it, vi } from 'vitest';
import type { InstalledModelRecord } from '../db/installed-repository';
import {
  createManualInstalled,
  ManualFileNotFoundError,
  ManualModelNotFoundError,
  type ManualInstalledDeps,
} from './installed-manual';

const INPUT = {
  modelId: 'qwen3-0-6b',
  quantization: 'Q4_K_M',
  filePath: '/models/a.gguf',
};

function deps(overrides: Partial<ManualInstalledDeps> = {}) {
  const created = {} as InstalledModelRecord;
  const result: ManualInstalledDeps = {
    findModelName: vi.fn(() => 'Qwen3 0.6B'),
    statFile: vi.fn(async () => ({ sizeBytes: 123 })),
    createManualHf: vi.fn(() => created),
    ...overrides,
  };
  return result;
}

describe('수동 등록 서비스(명세 F4-2)', () => {
  it('카탈로그 이름과 파일 크기를 채우고 revisionSha 생략 시 null로 저장한다', async () => {
    const d = deps();

    await createManualInstalled(d).create(INPUT);

    expect(d.createManualHf).toHaveBeenCalledWith({
      modelId: 'qwen3-0-6b',
      model: 'Qwen3 0.6B',
      filePath: '/models/a.gguf',
      quantization: 'Q4_K_M',
      revisionSha: null,
      sizeBytes: 123,
    });
  });

  it('revisionSha를 주면 그대로 저장한다', async () => {
    const d = deps();

    await createManualInstalled(d).create({ ...INPUT, revisionSha: 'abc' });

    expect(d.createManualHf).toHaveBeenCalledWith(
      expect.objectContaining({ revisionSha: 'abc' }),
    );
  });

  it('카탈로그에 없는 modelId는 파일을 보기 전에 MODEL_NOT_FOUND다', async () => {
    const d = deps({ findModelName: vi.fn(() => null) });

    await expect(createManualInstalled(d).create(INPUT)).rejects.toBeInstanceOf(
      ManualModelNotFoundError,
    );
    expect(d.statFile).not.toHaveBeenCalled();
    expect(d.createManualHf).not.toHaveBeenCalled();
  });

  it('파일이 없거나 일반 파일이 아니면 FILE_NOT_FOUND이고 저장하지 않는다', async () => {
    const d = deps({ statFile: vi.fn(async () => null) });

    const error = await createManualInstalled(d)
      .create(INPUT)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ManualFileNotFoundError);
    expect(String(error)).not.toContain(INPUT.filePath);
    expect(d.createManualHf).not.toHaveBeenCalled();
  });
});
