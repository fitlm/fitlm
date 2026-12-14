import { describe, expect, it, vi } from 'vitest';
import type {
  HfFileHashCache,
  InstalledModelRecord,
} from '../db/installed-repository';
import type { UpdateCheckResponse } from '../../shared/ipc';
import {
  UpdateFileNotFoundError,
  UpdateTargetNotFoundError,
  createInstalledUpdateCheck,
  type InstalledUpdateDeps,
} from './installed-update';

const FILE_PATH = '/models/sub/qwen3-0.6b-Q4_K_M.gguf';
const SHA_OLD = 'a'.repeat(64);
const SHA_NEW = 'b'.repeat(64);

const HF: InstalledModelRecord = {
  id: 7,
  modelId: 'qwen3-0-6b',
  model: 'Qwen3 0.6B',
  ollamaTag: null,
  quantization: 'Q4_K_M',
  revisionSha: null,
  digest: null,
  installedAt: '2026-12-08T00:00:00.000Z',
  source: 'hf',
  sizeBytes: 500,
  filePath: FILE_PATH,
  removedAt: null,
  addedBySessionId: null,
  hfRepoId: 'owner/repo',
};

const UP_TO_DATE: UpdateCheckResponse = {
  installedRevision: SHA_NEW.slice(0, 12),
  latestRevision: SHA_NEW.slice(0, 12),
  hasUpdate: false,
  changedFiles: [],
  downloadSizeBytes: 0,
  undeterminedReason: null,
};

const STAT = { sizeBytes: 500, mtimeMs: 1_765_000_000_123.456 };

function makeDeps(overrides: Partial<InstalledUpdateDeps> = {}) {
  const deps = {
    getActiveById: vi.fn((id: number) => (id === HF.id ? HF : null)),
    getHfFileHash: vi.fn((_id: number): HfFileHashCache | null => null),
    saveHfFileHash: vi.fn((_id: number, _cache: HfFileHashCache) => true),
    statFile: vi.fn(async (_p: string) => STAT),
    hashFile: vi.fn(async (_p: string) => SHA_NEW),
    checkHf: vi.fn(async () => UP_TO_DATE),
    checkOllama: vi.fn(async () => UP_TO_DATE),
    ...overrides,
  } satisfies InstalledUpdateDeps;
  return deps;
}

describe('installed:checkUpdate 서비스 (명세 F4-3)', () => {
  it('없는 id나 이미 뺀 행은 INSTALLED_NOT_FOUND다', async () => {
    const service = createInstalledUpdateCheck(makeDeps());

    const error = await service.check(99).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UpdateTargetNotFoundError);
    expect((error as UpdateTargetNotFoundError).code).toBe(
      'INSTALLED_NOT_FOUND',
    );
  });

  it('ollama 행은 저장한 태그와 digest로 레지스트리 판정을 부르고 파일은 보지 않는다', async () => {
    const deps = makeDeps({
      getActiveById: vi.fn(() => ({
        ...HF,
        source: 'ollama' as const,
        ollamaTag: 'Qwen3:0.6b',
        digest: 'c'.repeat(64),
        filePath: null,
        hfRepoId: null,
      })),
    });
    const service = createInstalledUpdateCheck(deps);

    expect(await service.check(HF.id)).toEqual(UP_TO_DATE);
    expect(deps.checkOllama).toHaveBeenCalledWith({
      ollamaTag: 'Qwen3:0.6b',
      digest: 'c'.repeat(64),
    });
    expect(deps.statFile).not.toHaveBeenCalled();
    expect(deps.hashFile).not.toHaveBeenCalled();
    expect(deps.checkHf).not.toHaveBeenCalled();
  });

  it('태그·digest가 빈 ollama 행도 저장 값 그대로 넘긴다(검사는 ollama 판정이 한다)', async () => {
    const deps = makeDeps({
      getActiveById: vi.fn(() => ({
        ...HF,
        source: 'ollama' as const,
        ollamaTag: null,
        digest: null,
        filePath: null,
        hfRepoId: null,
      })),
    });
    const service = createInstalledUpdateCheck(deps);

    await service.check(HF.id);

    expect(deps.checkOllama).toHaveBeenCalledWith({
      ollamaTag: null,
      digest: null,
    });
    expect(deps.checkHf).not.toHaveBeenCalled();
  });

  it('저장소를 넣지 않은 hf 행은 해시를 계산하지 않고 no_source로 판정을 보류한다', async () => {
    const deps = makeDeps({
      getActiveById: vi.fn(() => ({ ...HF, hfRepoId: null })),
    });
    const service = createInstalledUpdateCheck(deps);

    expect(await service.check(HF.id)).toEqual({
      installedRevision: null,
      latestRevision: null,
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: 'no_source',
    });
    expect(deps.checkOllama).not.toHaveBeenCalled();
    expect(deps.statFile).not.toHaveBeenCalled();
    expect(deps.hashFile).not.toHaveBeenCalled();
    expect(deps.checkHf).not.toHaveBeenCalled();
  });

  it('파일이 없으면 FILE_NOT_FOUND이고 메시지에 경로를 넣지 않는다', async () => {
    const deps = makeDeps({ statFile: vi.fn(async () => null) });
    const service = createInstalledUpdateCheck(deps);

    const error = await service.check(HF.id).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UpdateFileNotFoundError);
    expect((error as UpdateFileNotFoundError).code).toBe('FILE_NOT_FOUND');
    expect((error as Error).message).not.toContain('/models');
    expect(deps.hashFile).not.toHaveBeenCalled();
    expect(deps.checkHf).not.toHaveBeenCalled();
  });

  it('해시를 읽다가 실패하면(지워짐·권한) FILE_NOT_FOUND다', async () => {
    const deps = makeDeps({
      hashFile: vi.fn(async () => {
        throw new Error(`EACCES: ${FILE_PATH}`);
      }),
    });
    const service = createInstalledUpdateCheck(deps);

    const error = await service.check(HF.id).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UpdateFileNotFoundError);
    expect((error as Error).message).not.toContain('/models');
    expect(deps.saveHfFileHash).not.toHaveBeenCalled();
  });

  it('캐시가 없으면 해시를 계산해 저장하고, 파일 이름·양자화와 함께 저장소와 비교한다', async () => {
    const deps = makeDeps();
    const service = createInstalledUpdateCheck(deps);

    expect(await service.check(HF.id)).toEqual(UP_TO_DATE);

    expect(deps.hashFile).toHaveBeenCalledWith(FILE_PATH);
    expect(deps.saveHfFileHash).toHaveBeenCalledWith(HF.id, {
      sha256: SHA_NEW,
      sizeBytes: STAT.sizeBytes,
      mtimeMs: STAT.mtimeMs,
    });
    expect(deps.checkHf).toHaveBeenCalledWith({
      repoId: 'owner/repo',
      sha256: SHA_NEW,
      sizeBytes: STAT.sizeBytes,
      fileName: 'qwen3-0.6b-Q4_K_M.gguf',
      quantization: 'Q4_K_M',
    });
  });

  it('크기와 수정 시각이 캐시와 같으면 해시를 다시 계산하지 않는다', async () => {
    const deps = makeDeps({
      getHfFileHash: vi.fn(() => ({ sha256: SHA_OLD, ...STAT })),
    });
    const service = createInstalledUpdateCheck(deps);

    await service.check(HF.id);

    expect(deps.hashFile).not.toHaveBeenCalled();
    expect(deps.saveHfFileHash).not.toHaveBeenCalled();
    expect(deps.checkHf).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: SHA_OLD }),
    );
  });

  it.each([
    ['수정 시각', { sizeBytes: STAT.sizeBytes, mtimeMs: STAT.mtimeMs + 1 }],
    ['크기', { sizeBytes: STAT.sizeBytes + 1, mtimeMs: STAT.mtimeMs }],
  ])('%s가 캐시와 다르면 다시 계산한다', async (_label, cached) => {
    const deps = makeDeps({
      getHfFileHash: vi.fn(() => ({ sha256: SHA_OLD, ...cached })),
    });
    const service = createInstalledUpdateCheck(deps);

    await service.check(HF.id);

    expect(deps.hashFile).toHaveBeenCalledOnce();
    expect(deps.checkHf).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: SHA_NEW }),
    );
  });

  it('계산하는 동안 파일이 바뀌면 해시를 저장하지 않지만 이번 비교에는 쓴다', async () => {
    const statFile = vi
      .fn<InstalledUpdateDeps['statFile']>()
      .mockResolvedValueOnce(STAT)
      .mockResolvedValueOnce({ ...STAT, mtimeMs: STAT.mtimeMs + 5 });
    const deps = makeDeps({ statFile });
    const service = createInstalledUpdateCheck(deps);

    await service.check(HF.id);

    expect(deps.saveHfFileHash).not.toHaveBeenCalled();
    expect(deps.checkHf).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: SHA_NEW }),
    );
  });

  it('같은 파일을 확인하는 중에 다시 부르면 해시는 한 번만 계산하고, 저장소 비교는 부를 때마다 한다', async () => {
    let finishHash: (sha: string) => void = () => {};
    const hashFile = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishHash = resolve;
        }),
    );
    const deps = makeDeps({ hashFile });
    const service = createInstalledUpdateCheck(deps);

    const first = service.check(HF.id);
    const second = service.check(HF.id);
    await vi.waitFor(() => expect(deps.getHfFileHash).toHaveBeenCalledTimes(2));
    finishHash(SHA_NEW);

    expect(await first).toEqual(UP_TO_DATE);
    expect(await second).toEqual(UP_TO_DATE);
    expect(hashFile).toHaveBeenCalledOnce();
    expect(deps.checkHf).toHaveBeenCalledTimes(2);

    // 끝난 뒤에 부르면 새로 계산한다(캐시는 makeDeps에서 늘 비어 있다)
    hashFile.mockResolvedValueOnce(SHA_NEW);
    await service.check(HF.id);
    expect(hashFile).toHaveBeenCalledTimes(2);
  });

  it('확인 도중 다시 등록해 저장소를 바꾸면, 그 뒤의 확인은 해시를 같이 쓰되 새 저장소와 비교한다', async () => {
    let finishHash: (sha: string) => void = () => {};
    const hashFile = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishHash = resolve;
        }),
    );
    const getActiveById = vi
      .fn<InstalledUpdateDeps['getActiveById']>()
      .mockReturnValueOnce(HF)
      .mockReturnValueOnce({
        ...HF,
        hfRepoId: 'other/repo',
        quantization: 'Q8_0',
      });
    const deps = makeDeps({ hashFile, getActiveById });
    const service = createInstalledUpdateCheck(deps);

    const first = service.check(HF.id);
    const second = service.check(HF.id);
    await vi.waitFor(() => expect(deps.getHfFileHash).toHaveBeenCalledTimes(2));
    finishHash(SHA_NEW);
    await Promise.all([first, second]);

    expect(hashFile).toHaveBeenCalledOnce();
    expect(deps.checkHf).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ repoId: 'owner/repo', quantization: 'Q4_K_M' }),
    );
    expect(deps.checkHf).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ repoId: 'other/repo', quantization: 'Q8_0' }),
    );
  });

  it('계산하는 동안 파일이 바뀌어 크기나 수정 시각이 다르면 해시를 따로 계산한다', async () => {
    const pending: Array<(sha: string) => void> = [];
    const hashFile = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          pending.push(resolve);
        }),
    );
    const statFile = vi
      .fn<InstalledUpdateDeps['statFile']>()
      .mockResolvedValueOnce(STAT)
      .mockResolvedValue({ ...STAT, mtimeMs: STAT.mtimeMs + 5 });
    const deps = makeDeps({ hashFile, statFile });
    const service = createInstalledUpdateCheck(deps);

    const first = service.check(HF.id);
    const second = service.check(HF.id);
    await vi.waitFor(() => expect(hashFile).toHaveBeenCalledTimes(2));
    for (const resolve of pending) resolve(SHA_NEW);
    await Promise.all([first, second]);

    expect(deps.checkHf).toHaveBeenCalledTimes(2);
  });

  it('같이 쓰던 해시 계산이 실패하면(읽기 멈춤 등) 기다리던 확인도 모두 FILE_NOT_FOUND이고, 다음 확인은 새로 계산한다', async () => {
    let failHash: (error: Error) => void = () => {};
    const hashFile = vi.fn(
      () =>
        new Promise<string>((_resolve, reject) => {
          failHash = reject;
        }),
    );
    const deps = makeDeps({ hashFile });
    const service = createInstalledUpdateCheck(deps);

    const first = service.check(HF.id).catch((e: unknown) => e);
    const second = service.check(HF.id).catch((e: unknown) => e);
    await vi.waitFor(() => expect(deps.getHfFileHash).toHaveBeenCalledTimes(2));
    failHash(new Error('파일 읽기가 멈췄습니다'));

    expect(await first).toBeInstanceOf(UpdateFileNotFoundError);
    expect(await second).toBeInstanceOf(UpdateFileNotFoundError);
    expect(hashFile).toHaveBeenCalledOnce();
    expect(deps.checkHf).not.toHaveBeenCalled();

    hashFile.mockResolvedValueOnce(SHA_NEW);
    expect(await service.check(HF.id)).toEqual(UP_TO_DATE);
    expect(hashFile).toHaveBeenCalledTimes(2);
  });

  it('저장소 확인이 실패하면 오류를 그대로 던지고, 다음 요청은 다시 확인한다', async () => {
    const checkHf = vi
      .fn<InstalledUpdateDeps['checkHf']>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(UP_TO_DATE);
    const service = createInstalledUpdateCheck(makeDeps({ checkHf }));

    await expect(service.check(HF.id)).rejects.toThrow('network');
    expect(await service.check(HF.id)).toEqual(UP_TO_DATE);
  });
});
