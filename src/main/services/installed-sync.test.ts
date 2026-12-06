import { describe, expect, it } from 'vitest';
import {
  computeInstalledSyncDiff,
  extractModelDisplayName,
  normalizeOllamaTag,
  type CatalogVariantRef,
  type ExistingInstalledRecord,
  type InstalledSyncDiff,
  type OllamaTagsResponse,
} from './installed-sync';

const NOW_ISO = '2026-12-02T09:00:00.000Z';

describe('normalizeOllamaTag', () => {
  it('공백 제거·소문자화를 수행하고 태그가 없으면 :latest를 부착한다', () => {
    expect(normalizeOllamaTag('  Llama3.1  ')).toBe('llama3.1:latest');
    expect(normalizeOllamaTag(' Qwen2.5:7B ')).toBe('qwen2.5:7b');
  });

  it('포트가 포함된 사설 레지스트리 경로에서 포트를 태그로 오판하지 않는다', () => {
    expect(normalizeOllamaTag('localhost:5000/org/model')).toBe(
      'localhost:5000/org/model:latest',
    );
    expect(normalizeOllamaTag('LOCALHOST:5000/Org/Model:Q4_K_M')).toBe(
      'localhost:5000/org/model:q4_k_m',
    );
  });

  it('빈 문자열·공백·내부 공백·끝 슬래시·빈 모델명·빈 태그 등 비정상 형식은 RangeError를 던진다', () => {
    expect(() => normalizeOllamaTag('')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('   \t\n ')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('llama 3:8b')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('org/\tmodel')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('org/')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('localhost:5000/org/')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('llama3:')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('localhost:5000/org/model:')).toThrow(
      RangeError,
    );
    expect(() => normalizeOllamaTag(':latest')).toThrow(RangeError);
    expect(() => normalizeOllamaTag('org/:7b')).toThrow(RangeError);
  });
});

describe('extractModelDisplayName', () => {
  it('마지막 슬래시 뒤의 :tag만 제거해 표시 이름을 반환한다', () => {
    expect(extractModelDisplayName('qwen2.5:7b')).toBe('qwen2.5');
    expect(extractModelDisplayName('llama3.1:latest')).toBe('llama3.1');
    expect(extractModelDisplayName('localhost:5000/org/model:latest')).toBe(
      'localhost:5000/org/model',
    );
    expect(extractModelDisplayName('localhost:5000/org/model')).toBe(
      'localhost:5000/org/model',
    );
  });

  it('빈 문자열이면 RangeError를 던진다', () => {
    expect(() => extractModelDisplayName('   ')).toThrow(RangeError);
  });
});

describe('computeInstalledSyncDiff', () => {
  it('nowIso가 공백이면 RangeError를 던진다', () => {
    const tagsResponse: OllamaTagsResponse = { models: [] };
    expect(() =>
      computeInstalledSyncDiff({
        tagsResponse,
        catalogVariants: [],
        existingRecords: [],
        nowIso: '   ',
      }),
    ).toThrow(RangeError);
  });

  it('기준 데이터 매칭·미매칭을 구분하고 quantization은 실제 Ollama 응답 우선, 없으면 카탈로그 폴백을 적용한다', () => {
    const catalogVariants: CatalogVariantRef<number>[] = [
      {
        modelId: 10,
        model: 'Qwen 2.5 7B',
        ollamaTag: 'qwen2.5:7b',
        quantization: 'Q4_K_M',
      },
      {
        modelId: 11,
        model: 'Llama 3.1 8B',
        ollamaTag: 'llama3.1:8b',
        quantization: 'Q4_K_M',
      },
    ];

    const tagsResponse: OllamaTagsResponse = {
      models: [
        {
          name: '  Qwen2.5:7B ',
          size: 4_700_000_000,
          digest: ' sha256:aaa111 ',
          details: { quantization_level: 'Q4_0' },
        },
        {
          name: 'llama3.1:8b',
          size: 4_900_000_000,
          digest: 'sha256:bbb222',
          details: { quantization_level: '   ' },
        },
        {
          name: 'localhost:5000/org/custom-agent',
          size: 2_000_000_000,
          digest: '   ',
          details: { quantization_level: ' Q8_0 ' },
        },
      ],
    };

    const diff = computeInstalledSyncDiff({
      tagsResponse,
      catalogVariants,
      existingRecords: [],
      nowIso: NOW_ISO,
    });

    expect(diff).toEqual({
      upserts: [
        {
          modelId: 10,
          model: 'Qwen 2.5 7B',
          // 원문 대소문자를 보존하고 앞뒤 공백만 제거한다.
          ollamaTag: 'Qwen2.5:7B',
          quantization: 'Q4_0',
          revisionSha: null,
          digest: 'sha256:aaa111',
          installedAt: NOW_ISO,
          source: 'ollama',
          sizeBytes: 4_700_000_000,
          filePath: null,
          removedAt: null,
        },
        {
          modelId: 11,
          model: 'Llama 3.1 8B',
          ollamaTag: 'llama3.1:8b',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:bbb222',
          installedAt: NOW_ISO,
          source: 'ollama',
          sizeBytes: 4_900_000_000,
          filePath: null,
          removedAt: null,
        },
        {
          modelId: null,
          model: 'localhost:5000/org/custom-agent',
          // `:latest`도 Ollama가 주지 않았으면 붙이지 않는다.
          ollamaTag: 'localhost:5000/org/custom-agent',
          quantization: 'Q8_0',
          revisionSha: null,
          digest: null,
          installedAt: NOW_ISO,
          source: 'ollama',
          sizeBytes: 2_000_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      removals: [],
      unchangedCount: 0,
      skippedInvalidCount: 0,
    });
  });

  it("source: 'hf' 수동 등록 레코드는 upsert와 removal 대상에서 완전히 제외한다", () => {
    const existingRecords: ExistingInstalledRecord<number, number>[] = [
      {
        id: 1,
        modelId: 10,
        model: 'Qwen 2.5 7B',
        ollamaTag: null,
        quantization: 'Q4_K_M',
        revisionSha: 'hf-commit-1',
        digest: null,
        installedAt: '2026-11-01T00:00:00.000Z',
        source: 'hf',
        sizeBytes: 4_500_000_000,
        filePath: '/models/qwen2.5-7b-q4_k_m.gguf',
        removedAt: null,
      },
      {
        id: 2,
        modelId: null,
        model: 'manual-hf-with-tag',
        ollamaTag: 'qwen2.5:7b',
        quantization: 'Q4_K_M',
        revisionSha: 'hf-commit-2',
        digest: null,
        installedAt: '2026-11-02T00:00:00.000Z',
        source: 'hf',
        sizeBytes: 4_500_000_000,
        filePath: '/models/manual.gguf',
        removedAt: null,
      },
    ];

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'qwen2.5:7b',
            size: 4_700_000_000,
            digest: 'sha256:ollama',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [
        {
          modelId: 10,
          model: 'Qwen 2.5 7B',
          ollamaTag: 'qwen2.5:7b',
          quantization: 'Q4_K_M',
        },
      ],
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff.removals).toEqual([]);
    expect(diff.unchangedCount).toBe(0);
    expect(diff.upserts).toEqual([
      {
        modelId: 10,
        model: 'Qwen 2.5 7B',
        ollamaTag: 'qwen2.5:7b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:ollama',
        installedAt: NOW_ISO,
        source: 'ollama',
        sizeBytes: 4_700_000_000,
        filePath: null,
        removedAt: null,
      },
    ]);
  });

  it('사라진 활성 ollama 모델은 removedAt을 마킹하고 이미 삭제된 모델은 중복 마킹하지 않는다', () => {
    const existingRecords: ExistingInstalledRecord<number, number>[] = [
      {
        id: 101,
        modelId: 1,
        model: 'Llama 3.1 8B',
        ollamaTag: 'llama3.1:8b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:old',
        installedAt: '2026-11-10T00:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_900_000_000,
        filePath: null,
        removedAt: null,
      },
      {
        id: 102,
        modelId: 2,
        model: 'Mistral 7B',
        ollamaTag: 'mistral:7b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:gone',
        installedAt: '2026-10-01T00:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_100_000_000,
        filePath: null,
        removedAt: '2026-11-20T00:00:00.000Z',
      },
    ];

    const diff = computeInstalledSyncDiff({
      tagsResponse: { models: [] },
      catalogVariants: [],
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff).toEqual({
      upserts: [],
      removals: [
        {
          id: 101,
          ollamaTag: 'llama3.1:8b',
          removedAt: NOW_ISO,
        },
      ],
      unchangedCount: 0,
      skippedInvalidCount: 0,
    });
  });

  it('이전에 삭제된 모델 재설치 시 removedAt을 해제(null)하고 installedAt을 갱신한다', () => {
    const existingRecords: ExistingInstalledRecord<number, number>[] = [
      {
        id: 55,
        modelId: 5,
        model: 'Gemma 2 9B',
        ollamaTag: 'gemma2:9b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:prev',
        installedAt: '2026-10-01T00:00:00.000Z',
        source: 'ollama',
        sizeBytes: 5_400_000_000,
        filePath: null,
        removedAt: '2026-11-01T00:00:00.000Z',
      },
    ];

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'gemma2:9b',
            size: 5_400_000_000,
            digest: 'sha256:prev',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [
        {
          modelId: 5,
          model: 'Gemma 2 9B',
          ollamaTag: 'gemma2:9b',
          quantization: 'Q4_K_M',
        },
      ],
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff).toEqual({
      upserts: [
        {
          modelId: 5,
          model: 'Gemma 2 9B',
          ollamaTag: 'gemma2:9b',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:prev',
          installedAt: NOW_ISO,
          source: 'ollama',
          sizeBytes: 5_400_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      removals: [],
      unchangedCount: 0,
      skippedInvalidCount: 0,
    });
  });

  it('변경 없는 활성 레코드는 unchangedCount로 집계하고, 메타 변경 시 기존 installedAt을 보존해 upsert한다', () => {
    const existingRecords: ExistingInstalledRecord<number, number>[] = [
      {
        id: 1,
        modelId: 10,
        model: 'Qwen 2.5 7B',
        ollamaTag: 'qwen2.5:7b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:same',
        installedAt: '2026-11-15T12:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_700_000_000,
        filePath: null,
        removedAt: null,
      },
      {
        id: 2,
        modelId: 20,
        model: 'Llama 3.1 8B',
        ollamaTag: 'llama3.1:8b',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:old-digest',
        installedAt: '2026-11-16T12:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_900_000_000,
        filePath: null,
        removedAt: null,
      },
    ];

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'qwen2.5:7b',
            size: 4_700_000_000,
            digest: 'sha256:same',
            details: { quantization_level: 'Q4_K_M' },
          },
          {
            name: 'llama3.1:8b',
            size: 4_950_000_000,
            digest: 'sha256:new-digest',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [
        {
          modelId: 10,
          model: 'Qwen 2.5 7B',
          ollamaTag: 'qwen2.5:7b',
          quantization: 'Q4_K_M',
        },
        {
          modelId: 20,
          model: 'Llama 3.1 8B',
          ollamaTag: 'llama3.1:8b',
          quantization: 'Q4_K_M',
        },
      ],
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff).toEqual({
      upserts: [
        {
          existingId: 2,
          modelId: 20,
          model: 'Llama 3.1 8B',
          ollamaTag: 'llama3.1:8b',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:new-digest',
          installedAt: '2026-11-16T12:00:00.000Z',
          source: 'ollama',
          sizeBytes: 4_950_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      removals: [],
      unchangedCount: 1,
      skippedInvalidCount: 0,
    });
  });

  it('기존 활성 레코드와 대소문자만 다른 태그는 새 행이 아니라 기존 id를 가진 upsert로 원문 태그를 갱신한다', () => {
    const existingRecords: ExistingInstalledRecord<number, number>[] = [
      {
        id: 1,
        modelId: 10,
        model: 'Qwen 2.5 7B',
        ollamaTag: 'Qwen2.5:7B',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:same',
        installedAt: '2026-11-15T12:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_700_000_000,
        filePath: null,
        removedAt: null,
      },
    ];

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'qwen2.5:7b',
            size: 4_700_000_000,
            digest: 'sha256:same',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [
        {
          modelId: 10,
          model: 'Qwen 2.5 7B',
          ollamaTag: 'qwen2.5:7b',
          quantization: 'Q4_K_M',
        },
      ],
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff).toEqual({
      upserts: [
        {
          existingId: 1,
          modelId: 10,
          model: 'Qwen 2.5 7B',
          ollamaTag: 'qwen2.5:7b',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:same',
          installedAt: '2026-11-15T12:00:00.000Z',
          source: 'ollama',
          sizeBytes: 4_700_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      removals: [],
      unchangedCount: 0,
      skippedInvalidCount: 0,
    });
  });

  it('빈 이름·비정상 태그·비정상 size 항목을 크래시 없이 스킵해 skippedInvalidCount에 합산하고 중복을 제거한다', () => {
    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          { name: '   ', size: 1000, digest: 'sha256:1' },
          { name: 'llama3:', size: 1000, digest: 'sha256:bad-tag-1' },
          { name: ':latest', size: 1000, digest: 'sha256:bad-tag-2' },
          { name: 'org/:7b', size: 1000, digest: 'sha256:bad-tag-3' },
          { name: 'org/', size: 1000, digest: 'sha256:bad-tag-4' },
          { name: 'bad tag:latest', size: 1000, digest: 'sha256:bad-tag-5' },
          { name: 'zero:latest', size: 0, digest: 'sha256:2' },
          { name: 'negative:latest', size: -50, digest: 'sha256:3' },
          { name: 'float:latest', size: 1024.5, digest: 'sha256:4' },
          { name: 'nan:latest', size: Number.NaN, digest: 'sha256:5' },
          {
            name: 'unsafe:latest',
            size: Number.MAX_SAFE_INTEGER + 1,
            digest: 'sha256:6',
          },
          { name: 'Llama3.1', size: 4_000_000_000, digest: 'sha256:first' },
          {
            name: 'llama3.1:latest',
            size: 4_100_000_000,
            digest: 'sha256:dup',
          },
        ],
      },
      catalogVariants: [
        {
          modelId: 999,
          model: 'Broken Catalog',
          ollamaTag: 'broken:',
        },
      ],
      existingRecords: [
        {
          id: 500,
          modelId: null,
          model: 'Broken Existing',
          ollamaTag: 'org/',
          quantization: null,
          revisionSha: null,
          digest: null,
          installedAt: '2026-11-01T00:00:00.000Z',
          source: 'ollama',
          sizeBytes: 1_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      nowIso: NOW_ISO,
    });

    expect(diff.skippedInvalidCount).toBe(11);
    expect(diff.removals).toEqual([
      {
        id: 500,
        ollamaTag: 'org/',
        removedAt: NOW_ISO,
      },
    ]);
    expect(diff.upserts).toEqual([
      {
        modelId: null,
        model: 'Llama3.1',
        ollamaTag: 'Llama3.1',
        quantization: null,
        revisionSha: null,
        digest: 'sha256:first',
        installedAt: NOW_ISO,
        source: 'ollama',
        sizeBytes: 4_000_000_000,
        filePath: null,
        removedAt: null,
      },
    ]);
  });

  it('기본 제네릭(installedId=number, modelId=string slug)에서 ollamaTag: null 무시와 digest 단독 변경 감지를 처리한다', () => {
    const catalogVariants: CatalogVariantRef[] = [
      {
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        ollamaTag: null,
        quantization: 'Q8_0',
      },
      {
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        ollamaTag: 'qwen2.5:7b-instruct-q4_K_M',
        quantization: 'Q4_K_M',
      },
    ];

    const existingRecords: ExistingInstalledRecord[] = [
      {
        id: 1,
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        ollamaTag: 'qwen2.5:7b-instruct-q4_k_m',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:old-digest',
        installedAt: '2026-11-20T00:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_683_073_536,
        filePath: null,
        removedAt: null,
      },
    ];

    const diff: InstalledSyncDiff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'qwen2.5:7b-instruct-q4_K_M',
            size: 4_683_073_536,
            digest: 'sha256:new-digest',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants,
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff.removals).toEqual([]);
    expect(diff.unchangedCount).toBe(0);
    expect(diff.upserts).toEqual([
      {
        existingId: 1,
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen2.5 7B Instruct',
        ollamaTag: 'qwen2.5:7b-instruct-q4_K_M',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:new-digest',
        installedAt: '2026-11-20T00:00:00.000Z',
        source: 'ollama',
        sizeBytes: 4_683_073_536,
        filePath: null,
        removedAt: null,
      },
    ]);
  });

  it('기존 행이 `:latest` 없는 태그여도 Ollama의 `:latest` 태그를 같은 모델로 보고 기존 id로 갱신한다', () => {
    const existingRecords: ExistingInstalledRecord<number, number>[] = [
      {
        id: 3,
        modelId: null,
        model: 'llama3.2',
        ollamaTag: 'llama3.2',
        quantization: 'Q4_K_M',
        revisionSha: null,
        digest: 'sha256:same',
        installedAt: '2026-11-15T12:00:00.000Z',
        source: 'ollama',
        sizeBytes: 2_000_000_000,
        filePath: null,
        removedAt: null,
      },
    ];

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'Llama3.2:latest',
            size: 2_000_000_000,
            digest: 'sha256:same',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [],
      existingRecords,
      nowIso: NOW_ISO,
    });

    expect(diff.removals).toEqual([]);
    expect(diff.upserts).toHaveLength(1);
    expect(diff.upserts[0]).toMatchObject({
      existingId: 3,
      ollamaTag: 'Llama3.2:latest',
      installedAt: '2026-11-15T12:00:00.000Z',
    });
  });

  it('원문 태그가 같고 다른 값도 같으면 unchangedCount로만 집계하고 upsert하지 않는다', () => {
    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'Qwen3:0.6B',
            size: 522_000_000,
            digest: 'sha256:q3',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [],
      existingRecords: [
        {
          id: 1,
          modelId: null,
          model: 'Qwen3',
          ollamaTag: 'Qwen3:0.6B',
          quantization: 'Q4_K_M',
          revisionSha: null,
          digest: 'sha256:q3',
          installedAt: '2026-11-15T12:00:00.000Z',
          source: 'ollama',
          sizeBytes: 522_000_000,
          filePath: null,
          removedAt: null,
        },
      ],
      nowIso: NOW_ISO,
    });

    expect(diff).toEqual({
      upserts: [],
      removals: [],
      unchangedCount: 1,
      skippedInvalidCount: 0,
    });
  });

  it('같은 정규화 키의 활성 행이 둘이면 원문이 일치하는 행을 남기고 나머지는 삭제 마킹한다', () => {
    const base = {
      modelId: null,
      model: 'qwen2.5',
      quantization: 'Q4_K_M',
      revisionSha: null,
      digest: 'sha256:same',
      source: 'ollama' as const,
      sizeBytes: 4_700_000_000,
      filePath: null,
      removedAt: null,
    };

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'qwen2.5:7b',
            size: 4_700_000_000,
            digest: 'sha256:same',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [],
      existingRecords: [
        {
          ...base,
          id: 1,
          ollamaTag: 'Qwen2.5:7B',
          installedAt: '2026-11-01T00:00:00.000Z',
        },
        {
          ...base,
          id: 2,
          ollamaTag: 'qwen2.5:7b',
          installedAt: '2026-11-02T00:00:00.000Z',
        },
      ],
      nowIso: NOW_ISO,
    });

    expect(diff.upserts).toEqual([]);
    expect(diff.unchangedCount).toBe(1);
    expect(diff.removals).toEqual([
      { id: 1, ollamaTag: 'Qwen2.5:7B', removedAt: NOW_ISO },
    ]);
  });

  it('중복 활성 행 중 원문이 일치하는 행이 없으면 가장 먼저 설치된 행을 새 원문으로 갱신하고 나머지를 삭제 마킹한다', () => {
    const base = {
      modelId: null,
      model: 'qwen2.5',
      quantization: 'Q4_K_M',
      revisionSha: null,
      digest: 'sha256:same',
      source: 'ollama' as const,
      sizeBytes: 4_700_000_000,
      filePath: null,
      removedAt: null,
    };

    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [
          {
            name: 'qwen2.5:7b',
            size: 4_700_000_000,
            digest: 'sha256:same',
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      },
      catalogVariants: [],
      existingRecords: [
        {
          ...base,
          id: 9,
          ollamaTag: 'QWEN2.5:7b',
          installedAt: '2026-11-05T00:00:00.000Z',
        },
        {
          ...base,
          id: 4,
          ollamaTag: 'Qwen2.5:7B',
          installedAt: '2026-11-03T00:00:00.000Z',
        },
      ],
      nowIso: NOW_ISO,
    });

    expect(diff.upserts).toHaveLength(1);
    expect(diff.upserts[0]).toMatchObject({
      existingId: 4,
      ollamaTag: 'qwen2.5:7b',
      installedAt: '2026-11-03T00:00:00.000Z',
    });
    expect(diff.removals).toEqual([
      { id: 9, ollamaTag: 'QWEN2.5:7b', removedAt: NOW_ISO },
    ]);
    expect(diff.unchangedCount).toBe(0);
  });

  it('문자열 및 정수 제네릭 ID 타입(TId, TModelId)을 손실 없이 보존한다', () => {
    const stringDiff: InstalledSyncDiff<string, string> =
      computeInstalledSyncDiff<string, string>({
        tagsResponse: {
          models: [
            {
              name: 'qwen2.5:7b',
              size: 4_700_000_000,
              digest: 'sha256:qwen',
            },
          ],
        },
        catalogVariants: [
          {
            modelId: 'model-uuid-001',
            model: 'Qwen 2.5 7B',
            ollamaTag: 'qwen2.5:7b',
            quantization: 'Q4_K_M',
          },
        ],
        existingRecords: [
          {
            id: 'installed-uuid-002',
            modelId: 'model-uuid-999',
            model: 'Old Model',
            ollamaTag: 'old:latest',
            quantization: 'Q4_K_M',
            revisionSha: null,
            digest: 'sha256:old',
            installedAt: '2026-11-01T00:00:00.000Z',
            source: 'ollama',
            sizeBytes: 1_000_000_000,
            filePath: null,
            removedAt: null,
          },
        ],
        nowIso: NOW_ISO,
      });

    expect(stringDiff.upserts[0]?.modelId).toBe('model-uuid-001');
    expect(stringDiff.removals[0]?.id).toBe('installed-uuid-002');

    const numericDiff: InstalledSyncDiff<number, number> =
      computeInstalledSyncDiff<number, number>({
        tagsResponse: {
          models: [
            {
              name: 'qwen2.5:7b',
              size: 4_700_000_000,
              digest: 'sha256:qwen',
            },
          ],
        },
        catalogVariants: [
          {
            modelId: 42,
            model: 'Qwen 2.5 7B',
            ollamaTag: 'qwen2.5:7b',
            quantization: 'Q4_K_M',
          },
        ],
        existingRecords: [
          {
            id: 7,
            modelId: 99,
            model: 'Old Model',
            ollamaTag: 'old:latest',
            quantization: 'Q4_K_M',
            revisionSha: null,
            digest: 'sha256:old',
            installedAt: '2026-11-01T00:00:00.000Z',
            source: 'ollama',
            sizeBytes: 1_000_000_000,
            filePath: null,
            removedAt: null,
          },
        ],
        nowIso: NOW_ISO,
      });

    expect(numericDiff.upserts[0]?.modelId).toBe(42);
    expect(numericDiff.removals[0]?.id).toBe(7);
  });

  it('카탈로그에 없는 모델의 표시 이름은 원문 태그의 대소문자를 유지한다', () => {
    const diff = computeInstalledSyncDiff({
      tagsResponse: {
        models: [{ name: 'Qwen3:0.6B', size: 500_000_000, digest: 'sha256:q' }],
      },
      catalogVariants: [],
      existingRecords: [],
      nowIso: '2026-12-06T00:00:00.000Z',
    });
    expect(diff.upserts[0]?.model).toBe('Qwen3');
    expect(diff.upserts[0]?.ollamaTag).toBe('Qwen3:0.6B');
  });
});
