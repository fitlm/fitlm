import type { ScoreChange, ScoreEntry, Snapshot } from '../../shared/ipc';
import { Card, PageHeader } from '../components/Page';
import { useLeaderboard } from '../hooks/use-leaderboard';

export function LeaderboardPage() {
  const lb = useLeaderboard();
  const snapshots = lb.snapshots ?? [];

  return (
    <div className="page">
      <PageHeader
        title="리더보드"
        description="리더보드 스냅샷을 비교해 새로 올라온 모델을 확인합니다."
        actions={
          <button
            type="button"
            className="btn"
            disabled={lb.fetching}
            onClick={() => void lb.refresh()}
          >
            {lb.fetching ? '받는 중… (수십 초 걸릴 수 있어요)' : '새로 받기'}
          </button>
        }
      />
      {lb.notice && <p className="muted">{lb.notice}</p>}
      {lb.error && (
        <p className="form-error" role="alert">
          {lb.error}
        </p>
      )}

      <Card title="스냅샷 선택">
        {lb.snapshots === null && <p className="muted">불러오는 중…</p>}
        {lb.snapshots !== null && snapshots.length < 2 && (
          <p className="muted">
            비교하려면 스냅샷이 두 개 이상 필요해요. 지금 {snapshots.length}
            개예요. "새로 받기"로 받아 주세요.
          </p>
        )}
        {lb.diff && snapshots.length >= 2 && (
          <div className="filter-row">
            <SnapshotSelect
              label="이전"
              snapshots={snapshots}
              value={lb.diff.from.id}
              onChange={(id) => void lb.compare(id, lb.diff?.to.id)}
            />
            <SnapshotSelect
              label="이후"
              snapshots={snapshots}
              value={lb.diff.to.id}
              onChange={(id) => void lb.compare(lb.diff?.from.id, id)}
            />
          </div>
        )}
      </Card>

      {lb.diff && (
        <div className="grid-2">
          <Card title={`신규 (${lb.diff.added.length})`}>
            <EntryList entries={lb.diff.added} />
          </Card>
          <Card title={`삭제 (${lb.diff.removed.length})`}>
            <EntryList entries={lb.diff.removed} />
          </Card>
          <Card title={`변동 (${lb.diff.changed.length})`}>
            <ChangeList changes={lb.diff.changed} />
          </Card>
        </div>
      )}
      <p className="nav-desc">출처: LMArena (CC-BY-4.0)</p>
    </div>
  );
}

function SnapshotSelect({
  label,
  snapshots,
  value,
  onChange,
}: {
  label: string;
  snapshots: Snapshot[];
  value: Snapshot['id'];
  onChange: (id: Snapshot['id']) => void;
}) {
  return (
    <label>
      {label}
      <select
        value={String(value)}
        onChange={(e) => {
          // select 값은 문자열이라 원래 id(숫자일 수 있음)로 되돌린다
          const picked = snapshots.find((s) => String(s.id) === e.target.value);
          if (picked) onChange(picked.id);
        }}
      >
        {snapshots.map((s) => (
          <option key={String(s.id)} value={String(s.id)}>
            {new Date(s.fetchedAt).toLocaleString()} · 모델 {s.modelCount}개
          </option>
        ))}
      </select>
    </label>
  );
}

function EntryList({ entries }: { entries: ScoreEntry[] }) {
  if (entries.length === 0) return <p className="muted">없어요.</p>;
  return (
    <table className="data-table">
      <tbody>
        {entries.map((e) => (
          <tr key={e.model}>
            <td>{e.model}</td>
            <td>{e.score}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ChangeList({ changes }: { changes: ScoreChange[] }) {
  if (changes.length === 0) return <p className="muted">없어요.</p>;
  return (
    <table className="data-table">
      <tbody>
        {changes.map((c) => (
          <tr key={c.model}>
            <td>{c.model}</td>
            <td>
              {c.before} → {c.after}
            </td>
            <td>
              <span
                className={`chip ${c.delta > 0 ? 'status-ok' : 'status-tight'}`}
              >
                {c.delta > 0 ? `+${c.delta}` : c.delta}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
