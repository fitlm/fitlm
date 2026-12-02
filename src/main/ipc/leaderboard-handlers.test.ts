import { describe, expect, it } from 'vitest';
import { UpstreamError } from '../adapters/upstream-error';
import type {
  LeaderboardEntry,
  LeaderboardRepository,
  Snapshot,
} from '../services/leaderboard-service';
import { createLeaderboardHandlers } from './leaderboard-handlers';

const S1: Snapshot = {
  id: 1,
  source: 'test',
  fetchedAt: '2026-11-01T00:00:00.000Z',
  modelCount: 1,
};
const S2: Snapshot = {
  id: 2,
  source: 'test',
  fetchedAt: '2026-12-01T00:00:00.000Z',
  modelCount: 1,
};

function repo(
  overrides: Partial<LeaderboardRepository> = {},
): LeaderboardRepository {
  const entries: Record<number, LeaderboardEntry[]> = {
    1: [{ modelId: null, model: 'm', hfRepoId: null, score: 1 }],
    2: [{ modelId: null, model: 'm', hfRepoId: null, score: 2 }],
  };
  return {
    // 저장소가 순서를 지키지 않아도 응답은 최신순이어야 한다.
    listSnapshots: async () => [S1, S2],
    getEntries: async (id) => entries[Number(id)] ?? [],
    ...overrides,
  };
}

describe('leaderboard:listSnapshots', () => {
  it('최신순 목록을 items로 감싸 돌려준다', async () => {
    const res = await createLeaderboardHandlers(repo()).listSnapshots();

    expect(res).toEqual({ ok: true, data: { items: [S2, S1] } });
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR', async () => {
    const res = await createLeaderboardHandlers(null).listSnapshots();

    expect(res).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });

  it('저장소 예외는 던지지 않고 INTERNAL_ERROR로 감싼다', async () => {
    const handlers = createLeaderboardHandlers(
      repo({
        listSnapshots: async () => {
          throw new Error('disk');
        },
      }),
    );

    await expect(handlers.listSnapshots()).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('leaderboard:diff', () => {
  it.each([[undefined], [{}]])(
    '인자 %j면 최신 두 개를 비교한다',
    async (raw) => {
      const res = await createLeaderboardHandlers(repo()).diff(raw);

      expect(res).toMatchObject({
        ok: true,
        data: {
          from: { id: 1 },
          to: { id: 2 },
          changed: [{ model: 'm', before: 1, after: 2, delta: 1 }],
        },
      });
    },
  );

  it('id를 지정할 수 있다', async () => {
    const res = await createLeaderboardHandlers(repo()).diff({
      from: 2,
      to: 1,
    });

    expect(res).toMatchObject({
      ok: true,
      data: { from: { id: 2 }, to: { id: 1 } },
    });
  });

  it.each([
    [null],
    ['1'],
    [{ from: 1.5 }],
    [{ from: '' }],
    [{ from: true }],
    [{ from: 1, extra: 1 }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    const res = await createLeaderboardHandlers(repo()).diff(raw);

    expect(res).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('검증은 DB 상태보다 먼저 한다', async () => {
    const res = await createLeaderboardHandlers(null).diff({ from: 1.5 });

    expect(res).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('없는 스냅샷이면 SNAPSHOT_NOT_FOUND', async () => {
    const res = await createLeaderboardHandlers(repo()).diff({ from: 99 });

    expect(res).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR', async () => {
    const res = await createLeaderboardHandlers(null).diff(undefined);

    expect(res).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });
});

describe('leaderboard:fetch', () => {
  it('수집 결과를 그대로 돌려준다', async () => {
    const handlers = createLeaderboardHandlers(repo(), async () => ({
      created: false,
    }));

    await expect(handlers.fetch()).resolves.toEqual({
      ok: true,
      data: { created: false },
    });
  });

  it.each([
    [
      new UpstreamError('NETWORK_UNAVAILABLE', '오프라인'),
      'NETWORK_UNAVAILABLE',
    ],
    [
      new UpstreamError('UPSTREAM_RATE_LIMITED', '한도'),
      'UPSTREAM_RATE_LIMITED',
    ],
    [new Error('형식 바뀜'), 'INTERNAL_ERROR'],
  ])('%s → %s', async (error, code) => {
    const handlers = createLeaderboardHandlers(repo(), async () => {
      throw error;
    });

    await expect(handlers.fetch()).resolves.toMatchObject({ ok: false, code });
  });

  it('DB를 열지 못했으면 INTERNAL_ERROR', async () => {
    await expect(
      createLeaderboardHandlers(null, null).fetch(),
    ).resolves.toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
  });
});
