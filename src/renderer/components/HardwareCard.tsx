import { useState } from 'react';
import type { FormEvent } from 'react';
import type { HardwareProfile } from '../../shared/ipc';
import { formatGiB } from '../format';
import { useHardware } from '../hooks/use-hardware';
import { Card } from './Page';

const GIB = 1024 ** 3;

const MEMORY_LABEL = {
  dedicated: '외장 GPU 전용 메모리',
  unified: '통합 메모리',
  cpu_only: 'GPU 없음 (CPU만)',
} as const;

const CONFIDENCE_LABEL = {
  detected: '자동 감지',
  partial: '일부만 감지',
  manual: '직접 보정',
} as const;

// 설정 > 내 PC (F3-1 감지 · F3-2 GPU 직접 선택 · F3-3 수동 보정)
export function HardwareCard() {
  const hw = useHardware();
  const [gpuQuery, setGpuQuery] = useState('');
  const [gpuId, setGpuId] = useState('');
  const [gib, setGib] = useState('');

  const gibValue = Number(gib);
  const gibValid = gib === '' || (Number.isFinite(gibValue) && gibValue > 0);
  const canSave = gibValid && (gpuId !== '' || gib !== '') && !hw.busy;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    // 화면은 GiB로 받고 Main에는 1024³ 바이트로 보낸다(기능명세 F3-3)
    const ok = await hw.saveOverride({
      ...(gpuId ? { gpuId } : {}),
      ...(gib ? { availableBytes: Math.round(gibValue * GIB) } : {}),
    });
    if (ok) {
      setGpuId('');
      setGib('');
    }
  }

  return (
    <Card title="내 PC">
      <div className="ollama-row">
        <div>
          {!hw.profile && hw.busy && (
            <p className="muted">PC 사양을 확인하는 중…</p>
          )}
          {hw.profile && <ProfileView profile={hw.profile} />}
        </div>
        <div className="ollama-actions">
          {hw.profile?.confidence === 'manual' && (
            <button
              type="button"
              className="btn"
              disabled={hw.busy}
              onClick={() => void hw.saveOverride(null)}
            >
              보정 지우기
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={hw.busy}
            onClick={() => void hw.detect(true)}
          >
            {hw.busy ? '확인하는 중…' : '다시 감지'}
          </button>
        </div>
      </div>
      {hw.error && (
        <p className="form-error" role="alert">
          {hw.error}
        </p>
      )}

      <form className="key-form" onSubmit={onSubmit}>
        <h3>
          {hw.detectFailed ? 'GPU를 직접 골라 주세요' : '감지 결과 고치기'}
        </h3>
        <div className="filter-row">
          <label>
            GPU 검색
            <span className="key-row">
              <input
                type="search"
                value={gpuQuery}
                placeholder="예: 4070, M2"
                onChange={(e) => {
                  setGpuQuery(e.target.value);
                  void hw.searchGpus(e.target.value);
                }}
              />
            </span>
          </label>
          <label>
            GPU
            <select value={gpuId} onChange={(e) => setGpuId(e.target.value)}>
              <option value="">바꾸지 않음</option>
              {hw.gpus.flatMap((g) =>
                g.id
                  ? [
                      <option key={g.id} value={g.id}>
                        {g.name}
                        {g.vramBytes ? ` (${formatGiB(g.vramBytes)})` : ''}
                      </option>,
                    ]
                  : [],
              )}
            </select>
          </label>
          <label>
            사용 가능 메모리 (GiB)
            <span className="key-row">
              <input
                type="number"
                min="0.1"
                step="0.1"
                inputMode="decimal"
                value={gib}
                aria-invalid={!gibValid}
                onChange={(e) => setGib(e.target.value)}
              />
            </span>
          </label>
          <button type="submit" className="btn btn-primary" disabled={!canSave}>
            보정 저장
          </button>
        </div>
        <p className="nav-desc">
          통합 메모리(Apple Silicon 등) GPU를 고르면 사용 가능 메모리도 함께
          적어 주세요. 직접 적은 값이 자동 감지보다 우선해요.
        </p>
      </form>
    </Card>
  );
}

export function ProfileView({ profile: p }: { profile: HardwareProfile }) {
  return (
    <dl className="trace-list">
      <div className="trace-row">
        <dt>CPU</dt>
        <dd>
          {p.cpuModel} · {p.cpuCores}코어
        </dd>
      </div>
      <div className="trace-row">
        <dt>RAM</dt>
        <dd>{formatGiB(p.ramBytes)}</dd>
      </div>
      <div className="trace-row">
        <dt>GPU</dt>
        <dd>
          {p.gpus.length === 0
            ? '없음'
            : p.gpus
                .map(
                  (g) =>
                    `${g.name}${g.vramBytes ? ` (${formatGiB(g.vramBytes)})` : ''}`,
                )
                .join(', ')}
        </dd>
      </div>
      <div className="trace-row">
        <dt>메모리 종류</dt>
        <dd>{MEMORY_LABEL[p.memoryType]}</dd>
      </div>
      <div className="trace-row">
        <dt>모델에 쓸 수 있는 메모리</dt>
        <dd>{formatGiB(p.availableBytes)}</dd>
      </div>
      <div className="trace-row">
        <dt>메모리 대역폭</dt>
        <dd>
          {p.bandwidthBytesPerSec === null
            ? '모름'
            : `${Math.round(p.bandwidthBytesPerSec / 1e9)} GB/s`}
        </dd>
      </div>
      <div className="trace-row">
        <dt>신뢰도</dt>
        <dd>
          <span
            className={`chip ${p.confidence === 'partial' ? 'status-tight' : 'status-ok'}`}
          >
            {CONFIDENCE_LABEL[p.confidence]}
          </span>
        </dd>
      </div>
    </dl>
  );
}
