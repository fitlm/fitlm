import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeInstalledSyncDiff,
  type CatalogVariantRef,
  type InstalledOllamaUpsert,
} from '../services/installed-sync';
import { IN_MEMORY, openUserDb } from './connection';
import {
  createInstalledRepository,
  type CreateManualInstalledInput,
  type InstalledModelRecord,
  type InstalledRepository,
} from './installed-repository';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
const T2 = '2026-12-03T00:00:00.000Z';
const T3 = '2026-12-04T00:00:00.000Z';

function makeOllamaUpsert(
  overrides: Partial<InstalledOllamaUpsert<string>> = {},
): InstalledOllamaUpsert<string> {
  return {
    modelId: 'qwen2.5-7b-instruct',
    model: 'Qwen2.5 7B Instruct',
    ollamaTag: 'qwen2.5:7b-instruct-q4_k_m',
    quantization: 'Q4_K_M',
    revisionSha: null,
    digest: 'sha256:aaa111',
    installedAt: T0,
    source: 'ollama',
    sizeBytes: 4_683_073_536,
    filePath: null,
    removedAt: null,
    ...overrides,
  };
}

describe('createInstalledRepository', () => {
  let db: DatabaseSync;
  let currentTime: string;
  let repo: InstalledRepository;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
    currentTime = T0;
    repo = createInstalledRepository(db, () => new Date(currentTime));
  });

  afterEach(() => {
    if (db.isOpen) {
      db.close();
    }
  });

  // 새 파일 등록만 보는 테스트용. 재등록은 아래 upsertManualHf 묶음이 본다.
  // hfRepoId를 쓰지 않는 테스트가 많아 생략하면 null이다.
  function createHf(
    input: Omit<CreateManualInstalledInput, 'hfRepoId'> & {
      hfRepoId?: string | null;
    },
  ): InstalledModelRecord {
    const { record, created } = repo.upsertManualHf({
      hfRepoId: null,
      ...input,
    });
    expect(created).toBe(true);
    return record;
  }

  describe('upsertManualHf: 새 파일', () => {
    it('수동 HF 등록 시 model_name과 model을 매핑하고 hf 전용 기본 필드를 채운다', () => {
      const created = createHf({
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        filePath: '/models/qwen2.5-7b-instruct-q4_k_m.gguf',
        quantization: 'Q4_K_M',
        revisionSha: 'abc123def456',
        sizeBytes: 4_683_073_536,
      });

      expect(created).toEqual({
        id: 1,
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        ollamaTag: null,
        quantization: 'Q4_K_M',
        revisionSha: 'abc123def456',
        digest: null,
        installedAt: T0,
        source: 'hf',
        sizeBytes: 4_683_073_536,
        filePath: '/models/qwen2.5-7b-instruct-q4_k_m.gguf',
        removedAt: null,
        addedBySessionId: null,
        hfRepoId: null,
      });

      const raw = db
        .prepare('SELECT model_name, source FROM installed_models WHERE id = ?')
        .get(created.id);
      expect(raw).toEqual({
        model_name: 'Qwen2.5 7B Instruct',
        source: 'hf',
      });
    });

    it('quantization과 revisionSha가 null이고 installedAt을 지정한 수동 HF 등록도 그대로 저장한다', () => {
      const created = createHf({
        modelId: 'custom-gguf',
        model: 'Custom GGUF',
        filePath: '/models/custom.gguf',
        quantization: null,
        revisionSha: null,
        sizeBytes: 1_234_567,
        installedAt: T1,
      });

      expect(created).toEqual({
        id: 1,
        modelId: 'custom-gguf',
        model: 'Custom GGUF',
        ollamaTag: null,
        quantization: null,
        revisionSha: null,
        digest: null,
        installedAt: T1,
        source: 'hf',
        sizeBytes: 1_234_567,
        filePath: '/models/custom.gguf',
        removedAt: null,
        addedBySessionId: null,
        hfRepoId: null,
      });
    });
  });

  describe('upsertManualHf: 같은 파일 재등록', () => {
    const FIRST: CreateManualInstalledInput = {
      modelId: 'm-1',
      model: 'Model 1',
      filePath: '/models/a.gguf',
      quantization: 'Q4_K_M',
      revisionSha: 'rev1',
      sizeBytes: 100,
      hfRepoId: null,
    };

    it('같은 경로를 다시 등록하면 id·installedAt은 그대로 두고 나머지를 입력으로 덮는다', () => {
      const first = createHf(FIRST);
      currentTime = T1;

      const again = repo.upsertManualHf({
        modelId: 'm-2',
        model: 'Model 2',
        filePath: '/models/a.gguf',
        quantization: 'Q8_0',
        revisionSha: null,
        sizeBytes: 200,
        hfRepoId: null,
      });

      expect(again.created).toBe(false);
      expect(again.record).toEqual({
        ...first,
        modelId: 'm-2',
        model: 'Model 2',
        quantization: 'Q8_0',
        revisionSha: null,
        sizeBytes: 200,
      });
      expect(repo.listActive()).toEqual([again.record]);
    });

    it('다른 경로나 ollama 행은 재등록으로 보지 않는다', () => {
      repo.applyOllamaSyncDiff({ upserts: [makeOllamaUpsert()], removals: [] });
      createHf(FIRST);

      const other = repo.upsertManualHf({
        ...FIRST,
        filePath: '/models/b.gguf',
      });

      expect(other.created).toBe(true);
      expect(repo.listActiveBySource('hf')).toHaveLength(2);
    });

    it('등록 해제한 뒤 같은 경로를 등록하면 새 행이고 옛 행은 이력으로 남는다', () => {
      const first = createHf(FIRST);
      expect(repo.unregisterHf(first.id, T1)).toBe(true);
      currentTime = T2;

      const again = repo.upsertManualHf(FIRST);

      expect(again.created).toBe(true);
      expect(again.record.id).not.toBe(first.id);
      expect(again.record.installedAt).toBe(T2);
      expect(repo.getById(first.id)?.removedAt).toBe(T1);
    });
  });

  describe('upsertManualHf: hfRepoId', () => {
    const INPUT: CreateManualInstalledInput = {
      modelId: 'm-1',
      model: 'Model 1',
      filePath: '/models/a.gguf',
      quantization: 'Q4_K_M',
      revisionSha: null,
      sizeBytes: 100,
      hfRepoId: 'example-org/model-1-GGUF',
    };

    it('새로 등록하면 hfRepoId를 저장하고 읽는다', () => {
      const created = createHf(INPUT);

      expect(created.hfRepoId).toBe('example-org/model-1-GGUF');
      expect(repo.getById(created.id)?.hfRepoId).toBe(
        'example-org/model-1-GGUF',
      );
      expect(repo.listActiveBySource('hf')[0]?.hfRepoId).toBe(
        'example-org/model-1-GGUF',
      );
    });

    it('같은 파일을 다시 등록하면 다른 값으로, null로도 덮는다', () => {
      const first = createHf(INPUT);

      const other = repo.upsertManualHf({
        ...INPUT,
        hfRepoId: 'other-org/model-1-gguf',
      });
      expect(other.created).toBe(false);
      expect(other.record.id).toBe(first.id);
      expect(other.record.hfRepoId).toBe('other-org/model-1-gguf');

      const cleared = repo.upsertManualHf({ ...INPUT, hfRepoId: null });
      expect(cleared.record.hfRepoId).toBeNull();
      expect(repo.getById(first.id)?.hfRepoId).toBeNull();
    });

    it('ollama 행은 hfRepoId가 null이다', () => {
      repo.applyOllamaSyncDiff({ upserts: [makeOllamaUpsert()], removals: [] });

      expect(repo.listActiveBySource('ollama')[0]?.hfRepoId).toBeNull();
    });
  });

  describe('HF 파일 sha256 캐시', () => {
    const SHA = 'ab'.repeat(32);
    const CACHE = { sha256: SHA, sizeBytes: 4_683_073_536, mtimeMs: 1_000 };
    const HF_INPUT: CreateManualInstalledInput = {
      modelId: 'm-1',
      model: 'Model 1',
      filePath: '/models/a.gguf',
      quantization: null,
      revisionSha: null,
      sizeBytes: 4_683_073_536,
      hfRepoId: 'example-org/model-1-GGUF',
    };

    function seedOllama(): number {
      repo.applyOllamaSyncDiff({ upserts: [makeOllamaUpsert()], removals: [] });
      return repo.listActiveBySource('ollama')[0]!.id;
    }

    it('저장한 캐시를 소수부가 있는 mtimeMs까지 그대로 읽는다', () => {
      const hf = createHf(HF_INPUT);
      const cache = { ...CACHE, mtimeMs: 1_764_720_000_123.456 };

      expect(repo.saveHfFileHash(hf.id, cache)).toBe(true);

      expect(repo.getHfFileHash(hf.id)).toEqual(cache);
    });

    it('다시 저장하면 캐시를 덮어쓴다', () => {
      const hf = createHf(HF_INPUT);
      repo.saveHfFileHash(hf.id, CACHE);
      const newer = { sha256: 'cd'.repeat(32), sizeBytes: 5, mtimeMs: 2_000.5 };

      expect(repo.saveHfFileHash(hf.id, newer)).toBe(true);

      expect(repo.getHfFileHash(hf.id)).toEqual(newer);
    });

    it('캐시를 저장한 적 없는 행은 null이다', () => {
      const hf = createHf(HF_INPUT);

      expect(repo.getHfFileHash(hf.id)).toBeNull();
    });

    it('캐시 컬럼 셋 중 하나라도 비었으면 null이다', () => {
      const hf = createHf(HF_INPUT);

      for (const column of [
        'file_sha256',
        'file_sha256_size_bytes',
        'file_sha256_mtime_ms',
      ]) {
        repo.saveHfFileHash(hf.id, CACHE);
        db.prepare(
          `UPDATE installed_models SET ${column} = NULL WHERE id = ?`,
        ).run(hf.id);

        expect(repo.getHfFileHash(hf.id)).toBeNull();
      }
    });

    it('등록 해제한 행, ollama 행, 없는 id는 읽으면 null이다', () => {
      const hf = createHf(HF_INPUT);
      repo.saveHfFileHash(hf.id, CACHE);
      const ollamaId = seedOllama();
      // 값이 있어도 ollama 행에서는 읽지 않는다
      db.prepare(
        `UPDATE installed_models
            SET file_sha256 = ?, file_sha256_size_bytes = 1, file_sha256_mtime_ms = 1
          WHERE id = ?`,
      ).run(SHA, ollamaId);
      repo.unregisterHf(hf.id, T1);

      expect(repo.getHfFileHash(hf.id)).toBeNull();
      expect(repo.getHfFileHash(ollamaId)).toBeNull();
      expect(repo.getHfFileHash(999)).toBeNull();
    });

    it('등록 해제한 행, ollama 행, 없는 id는 저장하지 않고 false다', () => {
      const hf = createHf(HF_INPUT);
      repo.unregisterHf(hf.id, T1);
      const ollamaId = seedOllama();

      expect(repo.saveHfFileHash(hf.id, CACHE)).toBe(false);
      expect(repo.saveHfFileHash(ollamaId, CACHE)).toBe(false);
      expect(repo.saveHfFileHash(999, CACHE)).toBe(false);

      expect(
        db
          .prepare(
            `SELECT id, file_sha256, file_sha256_size_bytes, file_sha256_mtime_ms
               FROM installed_models ORDER BY id`,
          )
          .all(),
      ).toEqual([
        {
          id: hf.id,
          file_sha256: null,
          file_sha256_size_bytes: null,
          file_sha256_mtime_ms: null,
        },
        {
          id: ollamaId,
          file_sha256: null,
          file_sha256_size_bytes: null,
          file_sha256_mtime_ms: null,
        },
      ]);
    });

    it('같은 파일을 다시 등록해도 캐시를 지우지 않는다', () => {
      const hf = createHf(HF_INPUT);
      repo.saveHfFileHash(hf.id, CACHE);

      const again = repo.upsertManualHf({
        ...HF_INPUT,
        model: 'Model 1 (다시)',
        hfRepoId: 'other-org/model-1-gguf',
      });

      expect(again.created).toBe(false);
      expect(repo.getHfFileHash(hf.id)).toEqual(CACHE);
    });

    it('등록을 해제한 뒤 같은 경로를 새로 등록하면 새 행에는 캐시가 없다', () => {
      const first = createHf(HF_INPUT);
      repo.saveHfFileHash(first.id, CACHE);
      repo.unregisterHf(first.id, T1);

      const again = repo.upsertManualHf(HF_INPUT);

      expect(again.created).toBe(true);
      expect(repo.getHfFileHash(again.record.id)).toBeNull();
    });
  });

  describe('unregisterHf', () => {
    it('활성 hf 행에 removedAt만 찍고 true를 돌려준다', () => {
      const hf = createHf({
        modelId: 'm-1',
        model: 'Model 1',
        filePath: '/models/a.gguf',
        quantization: null,
        revisionSha: null,
        sizeBytes: 100,
      });
      currentTime = T1;

      expect(repo.unregisterHf(hf.id)).toBe(true);

      expect(repo.getById(hf.id)).toEqual({ ...hf, removedAt: T1 });
      expect(repo.listActive()).toEqual([]);
    });

    it('ollama 행, 이미 뺀 행, 없는 id는 건드리지 않고 false다', () => {
      repo.applyOllamaSyncDiff({ upserts: [makeOllamaUpsert()], removals: [] });
      const [ollama] = repo.listActiveBySource('ollama');
      const hf = createHf({
        modelId: 'm-1',
        model: 'Model 1',
        filePath: '/models/a.gguf',
        quantization: null,
        revisionSha: null,
        sizeBytes: 100,
      });
      repo.unregisterHf(hf.id, T1);

      expect(repo.unregisterHf(ollama.id, T2)).toBe(false);
      expect(repo.unregisterHf(hf.id, T2)).toBe(false);
      expect(repo.unregisterHf(999, T2)).toBe(false);
      expect(repo.getById(ollama.id)?.removedAt).toBeNull();
      expect(repo.getById(hf.id)?.removedAt).toBe(T1);
    });
  });

  describe('listActive 및 listActiveBySource', () => {
    it('설치 시각 내림차순, 같으면 id 내림차순으로 반환하고 삭제된 행은 제외한다', () => {
      const hfOlder = createHf({
        modelId: 'm-1',
        model: 'Model 1',
        filePath: '/models/m1.gguf',
        quantization: 'Q4_K_M',
        revisionSha: 'rev1',
        sizeBytes: 100,
        installedAt: T0,
      });
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            modelId: 'm-2',
            model: 'Model 2',
            ollamaTag: 'm2:latest',
            installedAt: T1,
          }),
        ],
        removals: [],
      });
      const hfSameTimeFirst = createHf({
        modelId: 'm-3',
        model: 'Model 3',
        filePath: '/models/m3.gguf',
        quantization: 'Q5_K_M',
        revisionSha: null,
        sizeBytes: 300,
        installedAt: T2,
      });
      const hfSameTimeSecond = createHf({
        modelId: 'm-4',
        model: 'Model 4',
        filePath: '/models/m4.gguf',
        quantization: 'Q8_0',
        revisionSha: 'rev4',
        sizeBytes: 400,
        installedAt: T2,
      });
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            modelId: 'm-5',
            model: 'Model 5',
            ollamaTag: 'm5:latest',
            installedAt: T1,
          }),
        ],
        removals: [],
      });

      // 삭제된 행(hfSameTimeFirst)과 m2(ollama) 제거 후 조회 결과를 확인한다.
      expect(repo.markRemoved(hfSameTimeFirst.id, T3)).toBe(true);
      const activeOllamaM2 = repo
        .listActiveBySource('ollama')
        .find((r) => r.ollamaTag === 'm2:latest');
      expect(activeOllamaM2).toBeDefined();
      repo.applyOllamaSyncDiff({
        upserts: [],
        removals: [
          {
            id: activeOllamaM2!.id,
            ollamaTag: 'm2:latest',
            removedAt: T3,
          },
        ],
      });

      expect(repo.listActive().map((r) => r.model)).toEqual([
        'Model 4',
        'Model 5',
        'Model 1',
      ]);
      expect(repo.listActiveBySource('hf').map((r) => r.id)).toEqual([
        hfSameTimeSecond.id,
        hfOlder.id,
      ]);
      expect(repo.listActiveBySource('ollama').map((r) => r.ollamaTag)).toEqual(
        ['m5:latest'],
      );
    });
  });

  describe('getById 및 getActiveById', () => {
    it('삭제되지 않은 항목은 둘 다 반환하고, 삭제된 항목은 getById만 반환한다', () => {
      const created = createHf({
        modelId: 'gemma-3-12b-it',
        model: 'Gemma 3 12B IT',
        filePath: '/models/gemma-3-12b-it.gguf',
        quantization: 'Q4_K_M',
        revisionSha: 'sha-1',
        sizeBytes: 7_000_000_000,
      });

      expect(repo.getById(999)).toBeNull();
      expect(repo.getActiveById(999)).toBeNull();
      expect(repo.getById(created.id)).toEqual(created);
      expect(repo.getActiveById(created.id)).toEqual(created);

      expect(repo.markRemoved(created.id, T1)).toBe(true);

      expect(repo.getActiveById(created.id)).toBeNull();
      expect(repo.getById(created.id)).toEqual({
        ...created,
        removedAt: T1,
      });
    });
  });

  describe('applyOllamaSyncDiff', () => {
    it('빈 diff를 전달해도 예외 없이 상태를 유지한다', () => {
      const hf = createHf({
        modelId: 'm-1',
        model: 'Model 1',
        filePath: '/models/m1.gguf',
        quantization: null,
        revisionSha: null,
        sizeBytes: 100,
      });

      repo.applyOllamaSyncDiff({ upserts: [], removals: [] });

      expect(repo.listActive()).toEqual([hf]);
    });

    it('최초 Ollama 모델을 삽입하고, 동일 태그 변경 시 id와 최초 installedAt을 유지하며 갱신한다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            modelId: null,
            model: 'custom-local',
            ollamaTag: 'custom-local:latest',
            quantization: null,
            digest: 'sha256:old',
            sizeBytes: 1_000,
            installedAt: T0,
          }),
        ],
        removals: [],
      });

      const firstList = repo.listActiveBySource('ollama');
      expect(firstList).toEqual([
        {
          id: 1,
          modelId: null,
          model: 'custom-local',
          ollamaTag: 'custom-local:latest',
          quantization: null,
          revisionSha: null,
          digest: 'sha256:old',
          installedAt: T0,
          source: 'ollama',
          sizeBytes: 1_000,
          filePath: null,
          removedAt: null,
          addedBySessionId: null,
          hfRepoId: null,
        },
      ]);

      // 이후 카탈로그에 등록되거나 digest·sizeBytes가 바뀐 경우 새 installedAt이 들어와도 최초 시각을 유지한다.
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            modelId: 'custom-local-catalog',
            model: 'Custom Local Catalog',
            ollamaTag: 'custom-local:latest',
            quantization: 'Q4_K_M',
            digest: 'sha256:new',
            sizeBytes: 2_500,
            installedAt: T2,
          }),
        ],
        removals: [],
      });

      expect(repo.listActiveBySource('ollama')).toEqual([
        {
          id: 1,
          modelId: 'custom-local-catalog',
          model: 'Custom Local Catalog',
          ollamaTag: 'custom-local:latest',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:new',
          installedAt: T0,
          source: 'ollama',
          sizeBytes: 2_500,
          filePath: null,
          removedAt: null,
          addedBySessionId: null,
          hfRepoId: null,
        },
      ]);
    });

    it('existingId가 있으면 그 활성 행을 UPDATE해 원문 태그를 갱신하고 id와 최초 installedAt을 유지한다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'Qwen2.5:7B',
            digest: 'sha256:old',
            installedAt: T0,
          }),
        ],
        removals: [],
      });
      const first = repo.listActiveBySource('ollama')[0]!;

      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            existingId: first.id,
            ollamaTag: 'qwen2.5:7b',
            digest: 'sha256:new',
            sizeBytes: 5_000,
            installedAt: T2,
          }),
        ],
        removals: [],
      });

      expect(repo.listActive()).toEqual([
        {
          ...first,
          ollamaTag: 'qwen2.5:7b',
          digest: 'sha256:new',
          sizeBytes: 5_000,
          installedAt: T0,
        },
      ]);
    });

    it('existingId의 행이 이미 삭제됐다면 UPDATE하지 않고 새 활성 행을 넣는다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [makeOllamaUpsert({ ollamaTag: 'gone:latest' })],
        removals: [],
      });
      const goneId = repo.listActiveBySource('ollama')[0]!.id;
      repo.markRemoved(goneId, T1);

      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            existingId: goneId,
            ollamaTag: 'Gone:latest',
            installedAt: T2,
          }),
        ],
        removals: [],
      });

      expect(repo.getById(goneId)?.removedAt).toBe(T1);
      expect(repo.getById(goneId)?.ollamaTag).toBe('gone:latest');
      const active = repo.listActiveBySource('ollama');
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        ollamaTag: 'Gone:latest',
        installedAt: T2,
        removedAt: null,
      });
      expect(active[0]?.id).not.toBe(goneId);
    });

    it('중복 활성 행의 삭제 마킹과 남긴 행의 태그 갱신이 한 diff에 와도 유일 인덱스와 충돌하지 않는다', () => {
      // 과거 버그로 대소문자만 다른 활성 행이 둘 있는 상태를 만든다.
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({ ollamaTag: 'Qwen2.5:7B', installedAt: T0 }),
          makeOllamaUpsert({ ollamaTag: 'QWEN2.5:7b', installedAt: T1 }),
        ],
        removals: [],
      });
      expect(repo.listActiveBySource('ollama')).toHaveLength(2);

      const diff = computeInstalledSyncDiff({
        tagsResponse: {
          models: [
            {
              name: 'qwen2.5:7b',
              size: 4_683_073_536,
              digest: 'sha256:aaa111',
              details: { quantization_level: 'Q4_K_M' },
            },
          ],
        },
        catalogVariants: [],
        existingRecords: repo.listActive(),
        nowIso: T2,
      });
      repo.applyOllamaSyncDiff(diff);

      const active = repo.listActiveBySource('ollama');
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        id: 1,
        ollamaTag: 'qwen2.5:7b',
        installedAt: T0,
      });
      expect(repo.getById(2)?.removedAt).toBe(T2);
    });

    it('삭제된 Ollama 태그를 재설치하면 부분 유일 인덱스 충돌 없이 새 행이 생기고 과거 이력 행이 유지된다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'llama3.1:8b',
            modelId: 'llama-3.1-8b-instruct',
            model: 'Llama 3.1 8B Instruct',
            digest: 'sha256:v1',
            sizeBytes: 4_000,
            installedAt: T0,
          }),
        ],
        removals: [],
      });
      const firstId = repo.listActiveBySource('ollama')[0]!.id;

      // 삭제 마킹
      repo.applyOllamaSyncDiff({
        upserts: [],
        removals: [{ id: firstId, ollamaTag: 'llama3.1:8b', removedAt: T1 }],
      });
      expect(repo.getActiveById(firstId)).toBeNull();
      expect(repo.getById(firstId)?.removedAt).toBe(T1);

      // 동일 태그 재설치
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'llama3.1:8b',
            modelId: 'llama-3.1-8b-instruct',
            model: 'Llama 3.1 8B Instruct',
            digest: 'sha256:v2',
            sizeBytes: 4_500,
            installedAt: T2,
          }),
        ],
        removals: [],
      });

      const active = repo.listActiveBySource('ollama');
      expect(active).toHaveLength(1);
      expect(active[0]).toEqual({
        id: 2,
        modelId: 'llama-3.1-8b-instruct',
        model: 'Llama 3.1 8B Instruct',
        ollamaTag: 'llama3.1:8b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:v2',
        installedAt: T2,
        source: 'ollama',
        sizeBytes: 4_500,
        filePath: null,
        removedAt: null,
        addedBySessionId: null,
        hfRepoId: null,
      });

      // 과거 이력 행도 보존된다.
      expect(repo.getById(firstId)).toEqual({
        id: firstId,
        modelId: 'llama-3.1-8b-instruct',
        model: 'Llama 3.1 8B Instruct',
        ollamaTag: 'llama3.1:8b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:v1',
        installedAt: T0,
        source: 'ollama',
        sizeBytes: 4_000,
        filePath: null,
        removedAt: T1,
        addedBySessionId: null,
        hfRepoId: null,
      });
    });

    it('한 번의 diff에 동일 태그의 removal과 upsert가 함께 와도 removals를 먼저 처리해 충돌하지 않는다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'qwen2.5:7b',
            digest: 'sha256:old',
            installedAt: T0,
          }),
        ],
        removals: [],
      });
      const oldId = repo.listActiveBySource('ollama')[0]!.id;

      repo.applyOllamaSyncDiff({
        removals: [{ id: oldId, ollamaTag: 'qwen2.5:7b', removedAt: T1 }],
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'qwen2.5:7b',
            digest: 'sha256:recreated',
            installedAt: T2,
          }),
        ],
      });

      expect(repo.getById(oldId)?.removedAt).toBe(T1);
      const active = repo.listActiveBySource('ollama');
      expect(active).toHaveLength(1);
      expect(active[0]?.id).not.toBe(oldId);
      expect(active[0]?.digest).toBe('sha256:recreated');
    });

    it('HF 수동 등록 레코드는 applyOllamaSyncDiff의 영향을 받지 않는다', () => {
      const hfRecord = createHf({
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        filePath: '/models/qwen2.5-7b.gguf',
        quantization: 'Q4_K_M',
        revisionSha: 'rev-hf',
        sizeBytes: 4_600_000_000,
        installedAt: T0,
      });

      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'qwen2.5:7b',
            installedAt: T1,
          }),
        ],
        removals: [],
      });

      expect(repo.getActiveById(hfRecord.id)).toEqual(hfRecord);
      expect(repo.listActiveBySource('hf')).toEqual([hfRecord]);
    });

    it('동기화 중 제약 위반으로 실패하면 트랜잭션 내 이전 삭제·삽입도 롤백한다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({ ollamaTag: 'stay:latest', installedAt: T0 }),
        ],
        removals: [],
      });
      const existingId = repo.listActiveBySource('ollama')[0]!.id;

      expect(() =>
        repo.applyOllamaSyncDiff({
          removals: [
            { id: existingId, ollamaTag: 'stay:latest', removedAt: T1 },
          ],
          upserts: [
            makeOllamaUpsert({
              ollamaTag: 'broken:latest',
              // SQLite는 NaN을 NULL로 바인딩해 size_bytes NOT NULL 제약을 위반한다.
              sizeBytes: Number.NaN,
              installedAt: T1,
            }),
          ],
        }),
      ).toThrow();

      expect(repo.getActiveById(existingId)).not.toBeNull();
      expect(repo.listActiveBySource('ollama')).toHaveLength(1);
    });

    it('computeInstalledSyncDiff와 연동해 초기 동기화·변경·삭제·재설치·HF 유지 흐름을 처리한다', () => {
      const catalogVariants: CatalogVariantRef<string>[] = [
        {
          modelId: 'qwen2.5-7b-instruct',
          model: 'Qwen2.5 7B Instruct',
          ollamaTag: 'qwen2.5:7b-instruct-q4_K_M',
          quantization: 'Q4_K_M',
        },
        {
          modelId: 'llama-3.1-8b-instruct',
          model: 'Llama 3.1 8B Instruct',
          ollamaTag: 'llama3.1:8b',
          quantization: 'Q4_K_M',
        },
      ];

      // 수동 HF 모델 사전 등록
      const hfRecord = createHf({
        modelId: 'gemma-3-12b-it',
        model: 'Gemma 3 12B IT',
        filePath: '/models/gemma-3-12b-it.gguf',
        quantization: 'Q4_K_M',
        revisionSha: 'hf-sha-1',
        sizeBytes: 7_100_000_000,
        installedAt: T0,
      });

      // 1차 동기화: 카탈로그 매칭 2개 + 로컬 커스텀 모델 1개 설치
      const firstDiff = computeInstalledSyncDiff({
        tagsResponse: {
          models: [
            {
              name: 'qwen2.5:7b-instruct-q4_K_M',
              size: 4_683_073_536,
              digest: 'sha256:qwen-v1',
              details: { quantization_level: 'Q4_K_M' },
            },
            {
              name: 'llama3.1:8b',
              size: 4_900_000_000,
              digest: 'sha256:llama-v1',
            },
            {
              name: 'my-custom',
              size: 1_500_000_000,
              digest: 'sha256:custom-v1',
              details: { quantization_level: 'Q8_0' },
            },
          ],
        },
        catalogVariants,
        existingRecords: repo.listActive(),
        nowIso: T1,
      });
      repo.applyOllamaSyncDiff(firstDiff);

      const afterFirst = repo.listActiveBySource('ollama');
      expect(afterFirst).toHaveLength(3);
      const qwenFirst = afterFirst.find(
        (r) => r.ollamaTag === 'qwen2.5:7b-instruct-q4_K_M',
      )!;
      const llamaFirst = afterFirst.find((r) => r.ollamaTag === 'llama3.1:8b')!;
      const customFirst = afterFirst.find((r) => r.ollamaTag === 'my-custom')!;
      expect(qwenFirst.modelId).toBe('qwen2.5-7b-instruct');
      expect(customFirst.modelId).toBeNull();
      expect(customFirst.model).toBe('my-custom');

      // 2차 동기화: qwen 유지, llama digest·size 변경, my-custom 삭제
      const secondDiff = computeInstalledSyncDiff({
        tagsResponse: {
          models: [
            {
              name: 'qwen2.5:7b-instruct-q4_K_M',
              size: 4_683_073_536,
              digest: 'sha256:qwen-v1',
              details: { quantization_level: 'Q4_K_M' },
            },
            {
              name: 'llama3.1:8b',
              size: 5_100_000_000,
              digest: 'sha256:llama-v2',
            },
          ],
        },
        catalogVariants,
        existingRecords: repo.listActive(),
        nowIso: T2,
      });
      expect(secondDiff.unchangedCount).toBe(1);
      repo.applyOllamaSyncDiff(secondDiff);

      const qwenSecond = repo.getActiveById(qwenFirst.id);
      const llamaSecond = repo.getActiveById(llamaFirst.id);
      expect(qwenSecond).toEqual(qwenFirst);
      expect(llamaSecond).toEqual({
        ...llamaFirst,
        digest: 'sha256:llama-v2',
        sizeBytes: 5_100_000_000,
        installedAt: T1,
      });
      expect(repo.getActiveById(customFirst.id)).toBeNull();
      expect(repo.getById(customFirst.id)?.removedAt).toBe(T2);

      // 3차 동기화: 삭제됐던 my-custom 재설치
      const thirdDiff = computeInstalledSyncDiff({
        tagsResponse: {
          models: [
            {
              name: 'qwen2.5:7b-instruct-q4_K_M',
              size: 4_683_073_536,
              digest: 'sha256:qwen-v1',
              details: { quantization_level: 'Q4_K_M' },
            },
            {
              name: 'llama3.1:8b',
              size: 5_100_000_000,
              digest: 'sha256:llama-v2',
            },
            {
              name: 'my-custom',
              size: 1_800_000_000,
              digest: 'sha256:custom-v2',
              details: { quantization_level: 'Q8_0' },
            },
          ],
        },
        catalogVariants,
        existingRecords: repo.listActive(),
        nowIso: T3,
      });
      repo.applyOllamaSyncDiff(thirdDiff);

      const customReinstalled = repo
        .listActiveBySource('ollama')
        .find((r) => r.ollamaTag === 'my-custom');
      expect(customReinstalled).toBeDefined();
      expect(customReinstalled!.id).not.toBe(customFirst.id);
      expect(customReinstalled!.installedAt).toBe(T3);
      expect(customReinstalled!.digest).toBe('sha256:custom-v2');
      expect(repo.getById(customFirst.id)?.removedAt).toBe(T2);
      expect(repo.getActiveById(hfRecord.id)).toEqual(hfRecord);
    });
  });

  describe('markRemoved', () => {
    it('활성 레코드를 삭제 표시하면 true를 반환하고, 이미 삭제됐거나 없으면 false를 반환한다', () => {
      const created = createHf({
        modelId: 'm-1',
        model: 'Model 1',
        filePath: '/models/m1.gguf',
        quantization: 'Q4_K_M',
        revisionSha: null,
        sizeBytes: 100,
      });

      currentTime = T1;
      expect(repo.markRemoved(created.id)).toBe(true);
      expect(repo.getById(created.id)?.removedAt).toBe(T1);

      // 이미 삭제된 행은 재호출 시 false를 반환하고 기존 removedAt을 유지한다.
      expect(repo.markRemoved(created.id, T2)).toBe(false);
      expect(repo.getById(created.id)?.removedAt).toBe(T1);

      // 존재하지 않는 id도 false를 반환한다.
      expect(repo.markRemoved(999, T2)).toBe(false);
    });
  });

  describe('getActiveByTag', () => {
    it('대소문자와 :latest를 무시하고 활성 ollama 행을 원문 태그 그대로 돌려준다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [makeOllamaUpsert({ ollamaTag: 'Qwen3:Latest' })],
        removals: [],
      });

      const found = repo.getActiveByTag('qwen3');

      expect(found?.ollamaTag).toBe('Qwen3:Latest');
      expect(repo.getActiveByTag(' QWEN3:latest ')?.id).toBe(found?.id);
    });

    it('삭제된 행·hf 행·다른 태그는 찾지 않고 null을 돌려준다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [makeOllamaUpsert({ ollamaTag: 'qwen3:8b' })],
        removals: [],
      });
      const removed = repo.getActiveByTag('qwen3:8b');
      if (!removed) throw new Error('시드 실패');
      repo.markRemoved(removed.id, T1);
      createHf({
        modelId: 'm-1',
        model: 'qwen3',
        filePath: '/models/qwen3.gguf',
        quantization: null,
        revisionSha: null,
        sizeBytes: 100,
      });

      expect(repo.getActiveByTag('qwen3:8b')).toBeNull();
      expect(repo.getActiveByTag('qwen3')).toBeNull();
      expect(repo.getActiveByTag('qwen3:8b-q4_K_M')).toBeNull();
    });

    it('삭제한 뒤 다시 받은 태그는 새 활성 행을 돌려준다', () => {
      repo.applyOllamaSyncDiff({
        upserts: [makeOllamaUpsert({ ollamaTag: 'qwen3:8b' })],
        removals: [],
      });
      const first = repo.getActiveByTag('qwen3:8b');
      if (!first) throw new Error('시드 실패');
      repo.markRemoved(first.id, T1);
      repo.applyOllamaSyncDiff({
        upserts: [makeOllamaUpsert({ ollamaTag: 'qwen3:8b', installedAt: T2 })],
        removals: [],
      });

      const again = repo.getActiveByTag('qwen3:8b');

      expect(again?.id).not.toBe(first.id);
      expect(again?.installedAt).toBe(T2);
    });
  });

  describe('markAddedBySession', () => {
    function insertSession(): number {
      const result = db
        .prepare(
          `INSERT INTO chat_sessions (stage, chosen_ollama_tag, created_at, updated_at)
           VALUES ('compare', NULL, ?, ?)`,
        )
        .run(T0, T0);
      return Number(result.lastInsertRowid);
    }

    function seedTag(ollamaTag: string): number {
      repo.applyOllamaSyncDiff({
        upserts: [makeOllamaUpsert({ ollamaTag })],
        removals: [],
      });
      const found = repo.listActive().find((r) => r.ollamaTag === ollamaTag);
      if (!found) throw new Error('시드 실패');
      return found.id;
    }

    it('대소문자와 :latest를 무시하고 태그가 같은 활성 행에 세션 id를 남긴다', () => {
      const sessionId = insertSession();
      const id = seedTag('Qwen3:Latest');

      expect(repo.markAddedBySession('qwen3', sessionId)).toBe(true);

      expect(repo.getById(id)?.addedBySessionId).toBe(sessionId);
    });

    it('맞는 행이 없거나 삭제된 행이면 false를 돌려준다', () => {
      const sessionId = insertSession();
      const id = seedTag('qwen3:8b');
      repo.markRemoved(id, T1);

      expect(repo.markAddedBySession('qwen3:8b', sessionId)).toBe(false);
      expect(repo.markAddedBySession('없는:태그', sessionId)).toBe(false);
    });

    it('이미 다른 세션이 표시한 행은 덮어쓰지 않는다', () => {
      const first = insertSession();
      const second = insertSession();
      const id = seedTag('qwen3:8b');

      expect(repo.markAddedBySession('qwen3:8b', first)).toBe(true);
      expect(repo.markAddedBySession('qwen3:8b', second)).toBe(false);

      expect(repo.getById(id)?.addedBySessionId).toBe(first);
    });

    it('이후 스캔 동기화의 upsert가 표시를 지우지 않는다(db-schema 6.8)', () => {
      const sessionId = insertSession();
      const id = seedTag('qwen3:8b');
      repo.markAddedBySession('qwen3:8b', sessionId);

      // 같은 행을 갱신하는 경로(id로 UPDATE)와 ON CONFLICT 경로를 모두 지난다.
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({
            ollamaTag: 'qwen3:8b',
            digest: 'sha256:새것',
            existingId: id,
          }),
        ],
        removals: [],
      });
      repo.applyOllamaSyncDiff({
        upserts: [
          makeOllamaUpsert({ ollamaTag: 'qwen3:8b', digest: 'sha256:또새것' }),
        ],
        removals: [],
      });

      const row = repo.getById(id);
      expect(row?.digest).toBe('sha256:또새것');
      expect(row?.addedBySessionId).toBe(sessionId);
    });

    it('세션을 지우면 표시가 null이 되고 설치 기록은 남는다', () => {
      const sessionId = insertSession();
      const id = seedTag('qwen3:8b');
      repo.markAddedBySession('qwen3:8b', sessionId);

      db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId);

      expect(repo.getById(id)?.addedBySessionId).toBeNull();
    });
  });
});
