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

// 동의서(F3-1). 수집 항목·저장 위치·외부 전송은 기능명세 F3-1 "수집 동의"와 맞춘다
const CONSENT_ITEMS = [
  '수집 항목: CPU 모델명·코어 수, RAM 용량, GPU 이름·제조사·전용 메모리(VRAM), OS 종류, Apple Silicon의 GPU 메모리 상한',
  '수집 방법: 내 PC 안에서 시스템 정보를 조회해요 (NVIDIA는 nvidia-smi, Mac은 Metal 정보 포함)',
  '이용 목적: 내 PC에서 실행할 수 있는 모델을 고르고 필요 메모리·예상 속도를 계산해요',
  '보관: 이 PC의 앱 데이터에만 저장하고, 동의를 철회하면 바로 지워요',
  '외부 전송: Gemini 키를 넣었을 때만 사양 요약(사용 가능 메모리·메모리 종류·RAM·GPU 이름·OS)을 Gemini로 보내요. CPU 모델명과 기기 식별자는 보내지 않아요',
  '동의하지 않아도 GPU와 메모리를 직접 입력해 쓸 수 있어요. 이때는 자동 감지 없이 OS가 기본으로 알려 주는 RAM·CPU 정보만 써요',
];

// 설정 > 내 PC (F3-1 감지 · F3-2 GPU 직접 선택 · F3-3 수동 보정)
// onConsentAnswered: 동의·거부를 저장한 뒤 부른다(기존 사용자 동의 화면이 다음으로 넘어갈 때 쓴다)
export function HardwareCard({
  onConsentAnswered,
}: {
  onConsentAnswered?: () => void;
}) {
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

  async function answer(granted: boolean) {
    if (await hw.setConsent(granted)) onConsentAnswered?.();
  }

  if (hw.consent === undefined)
    return (
      <Card title="내 PC">
        {hw.error ? (
          <p className="form-error" role="alert">
            {hw.error}
          </p>
        ) : (
          <p className="muted">불러오는 중…</p>
        )}
      </Card>
    );

  if (hw.consent === null)
    return (
      <Card title="하드웨어 정보 수집 동의">
        <p className="nav-desc">
          FitLM은 내 PC에 맞는 모델을 추천하려고 아래 하드웨어 정보를 수집해요.
        </p>
        <ul>
          {CONSENT_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="nav-desc">
          동의는 설정 &gt; 내 PC에서 언제든 철회할 수 있어요.
        </p>
        {hw.error && (
          <p className="form-error" role="alert">
            {hw.error}
          </p>
        )}
        <div className="onboarding-actions">
          <button
            type="button"
            className="btn"
            disabled={hw.busy}
            onClick={() => void answer(false)}
          >
            동의하지 않고 직접 입력
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={hw.busy}
            onClick={() => void answer(true)}
          >
            동의하고 사양 확인
          </button>
        </div>
      </Card>
    );

  return (
    <Card title="내 PC">
      {!hw.consent && (
        <p className="nav-desc">
          하드웨어 정보 수집에 동의하지 않아 자동 감지를 하지 않아요. 아래에서
          GPU와 사용 가능 메모리를 직접 입력해 주세요.
        </p>
      )}
      <div className="ollama-row">
        <div>
          {!hw.profile && hw.busy && (
            <p className="muted">PC 사양을 확인하는 중…</p>
          )}
          {hw.profile && <ProfileView profile={hw.profile} />}
        </div>
        <div className="ollama-actions">
          {!hw.consent && (
            <button
              type="button"
              className="btn"
              disabled={hw.busy}
              onClick={() => void answer(true)}
            >
              자동 감지에 동의하기
            </button>
          )}
          {hw.consent && hw.profile?.confidence === 'manual' && (
            <button
              type="button"
              className="btn"
              disabled={hw.busy}
              onClick={() => void hw.saveOverride(null)}
            >
              보정 지우기
            </button>
          )}
          {hw.consent && (
            <button
              type="button"
              className="btn"
              disabled={hw.busy}
              onClick={() => void hw.detect(true)}
            >
              {hw.busy ? '확인하는 중…' : '다시 감지'}
            </button>
          )}
          {hw.consent && (
            <button
              type="button"
              className="btn"
              disabled={hw.busy}
              title="저장된 사양(직접 입력한 값 포함)을 지우고 자동 감지를 멈춰요"
              onClick={() => void answer(false)}
            >
              동의 철회
            </button>
          )}
        </div>
      </div>
      {hw.error && (
        <p className="form-error" role="alert">
          {hw.error}
        </p>
      )}

      <form className="key-form" onSubmit={onSubmit}>
        <h3>
          {!hw.consent
            ? '사양 직접 입력'
            : hw.detectFailed
              ? 'GPU를 직접 골라 주세요'
              : '감지 결과 고치기'}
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
              <option value="">
                {hw.consent || hw.profile ? '바꾸지 않음' : '고르지 않음'}
              </option>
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
            {hw.consent ? '보정 저장' : '저장'}
          </button>
        </div>
        <p className="nav-desc">
          {hw.consent
            ? '통합 메모리(Apple Silicon 등) GPU를 고르면 사용 가능 메모리도 함께 적어 주세요. 직접 적은 값이 자동 감지보다 우선해요.'
            : '내 PC의 GPU를 고르면 그 GPU의 전용 메모리(VRAM)로 계산해요. 통합 메모리(Apple Silicon 등) GPU를 골랐거나 GPU가 없으면 모델에 쓸 수 있는 메모리를 적어 주세요.'}
        </p>
      </form>
    </Card>
  );
}

function ProfileView({ profile: p }: { profile: HardwareProfile }) {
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
