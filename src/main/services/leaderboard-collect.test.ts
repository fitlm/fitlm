import { describe, expect, it } from 'vitest';
import type {
  LeaderboardRawEntry,
  LeaderboardSource,
} from '../adapters/leaderboard-source';
import {
  collectSnapshot,
  contentHash,
  createModelMatcher,
  LeaderboardEmptyError,
  type ModelCatalogEntry,
  type SnapshotWriter,
} from './leaderboard-collect';

const CATALOG: ModelCatalogEntry[] = [
  {
    id: 'gemma-3-12b-it',
    hfRepoId: 'google/gemma-3-12b-it',
    arenaNames: ['Gemma 3 12B IT'],
  },
  { id: 'qwen3.5-27b', hfRepoId: null, arenaNames: ['Qwen3.5-27B'] },
];

function source(entries: LeaderboardRawEntry[]): LeaderboardSource {
  return { id: 'test-source', fetchEntries: async () => entries };
}

function writer(latest: string | null = null) {
  const saved: Parameters<SnapshotWriter['saveSnapshot']>[0][] = [];
  const w: SnapshotWriter = {
    latestContentHash: () => latest,
    saveSnapshot: (input) => {
      saved.push(input);
      return {
        id: 1,
        source: input.source,
        fetchedAt: input.fetchedAt,
        modelCount: input.entries.length,
      };
    },
  };
  return { w, saved };
}

const RAW: LeaderboardRawEntry[] = [
  { model: 'Gemma 3 12B IT', hfRepoId: null, score: 1334.4 },
  { model: 'qwen3.5-27b', hfRepoId: null, score: 1409 },
  { model: 'Unknown 7B', hfRepoId: null, score: 1200 },
];

describe('createModelMatcher', () => {
  const match = createModelMatcher(CATALOG);

  it('hfRepoId가 있으면 저장소로 매칭한다 (대소문자 무시)', () => {
    expect(
      match({ model: 'other', hfRepoId: 'Google/Gemma-3-12B-IT', score: 1 }),
    ).toBe('gemma-3-12b-it');
  });

  it('없으면 리더보드 표시 이름으로 매칭한다 (대소문자·공백 무시)', () => {
    expect(
      match({ model: '  gemma 3   12b it ', hfRepoId: null, score: 1 }),
    ).toBe('gemma-3-12b-it');
    expect(match({ model: 'QWEN3.5-27B', hfRepoId: null, score: 1 })).toBe(
      'qwen3.5-27b',
    );
  });

  it('기준 데이터에 없으면 null', () => {
    expect(match({ model: 'Unknown 7B', hfRepoId: null, score: 1 })).toBeNull();
    expect(
      match({ model: 'Unknown', hfRepoId: 'org/unknown', score: 1 }),
    ).toBeNull();
  });
});

describe('contentHash', () => {
  it('순서가 달라도 내용이 같으면 같은 해시', () => {
    expect(contentHash(RAW)).toBe(contentHash([...RAW].reverse()));
  });

  it('점수나 모델이 바뀌면 다른 해시', () => {
    const changed = RAW.map((e, i) => (i === 0 ? { ...e, score: 1335 } : e));
    expect(contentHash(changed)).not.toBe(contentHash(RAW));
    expect(contentHash(RAW.slice(1))).not.toBe(contentHash(RAW));
  });
});

describe('collectSnapshot', () => {
  const now = () => new Date('2026-12-03T09:00:00.000Z');

  it('받은 항목을 매칭해 새 스냅샷으로 저장한다', async () => {
    const { w, saved } = writer();

    const result = await collectSnapshot({
      source: source(RAW),
      catalog: CATALOG,
      writer: w,
      now,
    });

    expect(result).toEqual({
      id: 1,
      source: 'test-source',
      fetchedAt: '2026-12-03T09:00:00.000Z',
      modelCount: 3,
    });
    expect(saved[0]?.contentHash).toBe(contentHash(RAW));
    expect(saved[0]?.entries.map((e) => e.modelId)).toEqual([
      'gemma-3-12b-it',
      'qwen3.5-27b',
      null,
    ]);
  });

  it('직전 스냅샷과 내용이 같으면 만들지 않는다', async () => {
    const { w, saved } = writer(contentHash(RAW));

    await expect(
      collectSnapshot({ source: source(RAW), catalog: CATALOG, writer: w }),
    ).resolves.toEqual({ created: false });
    expect(saved).toEqual([]);
  });

  it('이름이 빈 항목과 점수가 유한하지 않은 항목은 버린다', async () => {
    const { w, saved } = writer();

    await collectSnapshot({
      source: source([
        ...RAW,
        { model: '  ', hfRepoId: null, score: 1 },
        { model: 'NaN', hfRepoId: null, score: Number.NaN },
      ]),
      catalog: CATALOG,
      writer: w,
    });

    expect(saved[0]?.entries).toHaveLength(3);
  });

  it('출처가 빈 목록을 주면 "모두 사라짐"으로 기록하지 않고 실패한다', async () => {
    const { w, saved } = writer();

    await expect(
      collectSnapshot({ source: source([]), catalog: CATALOG, writer: w }),
    ).rejects.toBeInstanceOf(LeaderboardEmptyError);
    expect(saved).toEqual([]);
  });
});
