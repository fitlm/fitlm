import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import {
  OllamaRegistryError,
  type OllamaRegistryClient,
  type OllamaRegistryLayer,
  type OllamaRegistryManifest,
  type OllamaRegistryManifestList,
} from '../adapters/ollama-registry';
import { log } from '../logger';
import {
  createOllamaUpdateCheck,
  OllamaRecordInvalidError,
  type OllamaUpdateDeps,
} from './installed-update-ollama';

const INSTALLED = '1'.repeat(64);
const LATEST = '2'.repeat(64);
const MLX_CHILD = '3'.repeat(64);
const MODEL_BLOB = '4'.repeat(64);
const TEMPLATE_BLOB = '5'.repeat(64);
const LICENSE_BLOB = '6'.repeat(64);

const IMAGE = 'application/vnd.ollama.image.';
const LAYERS: OllamaRegistryLayer[] = [
  { mediaType: `${IMAGE}model`, digest: MODEL_BLOB, sizeBytes: 5_000_000_000 },
  { mediaType: `${IMAGE}template`, digest: TEMPLATE_BLOB, sizeBytes: 1_500 },
  { mediaType: `${IMAGE}license`, digest: LICENSE_BLOB, sizeBytes: 11_000 },
];
const MANIFEST: OllamaRegistryManifest = { kind: 'manifest', layers: LAYERS };
// list 태그: 기본 HEAD는 llamacpp 자식(LATEST) digest를 준다
const LIST: OllamaRegistryManifestList = {
  kind: 'list',
  childDigests: [LATEST, MLX_CHILD],
};

function makeDeps(
  overrides: {
    head?: string | null;
    listed?: OllamaRegistryManifest | OllamaRegistryManifestList | null;
    plain?: OllamaRegistryManifest | null;
    localBlobs?: readonly string[];
    listChildUnknown?: boolean;
  } = {},
) {
  const localBlobs = new Set(overrides.localBlobs ?? []);
  const registry = {
    headDigest: vi.fn(async () =>
      overrides.head === undefined ? LATEST : overrides.head,
    ),
    getManifestOrList: vi.fn(async () =>
      overrides.listed === undefined ? MANIFEST : overrides.listed,
    ),
    getManifest: vi.fn(async () =>
      overrides.plain === undefined ? MANIFEST : overrides.plain,
    ),
  } satisfies OllamaRegistryClient;
  const deps = {
    registry,
    hasBlob: vi.fn(async (digest: string) => localBlobs.has(digest)),
    listChildUnknown: overrides.listChildUnknown ?? false,
  } satisfies OllamaUpdateDeps;
  return deps;
}

const INPUT = { ollamaTag: 'qwen3:8b', digest: INSTALLED };

describe('ollama 행 새 버전 확인 (명세 F4-3 ollama)', () => {
  beforeEach(() => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('레지스트리 HEAD digest가 설치 digest와 같으면 HEAD 하나로 최신이라고 판정한다', async () => {
    const deps = makeDeps({ head: INSTALLED });

    expect(await createOllamaUpdateCheck(deps)(INPUT)).toEqual({
      installedRevision: INSTALLED.slice(0, 12),
      latestRevision: INSTALLED.slice(0, 12),
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: null,
    });
    expect(deps.registry.headDigest).toHaveBeenCalledWith({
      namespace: 'library',
      model: 'qwen3',
      tag: '8b',
    });
    expect(deps.registry.getManifestOrList).not.toHaveBeenCalled();
    expect(deps.hasBlob).not.toHaveBeenCalled();
  });

  it('저장된 digest의 sha256 접두어와 대문자는 비교 전에 정리한다', async () => {
    const deps = makeDeps({ head: INSTALLED });

    const result = await createOllamaUpdateCheck(deps)({
      ollamaTag: 'qwen3:8b',
      digest: `sha256:${INSTALLED.toUpperCase()}`,
    });

    expect(result.hasUpdate).toBe(false);
    expect(result.undeterminedReason).toBeNull();
  });

  it('digest가 다르면 업데이트이고, 로컬에 없는 레이어만 종류 이름으로 적고 크기를 더한다', async () => {
    const deps = makeDeps({ localBlobs: [LICENSE_BLOB] });

    expect(await createOllamaUpdateCheck(deps)(INPUT)).toEqual({
      installedRevision: INSTALLED.slice(0, 12),
      latestRevision: LATEST.slice(0, 12),
      hasUpdate: true,
      changedFiles: [
        { fileName: 'model', sizeBytes: 5_000_000_000 },
        { fileName: 'template', sizeBytes: 1_500 },
      ],
      downloadSizeBytes: 5_000_001_500,
      undeterminedReason: null,
    });
    // list Accept로 받은 본문이 일반 manifest면 다시 받지 않는다
    expect(deps.registry.getManifest).not.toHaveBeenCalled();
    expect(deps.hasBlob).toHaveBeenCalledTimes(3);
  });

  it('레이어가 모두 로컬에 있으면 업데이트지만 받을 것은 0이다', async () => {
    const deps = makeDeps({
      localBlobs: [MODEL_BLOB, TEMPLATE_BLOB, LICENSE_BLOB],
    });

    expect(await createOllamaUpdateCheck(deps)(INPUT)).toMatchObject({
      hasUpdate: true,
      changedFiles: [],
      downloadSizeBytes: 0,
    });
  });

  it('같은 digest의 레이어는 한 번만 묻고 한 번만 센다', async () => {
    const deps = makeDeps({
      listed: {
        kind: 'manifest',
        layers: [
          LAYERS[0],
          {
            mediaType: `${IMAGE}model`,
            digest: MODEL_BLOB,
            sizeBytes: 5_000_000_000,
          },
        ],
      },
    });

    const result = await createOllamaUpdateCheck(deps)(INPUT);

    expect(result.downloadSizeBytes).toBe(5_000_000_000);
    expect(result.changedFiles).toHaveLength(1);
    expect(deps.hasBlob).toHaveBeenCalledTimes(1);
  });

  it('레이어 종류는 거르지 않고 이름으로 쓰며, 낯선 형식은 mediaType 그대로 쓴다', async () => {
    const deps = makeDeps({
      listed: {
        kind: 'manifest',
        layers: [
          { mediaType: `${IMAGE}draft`, digest: MODEL_BLOB, sizeBytes: 300 },
          {
            mediaType: 'application/x-new',
            digest: TEMPLATE_BLOB,
            sizeBytes: 2,
          },
          { mediaType: IMAGE, digest: LICENSE_BLOB, sizeBytes: 1 },
        ],
      },
    });

    expect((await createOllamaUpdateCheck(deps)(INPUT)).changedFiles).toEqual([
      { fileName: 'draft', sizeBytes: 300 },
      { fileName: 'application/x-new', sizeBytes: 2 },
      { fileName: IMAGE, sizeBytes: 1 },
    ]);
  });

  it('로컬 Ollama에는 하나씩 묻는다', async () => {
    const deps = makeDeps();
    let inFlight = 0;
    let maxInFlight = 0;
    deps.hasBlob.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return false;
    });

    await createOllamaUpdateCheck(deps)(INPUT);

    expect(deps.hasBlob).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(1);
  });

  it.each(['OLLAMA_UNAVAILABLE', 'OLLAMA_TIMEOUT'] as const)(
    '로컬 Ollama에 물을 수 없으면(%s) 남은 레이어는 묻지 않고, 업데이트 판정은 두고 받을 크기만 null이다',
    async (code) => {
      const deps = makeDeps();
      deps.hasBlob.mockImplementation(async (digest: string) => {
        if (digest === TEMPLATE_BLOB) {
          throw new OllamaError(code, '/api/blobs 응답 없음');
        }
        return false;
      });

      expect(await createOllamaUpdateCheck(deps)(INPUT)).toMatchObject({
        hasUpdate: true,
        latestRevision: LATEST.slice(0, 12),
        changedFiles: [],
        downloadSizeBytes: null,
        undeterminedReason: null,
      });
      expect(deps.hasBlob).toHaveBeenCalledTimes(2);
      expect(log.warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ code }),
      );
    },
  );

  it('Ollama 오류가 아닌 예외는 감추지 않는다', async () => {
    const deps = makeDeps();
    deps.hasBlob.mockRejectedValue(new TypeError('bug'));

    await expect(createOllamaUpdateCheck(deps)(INPUT)).rejects.toThrow(
      TypeError,
    );
    expect(log.warn).not.toHaveBeenCalled();
  });

  describe('manifest list 태그', () => {
    it('설치 digest가 자식 중 하나(Apple Silicon의 mlx 자식)면 최신이다', async () => {
      const deps = makeDeps({ listed: LIST, listChildUnknown: true });

      expect(
        await createOllamaUpdateCheck(deps)({
          ollamaTag: 'qwen3.5:0.8b',
          digest: MLX_CHILD,
        }),
      ).toEqual({
        installedRevision: MLX_CHILD.slice(0, 12),
        latestRevision: MLX_CHILD.slice(0, 12),
        hasUpdate: false,
        changedFiles: [],
        downloadSizeBytes: 0,
        undeterminedReason: null,
      });
      expect(deps.hasBlob).not.toHaveBeenCalled();
    });

    it('어느 자식을 받을지 모르는 플랫폼이면 업데이트이고 크기는 null이다', async () => {
      const deps = makeDeps({ listed: LIST, listChildUnknown: true });

      expect(await createOllamaUpdateCheck(deps)(INPUT)).toEqual({
        installedRevision: INSTALLED.slice(0, 12),
        latestRevision: LATEST.slice(0, 12),
        hasUpdate: true,
        changedFiles: [],
        downloadSizeBytes: null,
        undeterminedReason: null,
      });
      expect(deps.registry.getManifest).not.toHaveBeenCalled();
      expect(deps.hasBlob).not.toHaveBeenCalled();
    });

    it('그 밖의 플랫폼은 Accept 없는 manifest(llamacpp 자식)로 받을 크기를 센다', async () => {
      const deps = makeDeps({ listed: LIST, localBlobs: [LICENSE_BLOB] });

      expect(await createOllamaUpdateCheck(deps)(INPUT)).toMatchObject({
        hasUpdate: true,
        downloadSizeBytes: 5_000_001_500,
      });
      expect(deps.registry.getManifest).toHaveBeenCalledTimes(1);
    });

    it('크기를 셀 manifest를 받지 못하면(401·403·404) 업데이트 판정은 두고 크기만 null이다', async () => {
      const deps = makeDeps({ listed: LIST, plain: null });

      expect(await createOllamaUpdateCheck(deps)(INPUT)).toEqual({
        installedRevision: INSTALLED.slice(0, 12),
        latestRevision: LATEST.slice(0, 12),
        hasUpdate: true,
        changedFiles: [],
        downloadSizeBytes: null,
        undeterminedReason: null,
      });
      expect(deps.hasBlob).not.toHaveBeenCalled();
    });
  });

  it('어느 자식을 받을지 모르는 플랫폼이어도 일반 태그는 받을 크기를 센다', async () => {
    const deps = makeDeps({
      listChildUnknown: true,
      localBlobs: [LICENSE_BLOB],
    });

    expect(await createOllamaUpdateCheck(deps)(INPUT)).toMatchObject({
      hasUpdate: true,
      downloadSizeBytes: 5_000_001_500,
    });
    expect(deps.registry.getManifest).not.toHaveBeenCalled();
  });

  it('태그는 대소문자를 바꾸지 않고 레지스트리에 보낸다', async () => {
    const deps = makeDeps({ head: INSTALLED });

    await createOllamaUpdateCheck(deps)({
      ollamaTag: 'Qwen3:8B',
      digest: INSTALLED,
    });

    expect(deps.registry.headDigest).toHaveBeenCalledWith({
      namespace: 'library',
      model: 'Qwen3',
      tag: '8B',
    });
  });

  describe('판정 보류', () => {
    it('공개 레지스트리 밖의 이름은 요청하지 않고 source_not_found다', async () => {
      for (const ollamaTag of [
        'hf.co/unsloth/Qwen3-1.7B-GGUF:Q4_K_M',
        'example.com:5000/team/model:v1',
      ]) {
        const deps = makeDeps();

        expect(
          await createOllamaUpdateCheck(deps)({ ollamaTag, digest: INSTALLED }),
        ).toEqual({
          installedRevision: INSTALLED.slice(0, 12),
          latestRevision: null,
          hasUpdate: false,
          changedFiles: [],
          downloadSizeBytes: 0,
          undeterminedReason: 'source_not_found',
        });
        expect(deps.registry.headDigest).not.toHaveBeenCalled();
      }
    });

    it('레지스트리에 없는 태그(내려간 태그, 레지스트리에 없는 이름으로 로컬에서 만든 모델)는 source_not_found다', async () => {
      const deps = makeDeps({ head: null });

      expect(await createOllamaUpdateCheck(deps)(INPUT)).toMatchObject({
        hasUpdate: false,
        latestRevision: null,
        undeterminedReason: 'source_not_found',
      });
    });
  });

  it('HEAD가 있다고 한 태그의 manifest를 받지 못하면 없다고 판정하지 않고 NETWORK_UNAVAILABLE이다', async () => {
    const deps = makeDeps({ listed: null });

    const error = await createOllamaUpdateCheck(deps)(INPUT).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(OllamaRegistryError);
    expect(error).toMatchObject({ code: 'NETWORK_UNAVAILABLE' });
    expect(deps.hasBlob).not.toHaveBeenCalled();
  });

  it('레지스트리 오류(연결 실패·한도)는 그대로 던진다', async () => {
    const deps = makeDeps();
    deps.registry.headDigest.mockRejectedValue(
      new OllamaRegistryError('UPSTREAM_RATE_LIMITED', '요청 한도'),
    );

    await expect(createOllamaUpdateCheck(deps)(INPUT)).rejects.toMatchObject({
      code: 'UPSTREAM_RATE_LIMITED',
    });
  });

  it('저장된 태그가 없거나 digest가 없거나 형식이 틀리면 요청하지 않고 이름 있는 오류로 던진다', async () => {
    for (const input of [
      { ollamaTag: null, digest: INSTALLED },
      { ollamaTag: 'qwen3:8b', digest: null },
      { ollamaTag: 'qwen3:8b', digest: 'abc' },
    ]) {
      const deps = makeDeps();

      const error = await createOllamaUpdateCheck(deps)(input).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(OllamaRecordInvalidError);
      expect(error).toMatchObject({ name: 'OllamaRecordInvalidError' });
      expect(deps.registry.headDigest).not.toHaveBeenCalled();
    }
  });
});
