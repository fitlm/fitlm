import { Card, PageHeader } from '../components/Page';
import { formatGiB } from '../format';
import { useInstalled } from '../hooks/use-installed';

export function InstalledPage() {
  const installed = useInstalled();

  return (
    <div className="page">
      <PageHeader
        title="설치 모델"
        description="내 PC에 설치된 모델을 확인하고 정리합니다."
        actions={
          <button
            type="button"
            className="btn"
            disabled={installed.scanning}
            onClick={() => void installed.scan()}
          >
            {installed.scanning ? '확인하는 중…' : '다시 확인'}
          </button>
        }
      />
      {installed.error && (
        <p className="form-error" role="alert">
          {installed.error}
        </p>
      )}

      <Card title="받는 중">
        {installed.pulls.length === 0 && (
          <p className="muted">
            받는 모델이 없어요. 모델 탐색에서 모델을 골라 받을 수 있어요.
          </p>
        )}
        {installed.pulls.map((p) => {
          const pct =
            p.totalBytes && p.completedBytes !== undefined
              ? Math.round((p.completedBytes / p.totalBytes) * 100)
              : 0;
          return (
            <div key={p.jobId} className="ollama-row">
              <div style={{ flex: 1 }}>
                <div className="nav-desc">
                  {p.ollamaTag} ·{' '}
                  {p.totalBytes && p.completedBytes !== undefined
                    ? `${formatGiB(p.completedBytes)} / ${formatGiB(p.totalBytes)} (${pct}%)`
                    : p.status}
                </div>
                <div
                  className="usage-bar"
                  role="progressbar"
                  aria-label={`${p.ollamaTag} 받기 진행률`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                >
                  <span
                    className="usage-fill status-ok"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => void installed.cancel(p.jobId)}
              >
                취소
              </button>
            </div>
          );
        })}
      </Card>

      <Card title="설치된 모델">
        {installed.items === null && (
          <p className="muted">설치된 모델을 확인하는 중…</p>
        )}
        {installed.items?.length === 0 && (
          <p className="muted">아직 설치된 모델이 없어요.</p>
        )}
        {installed.items && installed.items.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <th>모델</th>
                <th>Ollama 태그</th>
                <th>양자화</th>
                <th>크기</th>
                <th>설치일</th>
              </tr>
            </thead>
            <tbody>
              {installed.items.map((m) => (
                <tr key={m.id}>
                  <td>
                    {m.model}
                    {m.modelId === null && (
                      <span className="chip">기준 데이터에 없음</span>
                    )}
                  </td>
                  <td>{m.ollamaTag ?? <span className="muted">-</span>}</td>
                  <td>{m.quantization ?? <span className="muted">-</span>}</td>
                  <td>{formatGiB(m.sizeBytes)}</td>
                  <td>{new Date(m.installedAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
