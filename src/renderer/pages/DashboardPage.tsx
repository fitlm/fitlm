import { useState } from 'react';
import { Card, PageHeader } from '../components/Page';
import { Gauge } from '../components/dashboard/Gauge';
import {
  OllamaLogPanel,
  useDashboardTab,
} from '../components/dashboard/OllamaLogPanel';
import { percent } from '../components/dashboard/spark';
import { UsageChart } from '../components/dashboard/UsageChart';
import {
  useDashboard,
  useDashboardCounts,
  useUsage,
} from '../hooks/use-dashboard';
import { formatGiB } from '../format';
import type { ResourceSample, UsageRange } from '../../shared/ipc';

const RANGES: { value: UsageRange; label: string }[] = [
  { value: '15m', label: '15분' },
  { value: '1h', label: '1시간' },
  { value: '24h', label: '24시간' },
  { value: '7d', label: '7일' },
];

// 추론 사용량(F6-3): 기간 선택, 구간별 막대, 요약, 모델별 표
function UsageCard() {
  const [range, setRange] = useState<UsageRange>('1h');
  const { usage, error } = useUsage(range);
  const t = usage?.totals;
  const orDash = (v: number | null, unit: string) =>
    v === null ? '–' : `${v}${unit}`;

  return (
    <Card title="추론 사용량">
      <div className="filter-row" role="group" aria-label="기간">
        {RANGES.map((r) => (
          <button
            key={r.value}
            type="button"
            className={`btn ${r.value === range ? 'btn-primary' : ''}`}
            aria-pressed={r.value === range}
            onClick={() => setRange(r.value)}
          >
            {r.label}
          </button>
        ))}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!usage && !error && <p className="muted">불러오는 중…</p>}
      {usage && t && (
        <>
          <UsageChart buckets={usage.buckets} range={range} />
          <dl className="trace-list">
            <div className="trace-row">
              <dt>요청</dt>
              <dd>{t.requests}개</dd>
            </div>
            <div className="trace-row">
              <dt>입력 / 생성 토큰</dt>
              <dd>
                {t.promptTokens.toLocaleString()} /{' '}
                {t.completionTokens.toLocaleString()}
              </dd>
            </div>
            <div className="trace-row">
              <dt>평균 생성 속도</dt>
              <dd>{orDash(t.avgTokensPerSec, ' 토큰/초')}</dd>
            </div>
            <div className="trace-row">
              <dt>평균 첫 토큰 시간</dt>
              <dd>{orDash(t.avgTtftMs, 'ms')}</dd>
            </div>
            <div className="trace-row">
              <dt title="길이 제한으로 답이 중간에 끊긴 응답 수(채팅·테스트)">
                잘린 응답
              </dt>
              <dd>
                {t.truncated > 0 ? (
                  <span className="chip status-tight">{t.truncated}개</span>
                ) : (
                  '0개'
                )}
              </dd>
            </div>
          </dl>
          {usage.byModel.length === 0 ? (
            <p className="muted">
              이 기간에는 추론 기록이 없어요. 상담·해결 대화나 테스트를 하면
              여기에 쌓여요.
            </p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>모델</th>
                  <th>요청</th>
                  <th>생성 토큰</th>
                  <th>토큰/초</th>
                </tr>
              </thead>
              <tbody>
                {usage.byModel.map((m) => (
                  <tr key={`${m.provider}:${m.model}`}>
                    <td>
                      <span
                        className={`chip ${m.provider === 'gemini' ? 'chip-primary' : 'chip-local'}`}
                      >
                        {m.provider === 'gemini' ? 'Gemini' : '내 PC'}
                      </span>{' '}
                      {m.model}
                    </td>
                    <td>{m.requests}</td>
                    <td>{m.completionTokens.toLocaleString()}</td>
                    <td>{m.avgTokensPerSec ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Card>
  );
}

// 기능명세서 9장 화면: 요약 카드 4개, 왼쪽 자원 게이지, 오른쪽 사용량, 아래 실행 중인 모델
export function DashboardPage() {
  const { samples, latest, error, unloading, unloadError, unload } =
    useDashboard();
  const counts = useDashboardCounts();
  const show = (n: number | null | undefined) =>
    n === null || n === undefined ? '–' : String(n);
  // 세션은 지우지 않은 대화 전부다. 단계와 상관없이 이어서 대화할 수 있어서다
  const summary = [
    { label: '설치 모델', value: show(counts.installed) },
    { label: '메모리에 올라간 모델', value: show(latest?.loadedModels.length) },
    { label: '진행 중 세션', value: show(counts.sessions) },
    { label: '완료된 테스트', value: show(counts.doneTests) },
  ];
  const [tab, setTab] = useDashboardTab();
  const header = (
    <PageHeader
      title="대시보드"
      description="로컬 모델이 내 PC 자원을 얼마나 쓰는지 한 화면에서 봅니다."
      actions={
        <div className="filter-row" role="tablist" aria-label="대시보드 보기">
          {(
            [
              ['overview', '자원·사용량'],
              ['logs', 'Ollama 로그'],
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
      }
    />
  );

  // 로그 탭이 열려 있는 동안만 로그를 읽도록 패널을 이때만 그린다(F6-4)
  if (tab === 'logs')
    return (
      <div className="page">
        {header}
        <OllamaLogPanel />
      </div>
    );

  return (
    <div className="page">
      {header}
      <div className="grid-4">
        {summary.map(({ label, value }) => (
          <div key={label} className="card">
            <div className="nav-desc">{label}</div>
            <div className="card-title">{value}</div>
          </div>
        ))}
      </div>
      <div className="dashboard-body">
        <Card title="자원 사용률">
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {!latest && !error && <p className="muted">측정하는 중…</p>}
          {latest && <Gauges samples={samples} latest={latest} />}
        </Card>
        <UsageCard />
      </div>
      <Card title="실행 중인 모델">
        {unloadError && (
          <p className="form-error" role="alert">
            {unloadError}
          </p>
        )}
        {!latest ? (
          <p className="muted">측정하는 중…</p>
        ) : latest.ollama === null ? (
          <p className="muted">Ollama 꺼짐</p>
        ) : latest.loadedModels.length === 0 ? (
          <p className="muted">
            지금 메모리에 올라간 모델이 없어요. 테스트나 해결 대화를 하면 여기에
            나타나요.
          </p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>모델</th>
                <th>크기</th>
                <th>GPU / CPU</th>
                <th>자동으로 내려가는 시각</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {latest.loadedModels.map((m) => (
                <tr key={m.ollamaTag}>
                  <td>{m.ollamaTag}</td>
                  <td>{m.sizeBytes === null ? '–' : formatGiB(m.sizeBytes)}</td>
                  <td>
                    {m.gpuPct === null
                      ? '–'
                      : `GPU ${Math.round(m.gpuPct)}% / CPU ${100 - Math.round(m.gpuPct)}%`}
                  </td>
                  <td>
                    {m.expiresAt === null
                      ? '–'
                      : new Date(m.expiresAt).toLocaleTimeString()}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      disabled={unloading !== null}
                      onClick={() => void unload(m.ollamaTag)}
                    >
                      {unloading === m.ollamaTag ? '내리는 중…' : '내리기'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

// CPU·RAM, 그리고 GPU마다 사용률·VRAM (F6-1)
function Gauges({
  samples,
  latest,
}: {
  samples: ResourceSample[];
  latest: ResourceSample;
}) {
  const series = (pick: (s: ResourceSample) => number | null) =>
    samples.map((s) => ({ at: s.at, pct: pick(s) }));
  const bytes = (used: number | null, total: number | null) =>
    used !== null && total ? `${formatGiB(used)} / ${formatGiB(total)}` : null;

  return (
    <div className="gauge-list">
      <Gauge label="CPU" detail={null} history={series((s) => s.cpuLoadPct)} />
      <Gauge
        label="RAM"
        detail={bytes(latest.ramUsedBytes, latest.ramTotalBytes)}
        history={series((s) => percent(s.ramUsedBytes, s.ramTotalBytes))}
      />
      {latest.gpus.length === 0 && (
        <p className="muted">GPU 사용률은 이 PC에서는 측정할 수 없음</p>
      )}
      {latest.gpus.map((gpu, i) => {
        const name = gpu.name ?? `GPU ${i + 1}`;
        return (
          <div key={`${name}-${i}`} className="gauge-list">
            <Gauge
              label={`${name} 사용률`}
              detail={
                gpu.temperatureC === null ? null : `${gpu.temperatureC}°C`
              }
              history={series((s) => s.gpus[i]?.utilPct ?? null)}
            />
            <Gauge
              label={`${name} VRAM`}
              detail={bytes(gpu.vramUsedBytes, gpu.vramTotalBytes)}
              history={series((s) =>
                percent(
                  s.gpus[i]?.vramUsedBytes ?? null,
                  s.gpus[i]?.vramTotalBytes ?? null,
                ),
              )}
            />
          </div>
        );
      })}
      <p className="nav-desc">
        Ollama{' '}
        {latest.ollama === null
          ? '꺼짐'
          : `CPU ${latest.ollama.cpuPct === null ? '–' : `${Math.round(latest.ollama.cpuPct)}%`} · 메모리 ${latest.ollama.memBytes === null ? '–' : formatGiB(latest.ollama.memBytes)}`}
        {latest.diskFreeBytes !== null &&
          ` · 모델 디스크 여유 ${formatGiB(latest.diskFreeBytes)}`}
      </p>
    </div>
  );
}
