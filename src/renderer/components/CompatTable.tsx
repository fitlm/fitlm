import type {
  CompatibilityEstimate,
  InstalledPullProgress,
  ModelDetail,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';
import { formatContext, formatGiB } from '../format';
import { contextsFor, useCompat, useInstall } from '../hooks/use-compat';

const STATUS_LABEL = { ok: '여유', tight: '빠듯', no: '부족' } as const;
const PULL_ENDED = new Set(['success', 'cancelled', 'failed']);

// 모델 상세의 양자화×문맥 길이 판정 표 (F3-4)와 설치 버튼 (F4-4)
export function CompatTable({ model }: { model: ModelDetail }) {
  const compat = useCompat(model);
  const install = useInstall();
  const contexts = contextsFor(model.maxContext);
  const cell = new Map(
    compat.data?.estimates.map((e) => [
      `${e.quantization}@${e.contextLength}`,
      e,
    ]),
  );

  function onInstall(tag: string, quantization: string) {
    // 받기 전 판정은 화면 몫이다(shared/ipc.ts installed.pull). 어느 문맥 길이에서도 안 되면 한 번 더 묻는다
    const fits = contexts.some(
      (c) => cell.get(`${quantization}@${c}`)?.status !== 'no',
    );
    if (
      !fits &&
      !window.confirm(
        '이 양자화는 내 PC 메모리로 실행하기 어려워 보여요. 그래도 받을까요?',
      )
    )
      return;
    void install.pull(tag);
  }

  return (
    <>
      <h4>내 PC에서 실행 가능할까?</h4>
      {compat.data && (
        <p className="nav-desc">
          모델에 쓸 수 있는 메모리 {formatGiB(compat.data.availableBytes)} 기준.
          빠듯하면 일부 레이어가 CPU로 넘어가 느려질 수 있고, 예상 속도는 이론
          상한이에요.
        </p>
      )}
      {compat.error && (
        <p className="form-error" role="alert">
          {compat.error}
        </p>
      )}
      {install.error && (
        <p className="form-error" role="alert">
          {install.error}
        </p>
      )}
      <table className="data-table">
        <thead>
          <tr>
            <th>양자화</th>
            {contexts.map((c) => (
              <th key={c}>문맥 {formatContext(c)}</th>
            ))}
            <th>설치</th>
          </tr>
        </thead>
        <tbody>
          {model.variants.map((v) => {
            const tag = v.ollamaTag;
            const p = tag ? install.progress[tag] : undefined;
            return (
              <tr key={v.quantization}>
                <td>{v.quantization}</td>
                {contexts.map((c) => (
                  <td key={c}>
                    <Estimate e={cell.get(`${v.quantization}@${c}`)} />
                  </td>
                ))}
                <td>
                  {!tag ? (
                    <span className="muted">Ollama 태그 없음</span>
                  ) : p && !PULL_ENDED.has(p.status) ? (
                    <PullProgress
                      progress={p}
                      onCancel={() => void install.cancel(p.jobId)}
                    />
                  ) : p?.status === 'success' ? (
                    <span className="chip status-ok">설치됨</span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => onInstall(tag, v.quantization)}
                      >
                        {p?.status === 'failed' ? '다시 받기' : '받기'}
                      </button>
                      {p?.status === 'failed' && (
                        <div className="form-error">
                          {errorMessage(p.code ?? '')}
                        </div>
                      )}
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function Estimate({ e }: { e: CompatibilityEstimate | undefined }) {
  if (!e) return <span className="muted">-</span>;
  return (
    <>
      <span className={`chip status-${e.status}`}>
        {STATUS_LABEL[e.status]}
      </span>
      <div className="nav-desc">
        {formatGiB(e.requiredBytes)} · {e.usagePct}%
        {e.estTokensPerSec !== null && ` · ~${e.estTokensPerSec} tok/s`}
      </div>
    </>
  );
}

function PullProgress({
  progress: p,
  onCancel,
}: {
  progress: InstalledPullProgress;
  onCancel: () => void;
}) {
  const pct =
    p.totalBytes && p.completedBytes !== undefined
      ? Math.round((p.completedBytes / p.totalBytes) * 100)
      : 0;
  return (
    <div>
      <div
        className="usage-bar"
        role="progressbar"
        aria-label={`${p.ollamaTag} 받기 진행률`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span className="usage-fill status-ok" style={{ width: `${pct}%` }} />
      </div>
      <div className="nav-desc">
        {p.totalBytes ? `${pct}%` : p.status}{' '}
        <button type="button" className="link-btn" onClick={onCancel}>
          취소
        </button>
      </div>
    </div>
  );
}
