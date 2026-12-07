import { describe, expect, it } from 'vitest';
import {
  diffEntries,
  diffSnapshots,
  latestScoresByModel,
  listSnapshots,
  entryKey,
  resolveSnapshotPair,
  SnapshotNotFoundError,
  type LeaderboardEntry,
  type LeaderboardRepository,
  type Snapshot,
} from './leaderboard-service';

function entry(
  model: string,
  score: number,
  overrides: Partial<LeaderboardEntry> = {},
): LeaderboardEntry {
  return { modelId: null, model, hfRepoId: null, score, ...overrides };
}

function snapshot(id: number, fetchedAt: string): Snapshot {
  return { id, source: 'test', fetchedAt, modelCount: 0 };
}

const S1 = snapshot(1, '2026-11-01T00:00:00.000Z');
const S2 = snapshot(2, '2026-11-15T00:00:00.000Z');
const S3 = snapshot(3, '2026-12-01T00:00:00.000Z');

describe('entryKey', () => {
  it('hfRepoId가 있으면 대소문자·공백을 무시하고 저장소 기준으로 묶는다', () => {
    expect(entryKey({ model: 'A', hfRepoId: ' Qwen/Qwen2.5-7B ' })).toBe(
      entryKey({ model: 'B', hfRepoId: 'qwen/qwen2.5-7b' }),
    );
  });

  it('hfRepoId가 없거나 빈 문자열이면 모델명을 쓴다', () => {
    expect(entryKey({ model: ' Llama ', hfRepoId: null })).toBe('name:Llama');
    expect(entryKey({ model: 'Llama', hfRepoId: '  ' })).toBe('name:Llama');
  });

  it('저장소 키와 모델명 키는 섞이지 않는다', () => {
    expect(entryKey({ model: 'org/x', hfRepoId: null })).not.toBe(
      entryKey({ model: 'x', hfRepoId: 'org/x' }),
    );
  });
});

describe('diffEntries', () => {
  it('새로 등장·사라짐·점수 변동을 구분한다', () => {
    const result = diffEntries(
      [
        entry('stay', 70, { hfRepoId: 'org/stay', modelId: 1 }),
        entry('gone', 60, { hfRepoId: 'org/gone' }),
        entry('same', 50),
      ],
      [
        entry('stay', 72.5, { hfRepoId: 'org/stay', modelId: 1 }),
        entry('new', 80, { hfRepoId: 'org/new', modelId: 9 }),
        entry('same', 50),
      ],
    );

    expect(result).toEqual({
      added: [{ modelId: 9, model: 'new', score: 80 }],
      removed: [{ modelId: null, model: 'gone', score: 60 }],
      changed: [
        { modelId: 1, model: 'stay', before: 70, after: 72.5, delta: 2.5 },
      ],
    });
  });

  it('부동소수점 오차만큼의 차이는 변동으로 보지 않는다', () => {
    const result = diffEntries([entry('m', 0.1 + 0.2)], [entry('m', 0.3)]);

    expect(result.changed).toEqual([]);
  });

  it('delta는 반올림해 오차 없이 돌려준다', () => {
    const result = diffEntries([entry('m', 0.1)], [entry('m', 0.3)]);

    expect(result.changed[0]?.delta).toBe(0.2);
  });

  it('점수가 내려가면 delta는 음수다', () => {
    const result = diffEntries([entry('m', 80)], [entry('m', 75)]);

    expect(result.changed[0]).toMatchObject({
      before: 80,
      after: 75,
      delta: -5,
    });
  });

  it('modelId는 최신(to) 쪽을 우선하고 없으면 이전 값을 쓴다', () => {
    const result = diffEntries(
      [entry('a', 1, { hfRepoId: 'o/a', modelId: 3 })],
      [entry('a', 2, { hfRepoId: 'o/a', modelId: null })],
    );

    expect(result.changed[0]?.modelId).toBe(3);
  });

  it('한 스냅샷에 같은 키가 여러 번 있으면 최고 점수만 쓴다', () => {
    const result = diffEntries(
      [entry('m', 60, { hfRepoId: 'o/m' })],
      [
        entry('m (bf16)', 61, { hfRepoId: 'o/m' }),
        entry('m (fp32)', 65, { hfRepoId: 'O/M' }),
      ],
    );

    expect(result.added).toEqual([]);
    expect(result.changed).toEqual([
      { modelId: null, model: 'm (fp32)', before: 60, after: 65, delta: 5 },
    ]);
  });

  it('목록을 점수·변동 폭 큰 순으로 정렬한다', () => {
    const result = diffEntries(
      [entry('x', 10), entry('y', 10), entry('r1', 5), entry('r2', 9)],
      [entry('x', 11), entry('y', 4), entry('a1', 1), entry('a2', 7)],
    );

    expect(result.added.map((e) => e.model)).toEqual(['a2', 'a1']);
    expect(result.removed.map((e) => e.model)).toEqual(['r2', 'r1']);
    expect(result.changed.map((e) => e.model)).toEqual(['y', 'x']);
  });

  it('양쪽이 비어 있으면 빈 결과', () => {
    expect(diffEntries([], [])).toEqual({
      added: [],
      removed: [],
      changed: [],
    });
  });

  it('점수가 유한한 수가 아니면 RangeError', () => {
    expect(() => diffEntries([entry('m', Number.NaN)], [])).toThrow(RangeError);
    expect(() =>
      diffEntries([], [entry('m', Number.POSITIVE_INFINITY)]),
    ).toThrow(RangeError);
  });
});

describe('resolveSnapshotPair', () => {
  const snapshots = [S1, S3, S2];

  it('둘 다 생략하면 최신 두 개를 비교한다', () => {
    expect(resolveSnapshotPair(snapshots, {})).toEqual({ from: S2, to: S3 });
  });

  it('to만 주면 그 직전 스냅샷과 비교한다', () => {
    expect(resolveSnapshotPair(snapshots, { to: 2 })).toEqual({
      from: S1,
      to: S2,
    });
  });

  it('from만 주면 최신 스냅샷과 비교한다', () => {
    expect(resolveSnapshotPair(snapshots, { from: 1 })).toEqual({
      from: S1,
      to: S3,
    });
  });

  it('둘 다 주면 그대로 쓴다 (순서가 거꾸로여도 허용)', () => {
    expect(resolveSnapshotPair(snapshots, { from: 3, to: 1 })).toEqual({
      from: S3,
      to: S1,
    });
  });

  it('fetchedAt이 같으면 id가 큰 쪽을 최신으로 본다', () => {
    const a = snapshot(10, '2026-12-01T00:00:00.000Z');
    const b = snapshot(9, '2026-12-01T00:00:00.000Z');

    expect(resolveSnapshotPair([b, a], {})).toEqual({ from: b, to: a });
  });

  it('없는 id면 SNAPSHOT_NOT_FOUND', () => {
    expect(() => resolveSnapshotPair(snapshots, { from: 99 })).toThrow(
      SnapshotNotFoundError,
    );
    expect(() => resolveSnapshotPair(snapshots, { to: 99 })).toThrow(
      SnapshotNotFoundError,
    );
  });

  it('숫자 id와 문자열 id를 같은 값으로 보지 않는다', () => {
    expect(() => resolveSnapshotPair(snapshots, { from: '1' })).toThrow(
      SnapshotNotFoundError,
    );
  });

  it('스냅샷이 2개 미만이면 SNAPSHOT_NOT_FOUND', () => {
    expect(() => resolveSnapshotPair([], {})).toThrow(SnapshotNotFoundError);
    expect(() => resolveSnapshotPair([S1], {})).toThrow(SnapshotNotFoundError);
  });

  it('가장 오래된 스냅샷을 to로 주면 이전 스냅샷이 없어 SNAPSHOT_NOT_FOUND', () => {
    expect(() => resolveSnapshotPair(snapshots, { to: 1 })).toThrow(
      SnapshotNotFoundError,
    );
  });
});

describe('diffSnapshots', () => {
  function fakeRepo(
    entries: Record<number, LeaderboardEntry[]>,
  ): LeaderboardRepository & { requested: unknown[] } {
    const requested: unknown[] = [];
    return {
      requested,
      listSnapshots: async () => [S1, S2, S3],
      getEntries: async (id) => {
        requested.push(id);
        return entries[Number(id)] ?? [];
      },
    };
  }

  it('저장소에서 두 스냅샷 항목을 읽어 비교 결과를 돌려준다', async () => {
    const repo = fakeRepo({
      2: [entry('m', 50)],
      3: [entry('m', 55), entry('n', 40)],
    });

    const result = await diffSnapshots(repo);

    expect(result).toEqual({
      from: { id: 2, fetchedAt: S2.fetchedAt },
      to: { id: 3, fetchedAt: S3.fetchedAt },
      added: [{ modelId: null, model: 'n', score: 40 }],
      removed: [],
      changed: [{ modelId: null, model: 'm', before: 50, after: 55, delta: 5 }],
    });
    expect(repo.requested.sort()).toEqual([2, 3]);
  });

  it('없는 스냅샷이면 항목을 읽지 않고 SNAPSHOT_NOT_FOUND', async () => {
    const repo = fakeRepo({});

    await expect(diffSnapshots(repo, { from: 42 })).rejects.toMatchObject({
      code: 'SNAPSHOT_NOT_FOUND',
    });
    expect(repo.requested).toEqual([]);
  });
});

describe('listSnapshots', () => {
  it('저장소 순서와 관계없이 최신순으로 돌려준다', async () => {
    const { items } = await listSnapshots({
      listSnapshots: async () => [S1, S3, S2],
      getEntries: async () => [],
    });

    expect(items).toEqual([S3, S2, S1]);
  });
});

describe('latestScoresByModel', () => {
  it('가장 최근 스냅샷에서 매칭된 모델의 점수만 모으고 중복은 높은 점수', async () => {
    const scores = await latestScoresByModel({
      listSnapshots: async () => [S1, S3, S2],
      getEntries: async (id) =>
        id === S3.id
          ? [
              entry('A', 1300, { modelId: 'a' }),
              entry('A dup', 1310, { modelId: 'a' }),
              entry('Unmatched', 1500),
            ]
          : [entry('Old', 9999, { modelId: 'old' })],
    });

    expect([...scores]).toEqual([['a', 1310]]);
  });

  it('스냅샷이 없으면 빈 맵', async () => {
    const scores = await latestScoresByModel({
      listSnapshots: async () => [],
      getEntries: async () => [],
    });

    expect(scores.size).toBe(0);
  });
});
