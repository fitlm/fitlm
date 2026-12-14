import { useState } from 'react';
import type { ModelDetail } from '../../shared/ipc';
import { CompatTable } from '../components/CompatTable';
import { ModelCardView } from '../components/models/ModelCardView';
import { ExplainPanel } from '../components/chat/ExplainPanel';
import { RecommendationCard } from '../components/chat/RecommendationCard';
import { Card, PageHeader } from '../components/Page';
import { formatContext, formatGiB } from '../format';
import { useModels } from '../hooks/use-models';
import { useRecommend } from '../hooks/use-recommend';

export function ModelsPage() {
  const { items, listError, selectedId, selected, detailError, select } =
    useModels();
  const [purpose, setPurpose] = useState('');
  const [language, setLanguage] = useState('');
  const rec = useRecommend();

  // 선택지는 받은 목록에 실제로 있는 값만 쓴다
  const purposes = [...new Set(items?.flatMap((m) => m.purposes))].sort();
  const languages = [...new Set(items?.flatMap((m) => m.languages))].sort();
  const visible = (items ?? []).filter(
    (m) =>
      (!purpose || m.purposes.includes(purpose)) &&
      (!language || m.languages.includes(language)),
  );

  return (
    <div className="page">
      <PageHeader
        title="모델 탐색"
        description="내 PC에서 실행할 수 있는 모델을 찾고 자세히 봅니다."
      />
      <Card title="필터">
        <div className="filter-row">
          <label>
            용도
            <select
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            >
              <option value="">전체</option>
              {purposes.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label>
            언어
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            >
              <option value="">전체</option>
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {items && (
            <span className="muted">
              {visible.length}개 / 전체 {items.length}개
            </span>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!purpose || rec.busy}
            onClick={() => void rec.create(purpose, language || undefined)}
          >
            {rec.busy ? '추천받는 중…' : '이 조건으로 내 PC에 맞게 추천받기'}
          </button>
        </div>
        {!purpose && (
          <p className="nav-desc">
            용도를 고르면 상담 없이 바로 추천받을 수 있어요.
          </p>
        )}
        {rec.error && (
          <p className="form-error" role="alert">
            {rec.error}
          </p>
        )}
      </Card>

      {rec.result && (
        <Card title="바로 추천">
          <RecommendationCard recommendation={rec.result} />
          {/* Gemini 추천은 이유가 카드에 있다. 규칙 추천일 때만 로컬 모델 설명을 붙인다(F1-4) */}
          {rec.result.source === 'rule' && (
            <ExplainPanel
              key={rec.result.recommendationId}
              recommendationId={rec.result.recommendationId}
            />
          )}
        </Card>
      )}

      <div className="grid-2">
        <Card title="모델 목록">
          {listError && (
            <p className="form-error" role="alert">
              {listError}
            </p>
          )}
          {!items && !listError && <p className="muted">불러오는 중…</p>}
          {items?.length === 0 && (
            <p className="muted">
              모델 기준 데이터가 비어 있어요. 개발 중이면{' '}
              <code>npm run seed:models</code>로 만들어 주세요.
            </p>
          )}
          {items && items.length > 0 && visible.length === 0 && (
            <p className="muted">조건에 맞는 모델이 없어요.</p>
          )}
          <ul className="model-list">
            {visible.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  className="model-item"
                  aria-current={m.id === selectedId ? 'true' : undefined}
                  onClick={() => void select(m.id)}
                >
                  <span className="model-name">{m.name}</span>
                  <span className="muted">
                    {m.paramsB}B · 문맥 {formatContext(m.maxContext)} ·{' '}
                    {m.license}
                  </span>
                  <span className="model-tags">
                    {m.purposes.map((p) => (
                      <span key={p} className="chip chip-primary">
                        {p}
                      </span>
                    ))}
                    {m.languages.map((l) => (
                      <span key={l} className="chip">
                        {l}
                      </span>
                    ))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="모델 상세">
          {detailError && (
            <p className="form-error" role="alert">
              {detailError}
            </p>
          )}
          {!selectedId && (
            <p className="muted">왼쪽 목록에서 모델을 골라 주세요.</p>
          )}
          {selectedId && !selected && !detailError && (
            <p className="muted">불러오는 중…</p>
          )}
          {selected && <ModelDetailView model={selected} />}
        </Card>
      </div>
    </div>
  );
}

function ModelDetailView({ model }: { model: ModelDetail }) {
  const [tab, setTab] = useState<'info' | 'card'>('info');
  const tabs = (
    <div className="filter-row" role="tablist" aria-label="모델 상세 보기">
      {(
        [
          ['info', '기본 정보'],
          ['card', '모델 카드'],
        ] as const
      ).map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={tab === value}
          className={`btn ${tab === value ? 'btn-primary' : ''}`}
          onClick={() => setTab(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );

  // 모델 카드는 네트워크가 필요해 탭을 열 때만 읽는다(F1-11)
  if (tab === 'card')
    return (
      <div className="model-detail">
        <h3>{model.name}</h3>
        {tabs}
        <ModelCardView modelId={model.id} />
      </div>
    );

  return (
    <div className="model-detail">
      <h3>{model.name}</h3>
      {tabs}
      <dl className="trace-list">
        <div className="trace-row">
          <dt>파라미터</dt>
          <dd>{model.paramsB}B</dd>
        </div>
        <div className="trace-row">
          <dt>최대 문맥 길이</dt>
          <dd>{model.maxContext.toLocaleString()} 토큰</dd>
        </div>
        <div className="trace-row">
          <dt>라이선스</dt>
          <dd>{model.license}</dd>
        </div>
        <div className="trace-row">
          <dt>Hugging Face</dt>
          <dd>{model.hfRepoId ?? '없음'}</dd>
        </div>
      </dl>

      <h4>양자화</h4>
      <table className="data-table">
        <thead>
          <tr>
            <th>양자화</th>
            <th>파일 크기</th>
            <th>Ollama 태그</th>
          </tr>
        </thead>
        <tbody>
          {model.variants.map((v) => (
            <tr key={v.quantization}>
              <td>{v.quantization}</td>
              <td>{formatGiB(v.fileSizeBytes)}</td>
              <td>{v.ollamaTag ?? <span className="muted">없음</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <CompatTable model={model} />
    </div>
  );
}
