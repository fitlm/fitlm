import { useState } from 'react';
import type { FormEvent } from 'react';
import type { InstalledModel, TestRunId } from '../../shared/ipc';
import { useTests } from '../hooks/use-tests';
import { CompareCard } from './chat/CompareCard';
import { Card } from './Page';

const STATUS_LABEL = {
  running: '테스트 중',
  done: '완료',
  cancelled: '멈춤',
  failed: '실패',
} as const;

// 설치 모델을 골라 바로 테스트하고 지난 결과를 다시 본다(F1-6·F1-7). 결과 표시는 챗봇의 비교 카드를 그대로 쓴다
export function TestCard({ installed }: { installed: InstalledModel[] }) {
  const tests = useTests();
  const [picked, setPicked] = useState<string[]>([]);
  const [purpose, setPurpose] = useState('');
  const [shown, setShown] = useState<TestRunId | null>(null);
  const tags = installed.flatMap((m) => m.ollamaTag ?? []);
  const shownRun = tests.runs?.find((r) => r.runId === shown);

  function toggle(tag: string) {
    setPicked((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const runId = await tests.run(picked, purpose.trim());
    if (runId !== null) setShown(runId);
  }

  return (
    <Card title="모델 테스트">
      {tags.length === 0 ? (
        <p className="muted">
          Ollama로 설치한 모델이 있어야 테스트할 수 있어요.
        </p>
      ) : (
        <form className="filter-row" onSubmit={onSubmit}>
          {tags.map((tag) => (
            <label key={tag}>
              <input
                type="checkbox"
                checked={picked.includes(tag)}
                onChange={() => toggle(tag)}
              />
              {tag}
            </label>
          ))}
          <label>
            목적
            <span className="key-row">
              <input
                value={purpose}
                placeholder="예: 한국어 요약"
                onChange={(e) => setPurpose(e.target.value)}
              />
            </span>
          </label>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={tests.starting || picked.length === 0 || !purpose.trim()}
          >
            {tests.starting ? '시작하는 중…' : '테스트 시작'}
          </button>
        </form>
      )}
      {tests.error && (
        <p className="form-error" role="alert">
          {tests.error}
        </p>
      )}

      {shown !== null && (
        <>
          {shownRun?.status === 'running' && (
            <button
              type="button"
              className="btn"
              onClick={() => void tests.cancel(shown)}
            >
              테스트 멈추기
            </button>
          )}
          {/* runId가 바뀌면 진행 구독을 새로 시작하도록 key를 준다 */}
          <CompareCard key={shown} runId={shown} />
        </>
      )}

      <h3>지난 테스트</h3>
      {tests.runs === null && <p className="muted">불러오는 중…</p>}
      {tests.runs?.length === 0 && (
        <p className="muted">아직 실행한 테스트가 없어요.</p>
      )}
      {tests.runs && tests.runs.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>시작</th>
              <th>목적</th>
              <th>모델</th>
              <th>상태</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tests.runs.map((r) => (
              <tr key={r.runId}>
                <td>{new Date(r.startedAt).toLocaleString()}</td>
                <td>{r.purpose}</td>
                <td>{r.models.map((m) => m.ollamaTag).join(', ') || '-'}</td>
                <td>
                  {STATUS_LABEL[r.status]}
                  {r.sessionId !== null && (
                    <span className="muted"> · 챗봇</span>
                  )}
                </td>
                <td>
                  <button
                    type="button"
                    className="btn"
                    aria-pressed={r.runId === shown}
                    onClick={() => {
                      setShown(r.runId);
                      void tests.reload();
                    }}
                  >
                    결과 보기
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
