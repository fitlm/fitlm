// leaderboard:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { UpstreamError } from '../adapters/upstream-error';
import { log } from '../logger';
import {
  diffSnapshots,
  listSnapshots,
  SnapshotNotFoundError,
  type LeaderboardRepository,
} from '../services/leaderboard-service';
import type {
  IpcResult,
  LeaderboardDiffResponse,
  LeaderboardFetchResult,
  Snapshot,
} from '../../shared/ipc';
import { fail, ok } from './result';

const SnapshotIdSchema = z.union([z.number().int(), z.string().min(1)]);

// 렌더러가 인자 없이 호출하면 undefined가 온다.
export const LeaderboardDiffInputSchema = z
  .strictObject({
    from: SnapshotIdSchema.optional(),
    to: SnapshotIdSchema.optional(),
  })
  .optional()
  .transform((input) => input ?? {});

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

// collect는 LMArena에서 받아 저장하는 함수다(F2-1). DB가 없으면 null.
export function createLeaderboardHandlers(
  repo: LeaderboardRepository | null,
  collect: (() => Promise<LeaderboardFetchResult>) | null = null,
) {
  return {
    async fetch(): Promise<IpcResult<LeaderboardFetchResult>> {
      if (!collect) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await collect());
      } catch (e) {
        if (e instanceof UpstreamError) return fail(e.code, e.message);
        log.error('리더보드 스냅샷 수집 실패', e);
        return fail('INTERNAL_ERROR', '리더보드를 받아 오지 못했습니다');
      }
    },

    async listSnapshots(): Promise<IpcResult<{ items: Snapshot[] }>> {
      if (!repo) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await listSnapshots(repo));
      } catch (e) {
        log.error('리더보드 스냅샷 목록 조회 실패', e);
        return fail('INTERNAL_ERROR', '스냅샷 목록을 불러오지 못했습니다');
      }
    },

    async diff(raw: unknown): Promise<IpcResult<LeaderboardDiffResponse>> {
      const input = LeaderboardDiffInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(input.error));
      }
      if (!repo) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        return ok(await diffSnapshots(repo, input.data));
      } catch (e) {
        if (e instanceof SnapshotNotFoundError) {
          return fail('SNAPSHOT_NOT_FOUND', e.message);
        }
        log.error('리더보드 스냅샷 비교 실패', e);
        return fail('INTERNAL_ERROR', '스냅샷을 비교하지 못했습니다');
      }
    },
  };
}
