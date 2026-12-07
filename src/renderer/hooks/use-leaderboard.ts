import { useEffect, useState } from 'react';
import type {
  EntityId,
  LeaderboardDiffResponse,
  Snapshot,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 리더보드 새로 받기(F2-1) · 스냅샷 목록(F2-2) · 두 스냅샷 비교(F2-3)
export function useLeaderboard() {
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [diff, setDiff] = useState<LeaderboardDiffResponse | null>(null);
  const [fetching, setFetching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 비교할 스냅샷을 생략하면 최신 두 개를 비교한다
  async function compare(from?: EntityId, to?: EntityId) {
    const res = await window.fitlm.leaderboard.diff({ from, to });
    if (res.ok) {
      setDiff(res.data);
      setError(null);
    } else {
      setDiff(null);
      setError(errorMessage(res.code));
    }
  }

  async function load() {
    const res = await window.fitlm.leaderboard.listSnapshots();
    if (!res.ok) return setError(errorMessage(res.code));
    setSnapshots(res.data.items);
    // 스냅샷이 둘 이상일 때만 비교할 수 있다
    if (res.data.items.length >= 2) await compare();
  }

  useEffect(() => {
    void (async () => await load())();
  }, []);

  // 받는 데 수십 초가 걸릴 수 있어 진행 중 상태를 둔다(기능명세 F2-1)
  async function refresh() {
    setFetching(true);
    setNotice(null);
    setError(null);
    const res = await window.fitlm.leaderboard.fetch();
    if (!res.ok) setError(errorMessage(res.code));
    else if ('created' in res.data)
      setNotice('직전 스냅샷과 내용이 같아 새로 만들지 않았어요.');
    else {
      setNotice(`새 스냅샷을 받았어요 (모델 ${res.data.modelCount}개).`);
      await load();
    }
    setFetching(false);
  }

  return { snapshots, diff, fetching, notice, error, refresh, compare };
}
