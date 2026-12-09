import { describe, expect, it, vi } from 'vitest';
import type { InstalledModelRecord } from '../db/installed-repository';
import {
  createManualInstalled,
  ManualFileNotFoundError,
  ManualInstalledNotFoundError,
  ManualInvalidRepoError,
  ManualModelNotFoundError,
  ManualNotHfError,
  type ManualInstalledDeps,
} from './installed-manual';

const INPUT = {
  modelId: 'qwen3-0-6b',
  quantization: 'Q4_K_M',
  filePath: '/models/a.gguf',
};

const HF_RECORD: InstalledModelRecord = {
  id: 7,
  modelId: 'qwen3-0-6b',
  model: 'Qwen3 0.6B',
  ollamaTag: null,
  quantization: 'Q4_K_M',
  revisionSha: null,
  digest: null,
  installedAt: '2026-12-06T00:00:00.000Z',
  source: 'hf',
  sizeBytes: 123,
  filePath: '/models/a.gguf',
  removedAt: null,
  addedBySessionId: null,
  hfRepoId: null,
};

function deps(overrides: Partial<ManualInstalledDeps> = {}) {
  const result: ManualInstalledDeps = {
    findModelName: vi.fn(() => 'Qwen3 0.6B'),
    statFile: vi.fn(async () => ({ sizeBytes: 123 })),
    resolveRealPath: vi.fn(async (p: string) => p),
    upsertManualHf: vi.fn(() => ({ record: HF_RECORD, created: true })),
    getActiveById: vi.fn(() => HF_RECORD),
    unregisterHf: vi.fn(() => true),
    parseRepo: vi.fn((raw: string) =>
      raw.includes('/') ? raw.replace('https://huggingface.co/', '') : null,
    ),
    ...overrides,
  };
  return result;
}

describe('수동 등록 서비스(명세 F4-2)', () => {
  it('카탈로그 이름과 파일 크기를 채우고 revisionSha 생략 시 null로 저장한다', async () => {
    const d = deps();

    const result = await createManualInstalled(d).create(INPUT);

    expect(result).toEqual({ record: HF_RECORD, created: true });
    expect(d.upsertManualHf).toHaveBeenCalledWith({
      modelId: 'qwen3-0-6b',
      model: 'Qwen3 0.6B',
      filePath: '/models/a.gguf',
      quantization: 'Q4_K_M',
      revisionSha: null,
      sizeBytes: 123,
      hfRepoId: null,
    });
  });

  it('저장소 입력은 owner/repo로 바꿔 저장한다', async () => {
    const d = deps();

    await createManualInstalled(d).create({
      ...INPUT,
      hfRepoId: 'https://huggingface.co/owner/model-GGUF',
    });

    expect(d.upsertManualHf).toHaveBeenCalledWith(
      expect.objectContaining({ hfRepoId: 'owner/model-GGUF' }),
    );
  });

  it.each([
    ['생략', undefined],
    ['빈 문자열', ''],
    ['공백', '   '],
  ])(
    '저장소가 %s이면 저장소 없음(null)으로 저장한다',
    async (_label, hfRepoId) => {
      const d = deps();

      await createManualInstalled(d).create({ ...INPUT, hfRepoId });

      expect(d.parseRepo).not.toHaveBeenCalled();
      expect(d.upsertManualHf).toHaveBeenCalledWith(
        expect.objectContaining({ hfRepoId: null }),
      );
    },
  );

  it('알아볼 수 없는 저장소는 파일을 보기 전에 VALIDATION_ERROR다', async () => {
    const d = deps();

    await expect(
      createManualInstalled(d).create({ ...INPUT, hfRepoId: 'not a repo' }),
    ).rejects.toBeInstanceOf(ManualInvalidRepoError);
    expect(d.statFile).not.toHaveBeenCalled();
    expect(d.upsertManualHf).not.toHaveBeenCalled();
  });

  it('revisionSha를 주면 그대로 저장한다', async () => {
    const d = deps();

    await createManualInstalled(d).create({ ...INPUT, revisionSha: 'abc' });

    expect(d.upsertManualHf).toHaveBeenCalledWith(
      expect.objectContaining({ revisionSha: 'abc' }),
    );
  });

  it('입력 경로의 실제 경로를 키로 저장해, 같은 파일을 가리키는 두 경로가 한 키가 된다', async () => {
    const d = deps({
      resolveRealPath: vi.fn(async () => '/models/real.gguf'),
    });
    const service = createManualInstalled(d);

    await service.create({ ...INPUT, filePath: '/models/link.gguf' });
    await service.create({ ...INPUT, filePath: '/models/sub/../real.gguf' });

    expect(d.statFile).toHaveBeenCalledWith('/models/link.gguf');
    expect(
      vi.mocked(d.upsertManualHf).mock.calls.map(([input]) => input.filePath),
    ).toEqual(['/models/real.gguf', '/models/real.gguf']);
  });

  it('카탈로그에 없는 modelId는 파일을 보기 전에 MODEL_NOT_FOUND다', async () => {
    const d = deps({ findModelName: vi.fn(() => null) });

    await expect(createManualInstalled(d).create(INPUT)).rejects.toBeInstanceOf(
      ManualModelNotFoundError,
    );
    expect(d.statFile).not.toHaveBeenCalled();
    expect(d.upsertManualHf).not.toHaveBeenCalled();
  });

  it('파일이 없거나 일반 파일이 아니면 FILE_NOT_FOUND이고 저장하지 않는다', async () => {
    const d = deps({ statFile: vi.fn(async () => null) });

    const error = await createManualInstalled(d)
      .create(INPUT)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ManualFileNotFoundError);
    expect(String(error)).not.toContain(INPUT.filePath);
    expect(d.resolveRealPath).not.toHaveBeenCalled();
    expect(d.upsertManualHf).not.toHaveBeenCalled();
  });
});

describe('등록 해제 서비스(명세 F4-2)', () => {
  it('활성 hf 행을 등록 해제한다', () => {
    const d = deps();

    createManualInstalled(d).unregister(7);

    expect(d.unregisterHf).toHaveBeenCalledWith(7);
  });

  it('없거나 이미 뺀 id는 INSTALLED_NOT_FOUND다', () => {
    const d = deps({ getActiveById: vi.fn(() => null) });

    expect(() => createManualInstalled(d).unregister(7)).toThrow(
      ManualInstalledNotFoundError,
    );
    expect(d.unregisterHf).not.toHaveBeenCalled();
  });

  it('ollama 행은 VALIDATION_ERROR이고 건드리지 않는다', () => {
    const d = deps({
      getActiveById: vi.fn(() => ({
        ...HF_RECORD,
        source: 'ollama' as const,
        ollamaTag: 'qwen3:0.6b',
        filePath: null,
      })),
    });

    expect(() => createManualInstalled(d).unregister(7)).toThrow(
      ManualNotHfError,
    );
    expect(d.unregisterHf).not.toHaveBeenCalled();
  });

  it('읽은 뒤 그 사이 빠져 갱신된 행이 없으면 INSTALLED_NOT_FOUND다', () => {
    const d = deps({ unregisterHf: vi.fn(() => false) });

    expect(() => createManualInstalled(d).unregister(7)).toThrow(
      ManualInstalledNotFoundError,
    );
  });
});
