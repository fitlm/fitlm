import { useState } from 'react';
import type { FormEvent } from 'react';
import { ModelSettingsDialog } from '../components/ModelSettingsDialog';
import { Card, PageHeader } from '../components/Page';
import { fileName, guessQuantization } from '../components/quant';
import { TestCard } from '../components/TestCard';
import { formatGiB, pullPercent } from '../format';
import { useInstalled } from '../hooks/use-installed';
import { useModels } from '../hooks/use-models';

export function InstalledPage() {
  const installed = useInstalled();
  // 지우는 중인 태그. 한 번에 하나만 지운다
  const [removing, setRemoving] = useState<string | null>(null);
  const [removedNotice, setRemovedNotice] = useState<string | null>(null);
  // 실행 설정(F4-6) 창을 연 모델의 태그
  const [settingsTag, setSettingsTag] = useState<string | null>(null);
  // 받는 중인 모델은 Main이 MODEL_PULL_IN_PROGRESS로 막으므로 버튼도 미리 막는다
  const pullingTags = new Set(installed.pulls.map((p) => p.ollamaTag));

  async function onRemove(ollamaTag: string) {
    if (
      !window.confirm(
        `${ollamaTag}을(를) 지울까요? 다시 쓰려면 모델을 새로 받아야 해요.`,
      )
    )
      return;
    setRemoving(ollamaTag);
    setRemovedNotice(null);
    try {
      setRemovedNotice(await installed.remove(ollamaTag));
    } finally {
      setRemoving(null);
    }
  }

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
          const pct = pullPercent(p);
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
                <th aria-label="관리" />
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
                    {/* hf: id는 후보 넓히기로 매칭된 모델이라 기준 데이터에는 없다 */}
                    {m.modelId?.startsWith('hf:') && (
                      <span className="chip">Hugging Face</span>
                    )}
                  </td>
                  <td>{m.ollamaTag ?? <span className="muted">-</span>}</td>
                  <td>{m.quantization ?? <span className="muted">-</span>}</td>
                  <td>{formatGiB(m.sizeBytes)}</td>
                  <td>{new Date(m.installedAt).toLocaleDateString()}</td>
                  <td>
                    {/* 직접 등록한 GGUF(태그 없음)는 Ollama 모델이 아니라 실행 설정·지울 대상이 없다 */}
                    {m.ollamaTag && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setSettingsTag(m.ollamaTag)}
                      >
                        실행 설정
                      </button>
                    )}{' '}
                    {m.ollamaTag && (
                      <button
                        type="button"
                        className="btn"
                        disabled={
                          removing !== null || pullingTags.has(m.ollamaTag)
                        }
                        title={
                          pullingTags.has(m.ollamaTag)
                            ? '받는 중인 모델은 지울 수 없어요'
                            : undefined
                        }
                        onClick={() => void onRemove(m.ollamaTag ?? '')}
                      >
                        {removing === m.ollamaTag ? '지우는 중…' : '삭제'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {removedNotice && (
          <p className="nav-desc" role="status">
            {removedNotice}
          </p>
        )}
      </Card>

      {settingsTag && (
        <ModelSettingsDialog
          // 다른 모델로 다시 열면 입력을 새로 채운다
          key={settingsTag}
          ollamaTag={settingsTag}
          defaultNote="해결 대화는 상담에서 정한 값(최소 8K), 플레이그라운드는 8K"
          onClose={() => setSettingsTag(null)}
        />
      )}

      <ManualRegisterCard installed={installed} />
      <TestCard installed={installed.items ?? []} />
    </div>
  );
}

// Ollama 밖(Hugging Face 등)에서 직접 받은 GGUF 파일을 설치 목록에 올린다(F4-2)
function ManualRegisterCard({
  installed,
}: {
  installed: ReturnType<typeof useInstalled>;
}) {
  const { items: models } = useModels();
  const [filePath, setFilePath] = useState('');
  const [modelId, setModelId] = useState('');
  const [quantization, setQuantization] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  async function pick() {
    const path = await installed.selectFile();
    if (!path) return;
    setFilePath(path);
    setQuantization(guessQuantization(path));
    setDone(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    const ok = await installed.register({
      modelId,
      quantization: quantization.trim(),
      filePath,
    });
    setSaving(false);
    if (!ok) return;
    setDone(fileName(filePath));
    setFilePath('');
    setQuantization('');
  }

  return (
    <Card title="직접 받은 GGUF 등록">
      <p className="nav-desc">
        Hugging Face 등에서 받은 .gguf 파일을 어떤 모델인지 알려 주면 설치
        목록에 올려요. 파일은 옮기거나 복사하지 않아요.
      </p>
      <form className="filter-row" onSubmit={onSubmit}>
        <button type="button" className="btn" onClick={() => void pick()}>
          파일 고르기
        </button>
        <span className="muted">{filePath || '고른 파일 없음'}</span>
        <label>
          모델
          <select
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            disabled={models === null}
          >
            <option value="">골라 주세요</option>
            {models?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          양자화
          <span className="key-row">
            <input
              value={quantization}
              placeholder="예: Q4_K_M"
              onChange={(e) => setQuantization(e.target.value)}
            />
          </span>
        </label>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={saving || !filePath || !modelId || !quantization.trim()}
        >
          {saving ? '등록하는 중…' : '등록'}
        </button>
      </form>
      {done && (
        <p className="nav-desc" role="status">
          {done}을(를) 설치 목록에 올렸어요.
        </p>
      )}
    </Card>
  );
}
