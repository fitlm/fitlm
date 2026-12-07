import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { diffSnapshots } from '../services/leaderboard-service';
import { IN_MEMORY, openUserDb } from './connection';
import { createLeaderboardRepository } from './leaderboard-repository';

describe('createLeaderboardRepository', () => {
  let db: DatabaseSync;

  function snapshot(fetchedAt: string, count = 0): number {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO leaderboard_snapshots (source, fetched_at, content_hash, model_count)
         VALUES ('test', ?, 'h', ?)`,
      )
      .run(fetchedAt, count);
    return Number(lastInsertRowid);
  }

  function entry(
    snapshotId: number,
    name: string,
    score: number,
    hfRepoId: string | null = null,
    modelId: string | null = null,
  ) {
    db.prepare(
      `INSERT INTO leaderboard_entries (snapshot_id, model_id, model_name, hf_repo_id, score)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(snapshotId, modelId, name, hfRepoId, score);
  }

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
  });

  it('스냅샷을 최신순으로, 같은 시각이면 id 큰 순으로 돌려준다', async () => {
    const a = snapshot('2026-11-01T00:00:00.000Z', 3);
    const b = snapshot('2026-12-01T00:00:00.000Z');
    const c = snapshot('2026-12-01T00:00:00.000Z');

    const list = await createLeaderboardRepository(db).listSnapshots();

    expect(list.map((s) => s.id)).toEqual([c, b, a]);
    expect(list[2]).toEqual({
      id: a,
      source: 'test',
      fetchedAt: '2026-11-01T00:00:00.000Z',
      modelCount: 3,
    });
  });

  it('스냅샷 항목을 camelCase로 바꾸고 null을 유지한다', async () => {
    const id = snapshot('2026-12-01T00:00:00.000Z');
    entry(id, 'Qwen', 71.5, 'Qwen/Qwen2.5-7B', 'qwen2.5-7b-instruct');
    entry(id, 'Unknown', 40);

    const entries = await createLeaderboardRepository(db).getEntries(id);

    expect(entries).toEqual([
      {
        modelId: 'qwen2.5-7b-instruct',
        model: 'Qwen',
        hfRepoId: 'Qwen/Qwen2.5-7B',
        score: 71.5,
      },
      { modelId: null, model: 'Unknown', hfRepoId: null, score: 40 },
    ]);
  });

  it('없거나 문자열인 스냅샷 id는 빈 목록', async () => {
    const repo = createLeaderboardRepository(db);

    await expect(repo.getEntries(999)).resolves.toEqual([]);
    await expect(repo.getEntries('1')).resolves.toEqual([]);
  });

  it('diffSnapshots와 함께 실제 DB에서 최신 두 스냅샷을 비교한다', async () => {
    const older = snapshot('2026-11-01T00:00:00.000Z');
    entry(older, 'A', 60, 'org/a');
    entry(older, 'Gone', 50, 'org/gone');
    const newer = snapshot('2026-12-01T00:00:00.000Z');
    entry(newer, 'A', 63.5, 'org/a');
    entry(newer, 'New', 70, 'org/new');

    const diff = await diffSnapshots(createLeaderboardRepository(db));

    expect(diff).toEqual({
      from: { id: older, fetchedAt: '2026-11-01T00:00:00.000Z' },
      to: { id: newer, fetchedAt: '2026-12-01T00:00:00.000Z' },
      added: [{ modelId: null, model: 'New', score: 70 }],
      removed: [{ modelId: null, model: 'Gone', score: 50 }],
      changed: [
        { modelId: null, model: 'A', before: 60, after: 63.5, delta: 3.5 },
      ],
    });
  });
});

describe('createLeaderboardRepository 쓰기 (F2-1)', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
  });

  const entries = [
    {
      modelId: 'gemma-3-12b-it',
      model: 'Gemma 3 12B IT',
      hfRepoId: null,
      score: 1334.4,
    },
    { modelId: null, model: 'Unknown', hfRepoId: 'org/unknown', score: 1200 },
  ];

  it('스냅샷과 항목을 저장하고 목록·항목 조회로 다시 읽을 수 있다', async () => {
    const repo = createLeaderboardRepository(db);

    const snapshot = repo.saveSnapshot({
      source: 'lmarena-text-overall',
      fetchedAt: '2026-12-03T09:00:00.000Z',
      contentHash: 'h1',
      entries,
    });

    expect(snapshot).toEqual({
      id: 1,
      source: 'lmarena-text-overall',
      fetchedAt: '2026-12-03T09:00:00.000Z',
      modelCount: 2,
    });
    await expect(repo.listSnapshots()).resolves.toEqual([snapshot]);
    await expect(repo.getEntries(1)).resolves.toEqual(entries);
  });

  it('출처별로 가장 최근 스냅샷의 해시를 돌려준다', () => {
    const repo = createLeaderboardRepository(db);
    const save = (source: string, fetchedAt: string, contentHash: string) =>
      repo.saveSnapshot({ source, fetchedAt, contentHash, entries });

    expect(repo.latestContentHash('a')).toBeNull();
    save('a', '2026-12-01T00:00:00.000Z', 'old');
    save('a', '2026-12-02T00:00:00.000Z', 'new');
    save('b', '2026-12-03T00:00:00.000Z', 'other');

    expect(repo.latestContentHash('a')).toBe('new');
    expect(repo.latestContentHash('b')).toBe('other');
  });

  it('항목 저장 중 실패하면 스냅샷도 남기지 않는다', async () => {
    const repo = createLeaderboardRepository(db);

    expect(() =>
      repo.saveSnapshot({
        source: 'a',
        fetchedAt: '2026-12-03T00:00:00.000Z',
        contentHash: 'h',
        // SQLite는 NaN을 NULL로 저장하므로 score NOT NULL 제약으로 두 번째 항목에서 실패한다.
        entries: [entries[0]!, { ...entries[1]!, score: Number.NaN }],
      }),
    ).toThrow();
    await expect(repo.listSnapshots()).resolves.toEqual([]);
  });
});
