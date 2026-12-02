import type { DatabaseSync } from 'node:sqlite';
import { ipcMain } from 'electron';
import { createLeaderboardRepository } from '../db/leaderboard-repository';
import { IPC } from '../../shared/ipc';
import { createLeaderboardHandlers } from './leaderboard-handlers';

// user.db를 열지 못했으면 db가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function registerLeaderboardIpc(db: DatabaseSync | null) {
  const handlers = createLeaderboardHandlers(
    db ? createLeaderboardRepository(db) : null,
  );
  ipcMain.handle(IPC.leaderboard.listSnapshots, () => handlers.listSnapshots());
  ipcMain.handle(IPC.leaderboard.diff, (_event, raw: unknown) =>
    handlers.diff(raw),
  );
}
