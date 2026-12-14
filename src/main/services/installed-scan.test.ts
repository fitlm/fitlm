import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OllamaError, type OllamaModelInfo } from '../adapters/ollama';
import { IN_MEMORY, openUserDb } from '../db/connection';
import {
  createInstalledRepository,
  type InstalledRepository,
} from '../db/installed-repository';
import type { SeedModel } from '../seed/models';
import {
  scanInstalledModels,
  toCatalogVariants,
  type InstalledScanDeps,
} from './installed-scan';
import type { CatalogVariantRef } from './installed-sync';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
const T2 = '2026-12-03T00:00:00.000Z';

const CATALOG: CatalogVariantRef<string>[] = [
  {
    modelId: 'qwen3-0.6b',
    model: 'Qwen3 0.6B',
    ollamaTag: 'Qwen3:0.6B',
    quantization: 'Q4_K_M',
  },
  {
    modelId: 'llama3.2-3b',
    model: 'Llama 3.2 3B',
    ollamaTag: 'llama3.2',
    quantization: 'Q4_K_M',
  },
];

function ollamaModel(
  overrides: Partial<OllamaModelInfo> & { name: string },
): OllamaModelInfo {
  return {
    sizeBytes: 523_000_000,
    digest: 'sha256:aaa',
    quantization: 'Q4_K_M',
    ...overrides,
  };
}

describe('scanInstalledModels', () => {
  let db: DatabaseSync;
  let repository: InstalledRepository;
  let currentTime: string;
  let installed: OllamaModelInfo[];
  let listModels: ReturnType<typeof vi.fn<() => Promise<OllamaModelInfo[]>>>;

  function scan() {
    const deps: InstalledScanDeps = {
      listModels,
      loadCatalogVariants: () => CATALOG,
      repository,
      now: () => new Date(currentTime),
    };
    return scanInstalledModels(deps);
  }

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    currentTime = T0;
    installed = [];
    repository = createInstalledRepository(db, () => new Date(currentTime));
    listModels = vi.fn(async () => installed);
  });

  afterEach(() => {
    if (db.isOpen) {
      db.close();
    }
  });

  it('기준 데이터에 없는 hf.co 태그는 후보 넓히기 id(hf:{저장소})로 매칭한다', async () => {
    installed = [
      ollamaModel({ name: 'hf.co/Qwen/Qwen3-0.6B-GGUF:Q8_0' }),
      ollamaModel({ name: 'hf.co/a/b', digest: 'sha256:eee' }),
    ];

    const result = await scan();

    expect(result.items.map((i) => [i.ollamaTag, i.modelId]).sort()).toEqual([
      ['hf.co/Qwen/Qwen3-0.6B-GGUF:Q8_0', 'hf:Qwen/Qwen3-0.6B-GGUF'],
      ['hf.co/a/b', null],
    ]);
  });

  it('Ollama가 준 원문 태그의 대소문자를 보존해 저장한다', async () => {
    installed = [
      ollamaModel({ name: ' Qwen3:0.6B ' }),
      ollamaModel({ name: 'Custom-Model:Latest', digest: 'sha256:bbb' }),
    ];

    const result = await scan();

    expect(result.items.map((i) => i.ollamaTag).sort()).toEqual([
      'Custom-Model:Latest',
      'Qwen3:0.6B',
    ]);
    expect(result).toMatchObject({ added: 2, updated: 0, removed: 0 });
  });

  it('카탈로그 태그와 대소문자·`:latest`만 달라도 매칭하고, 없는 모델은 modelId null로 저장한다', async () => {
    installed = [
      // 카탈로그는 `Qwen3:0.6B`, Ollama는 소문자로 준다.
      ollamaModel({ name: 'qwen3:0.6b' }),
      // 카탈로그는 `llama3.2`(태그 없음), Ollama는 `:latest`를 붙여 준다.
      ollamaModel({ name: 'Llama3.2:latest', digest: 'sha256:ccc' }),
      ollamaModel({ name: 'my-local:7b', digest: 'sha256:ddd' }),
    ];

    const { items } = await scan();

    const byTag = new Map(items.map((i) => [i.ollamaTag, i]));
    expect(byTag.get('qwen3:0.6b')).toMatchObject({
      modelId: 'qwen3-0.6b',
      model: 'Qwen3 0.6B',
      source: 'ollama',
      sizeBytes: 523_000_000,
      digest: 'sha256:aaa',
      quantization: 'Q4_K_M',
      installedAt: T0,
      removedAt: null,
    });
    expect(byTag.get('Llama3.2:latest')?.modelId).toBe('llama3.2-3b');
    expect(byTag.get('my-local:7b')).toMatchObject({
      modelId: null,
      model: 'my-local',
    });
  });

  it('기존 활성 행이 Qwen2.5:7B일 때 Ollama가 qwen2.5:7b를 주면 새 행을 만들지 않고 그 행의 태그를 갱신한다', async () => {
    repository.applyOllamaSyncDiff({
      upserts: [
        {
          modelId: null,
          model: 'qwen2.5',
          ollamaTag: 'Qwen2.5:7B',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:old',
          installedAt: T0,
          source: 'ollama',
          sizeBytes: 4_700_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      removals: [],
    });
    const originalId = repository.listActive()[0]!.id;

    currentTime = T1;
    installed = [
      ollamaModel({
        name: 'qwen2.5:7b',
        sizeBytes: 4_700_000_000,
        digest: 'sha256:new',
      }),
    ];
    const result = await scan();

    expect(result).toMatchObject({ added: 0, updated: 1, removed: 0 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: originalId,
      ollamaTag: 'qwen2.5:7b',
      digest: 'sha256:new',
      installedAt: T0,
    });
    const rows = db
      .prepare(
        "SELECT COUNT(*) AS n FROM installed_models WHERE removed_at IS NULL AND source = 'ollama'",
      )
      .get();
    expect(rows).toEqual({ n: 1 });
  });

  it('과거 버그로 같은 모델의 활성 행이 둘이면 하나만 남기고 나머지에 removedAt을 찍는다', async () => {
    const duplicate = (tag: string, installedAt: string) => ({
      modelId: null,
      model: 'qwen2.5',
      ollamaTag: tag,
      quantization: 'Q4_K_M',
      revisionSha: null,
      digest: 'sha256:same',
      installedAt,
      source: 'ollama' as const,
      sizeBytes: 4_700_000_000,
      filePath: null,
      removedAt: null,
    });
    repository.applyOllamaSyncDiff({
      upserts: [duplicate('Qwen2.5:7B', T0), duplicate('qwen2.5:7b', T1)],
      removals: [],
    });
    expect(repository.listActive()).toHaveLength(2);

    currentTime = T2;
    installed = [
      ollamaModel({
        name: 'qwen2.5:7b',
        sizeBytes: 4_700_000_000,
        digest: 'sha256:same',
      }),
    ];
    const result = await scan();

    expect(result).toMatchObject({ added: 0, updated: 0, removed: 1 });
    expect(result.items.map((i) => i.ollamaTag)).toEqual(['qwen2.5:7b']);
    expect(
      db
        .prepare('SELECT removed_at FROM installed_models WHERE ollama_tag = ?')
        .get('Qwen2.5:7B'),
    ).toEqual({ removed_at: T2 });
  });

  it('Ollama에서 사라진 모델에는 removedAt을 찍고 목록에서 뺀다', async () => {
    installed = [
      ollamaModel({ name: 'qwen3:0.6b' }),
      ollamaModel({ name: 'gone:latest', digest: 'sha256:gone' }),
    ];
    await scan();
    const goneId = repository
      .listActive()
      .find((i) => i.ollamaTag === 'gone:latest')!.id;

    currentTime = T1;
    installed = [ollamaModel({ name: 'qwen3:0.6b' })];
    const result = await scan();

    expect(result).toMatchObject({ added: 0, removed: 1, unchanged: 1 });
    expect(result.items.map((i) => i.ollamaTag)).toEqual(['qwen3:0.6b']);
    expect(repository.getById(goneId)?.removedAt).toBe(T1);
  });

  it('사라졌던 모델을 다시 받으면 새 행으로 들어가고 과거 이력은 남는다', async () => {
    installed = [ollamaModel({ name: 'qwen3:0.6b' })];
    await scan();
    const firstId = repository.listActive()[0]!.id;

    currentTime = T1;
    installed = [];
    await scan();

    currentTime = T2;
    installed = [ollamaModel({ name: 'qwen3:0.6b' })];
    const result = await scan();

    expect(result).toMatchObject({ added: 1, updated: 0 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).not.toBe(firstId);
    expect(result.items[0]?.installedAt).toBe(T2);
    expect(repository.getById(firstId)?.removedAt).toBe(T1);
  });

  it('hf 출처 행은 같은 태그가 Ollama에 있어도, Ollama에 없어도 건드리지 않는다', async () => {
    const { record: hf } = repository.upsertManualHf({
      modelId: 'qwen3-0.6b',
      model: 'Qwen3 0.6B',
      filePath: '/models/qwen3-0.6b.gguf',
      quantization: 'Q4_K_M',
      revisionSha: 'rev1',
      sizeBytes: 500_000_000,
      hfRepoId: null,
      installedAt: T0,
    });

    installed = [ollamaModel({ name: 'qwen3:0.6b' })];
    const withOllama = await scan();
    installed = [];
    const withoutOllama = await scan();

    expect(withOllama.items).toHaveLength(2);
    expect(withOllama.items).toContainEqual(hf);
    expect(withoutOllama.items).toEqual([hf]);
    expect(repository.getActiveById(hf.id)).toEqual(hf);
  });

  it('Ollama 호출이 실패하면 같은 OllamaError를 던지고 DB를 바꾸지 않는다', async () => {
    installed = [ollamaModel({ name: 'qwen3:0.6b' })];
    await scan();
    const before = db.prepare('SELECT * FROM installed_models').all();

    const failure = new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
    listModels.mockRejectedValueOnce(failure);
    currentTime = T1;

    await expect(scan()).rejects.toBe(failure);
    expect(db.prepare('SELECT * FROM installed_models').all()).toEqual(before);
    expect(repository.listActive()).toHaveLength(1);
  });

  it('다시 스캔했을 때 달라진 게 없으면 DB를 그대로 두고 unchanged로만 센다', async () => {
    installed = [
      ollamaModel({ name: 'Qwen3:0.6B' }),
      ollamaModel({ name: 'my-local:7b', digest: 'sha256:ddd' }),
    ];
    const first = await scan();
    const before = db.prepare('SELECT * FROM installed_models').all();

    currentTime = T1;
    const second = await scan();

    expect(first).toMatchObject({ added: 2, unchanged: 0 });
    expect(second).toMatchObject({
      added: 0,
      updated: 0,
      removed: 0,
      unchanged: 2,
      skippedInvalid: 0,
    });
    expect(db.prepare('SELECT * FROM installed_models').all()).toEqual(before);
    expect(second.items).toEqual(first.items);
  });

  it('크기를 모르는 항목은 저장하지 않고 skippedInvalid로 센다', async () => {
    installed = [
      ollamaModel({ name: 'qwen3:0.6b' }),
      ollamaModel({ name: 'nosize:latest', sizeBytes: null }),
    ];

    const result = await scan();

    expect(result).toMatchObject({ added: 1, skippedInvalid: 1 });
    expect(result.items.map((i) => i.ollamaTag)).toEqual(['qwen3:0.6b']);
  });

  it('digest·양자화가 없어도 저장하고 카탈로그 양자화로 채운다', async () => {
    installed = [
      ollamaModel({ name: 'qwen3:0.6b', digest: null, quantization: null }),
    ];

    const { items } = await scan();

    expect(items[0]).toMatchObject({
      digest: null,
      quantization: 'Q4_K_M',
    });
  });
});

describe('toCatalogVariants', () => {
  function seedModel(id: string, variants: SeedModel['variants']): SeedModel {
    return {
      id,
      name: id.toUpperCase(),
      hfRepoId: null,
      paramsB: 1,
      languages: ['en'],
      purposes: ['chat'],
      maxContext: 4096,
      license: 'apache-2.0',
      numLayers: 1,
      numKvHeads: 1,
      headDim: 1,
      arenaNames: [],
      variants,
    };
  }

  it('ollamaTag가 있는 변형만 모델 id·이름·양자화와 함께 펼친다', () => {
    const variants = toCatalogVariants([
      seedModel('a', [
        { quantization: 'Q4_K_M', fileSizeBytes: 1, ollamaTag: 'a:q4' },
        { quantization: 'Q8_0', fileSizeBytes: 2, ollamaTag: null },
      ]),
      seedModel('b', [
        { quantization: 'Q5_K_M', fileSizeBytes: 3, ollamaTag: 'b:q5' },
      ]),
    ]);

    expect(variants).toEqual([
      { modelId: 'a', model: 'A', ollamaTag: 'a:q4', quantization: 'Q4_K_M' },
      { modelId: 'b', model: 'B', ollamaTag: 'b:q5', quantization: 'Q5_K_M' },
    ]);
  });
});
