import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createLmArenaSource } from '../adapters/lmarena';
import { createLeaderboardRepository } from '../db/leaderboard-repository';
import { loadModels } from '../seed/models';
import { collectSnapshot } from '../services/leaderboard-collect';
import { IPC, type LeaderboardFetchResult } from '../../shared/ipc';
import { createLeaderboardHandlers } from './leaderboard-handlers';

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function registerLeaderboardIpc(db: DatabaseSync | null) {
  const repo = db ? createLeaderboardRepository(db) : null;
  const source = createLmArenaSource();

  // "새로 받기"를 연달아 눌러도 요청은 한 번만 나가고 같은 결과를 함께 받는다.
  let inflight: Promise<LeaderboardFetchResult> | null = null;
  const collect = repo
    ? () => {
        inflight ??= collectSnapshot({
          source,
          catalog: loadModels(),
          writer: repo,
        }).finally(() => {
          inflight = null;
        });
        return inflight;
      }
    : null;

  const handlers = createLeaderboardHandlers(repo, collect);
  ipcMain.handle(IPC.leaderboard.fetch, () => handlers.fetch());
  ipcMain.handle(IPC.leaderboard.listSnapshots, () => handlers.listSnapshots());
  ipcMain.handle(IPC.leaderboard.diff, (_event, raw: unknown) =>
    handlers.diff(raw),
  );
}
