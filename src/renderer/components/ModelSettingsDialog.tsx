import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { formatContext, formatGiB } from '../format';
import type { ModelSettingsResponse } from '../../shared/ipc';
import {
  type MemoryPreview,
  useMemoryPreview,
  useModelSettings,
} from '../hooks/use-model-settings';
import {
  parseNumCtx,
  presetsFor,
  suggestNumCtx,
  upperOf,
} from './model-settings';

const STATUS_LABEL = { ok: '여유', tight: '빠듯', no: '부족' } as const;

// 모델 실행 설정(F4-6) 창. 설치 모델 탭, 해결 대화 톱니바퀴, 답 잘림 안내(F5-6)에서 연다.
// defaultNote는 값을 비웠을 때 쓰이는 기본값 설명이다(여는 곳마다 다르다).
// raiseFrom이 있으면 "길이 제한 늘리기"로 연 것이라, 그 값의 두 배를 입력칸에 넣어 둔다.
export function ModelSettingsDialog({
  ollamaTag,
  defaultNote,
  raiseFrom,
  onClose,
}: {
  ollamaTag: string;
  defaultNote: string;
  raiseFrom?: number;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const settings = useModelSettings(ollamaTag);
  // 불러오기 전에는 null이고, 불러온 뒤 저장된 값(또는 제안값)으로 한 번 채운다
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const data = settings.data;
  const text = draft ?? (data ? initialText(data, raiseFrom) : '');
  const parsed = data ? parseNumCtx(text, data.numCtxRange) : null;
  const numCtx = parsed?.ok ? parsed.value : null;
  const preview = useMemoryPreview(data, numCtx);
  const unchanged = parsed?.ok && parsed.value === data?.settings.numCtx;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!parsed?.ok) return;
    if (await settings.save(parsed.value)) {
      setSaved(true);
      setDraft(null);
    }
  }

  async function onReset() {
    if (await settings.save(null)) {
      setSaved(true);
      setDraft(null);
    }
  }

  return (
    // close 이벤트는 창이 뒤에 있을 때 늦거나 오지 않을 수 있어(2026-12-14 실기) 닫기는 onClose를 바로 부른다.
    // Esc는 cancel 이벤트에서 기본 닫기를 막고 같은 길로 닫는다
    <dialog
      ref={ref}
      className="dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <form className="dialog-body" onSubmit={onSubmit}>
        <header className="dialog-head">
          <h2 className="card-title">실행 설정</h2>
          <span className="chip">{ollamaTag}</span>
        </header>

        {settings.loadError && (
          <p className="form-error" role="alert">
            {settings.loadError}
          </p>
        )}
        {!data && !settings.loadError && (
          <p className="muted">설정을 불러오는 중…</p>
        )}

        {data && (
          <>
            <label className="field">
              <span>문맥 길이 (토큰)</span>
              <input
                type="text"
                inputMode="numeric"
                // 답 잘림 안내에서 열었으면 바로 고칠 수 있게 한다
                autoFocus
                placeholder="비워 두면 기본값"
                value={text}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setSaved(false);
                }}
                aria-invalid={parsed?.ok === false}
              />
            </label>
            <div className="filter-row" aria-label="빠른 선택">
              {presetsFor(data.numCtxRange).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`chip chip-btn ${numCtx === p ? 'chip-primary' : ''}`}
                  onClick={() => {
                    setDraft(String(p));
                    setSaved(false);
                  }}
                >
                  {formatContext(p)}
                </button>
              ))}
            </div>
            <p className="muted">
              {data.numCtxRange.min.toLocaleString()}~
              {upperOf(data.numCtxRange).toLocaleString()} 토큰
              {data.numCtxRange.max === null &&
                ' (이 모델의 최대 문맥 길이를 몰라 앱 최대까지 받아요)'}
              . 지금 저장된 값:{' '}
              {data.settings.numCtx === null
                ? `없음(기본값 · ${defaultNote})`
                : data.settings.numCtx.toLocaleString()}
            </p>
            {parsed?.ok === false && (
              <p className="form-error" role="alert">
                {parsed.error}
              </p>
            )}

            <PreviewView preview={preview} />

            <p className="nav-desc">
              해결 대화와 비교 플레이그라운드의 다음 요청부터 써요. 모델
              테스트는 두 모델을 같은 조건으로 재야 해서 쓰지 않아요. 바꾼 직후
              첫 답은 Ollama가 모델을 다시 올리느라 느릴 수 있어요.
            </p>
            <details className="nav-desc">
              <summary>Ollama 환경 변수로 바꿔야 하는 설정</summary>
              <p>
                KV 캐시 양자화(<code>OLLAMA_KV_CACHE_TYPE</code>), Flash
                Attention(<code>OLLAMA_FLASH_ATTENTION</code>), 동시 요청 수(
                <code>OLLAMA_NUM_PARALLEL</code>)는 Ollama 서버 전체에 걸려서
                앱에서 바꾸지 않아요. 바꾸려면 Ollama를 실행할 때 환경 변수로
                지정해 주세요.
              </p>
            </details>

            {settings.saveError && (
              <p className="form-error" role="alert">
                {settings.saveError}
              </p>
            )}
            {saved && !settings.saveError && (
              <p className="muted" role="status">
                저장했어요.
              </p>
            )}
          </>
        )}

        <footer className="dialog-actions">
          {data && data.settings.numCtx !== null && (
            <button
              type="button"
              className="btn"
              disabled={settings.saving}
              onClick={() => void onReset()}
            >
              기본값으로 되돌리기
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
          {data && (
            <button
              type="submit"
              className="btn btn-primary"
              disabled={settings.saving || !parsed?.ok || unchanged}
            >
              {settings.saving ? '저장하는 중…' : '저장'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}

function initialText(
  data: ModelSettingsResponse,
  raiseFrom: number | undefined,
): string {
  const current = data.settings.numCtx;
  if (raiseFrom !== undefined) {
    const suggested = suggestNumCtx(current ?? raiseFrom, data.numCtxRange);
    if (suggested !== null) return String(suggested);
  }
  return current === null ? '' : String(current);
}

function PreviewView({ preview }: { preview: MemoryPreview }) {
  if (preview.state === 'idle') return null;
  if (preview.state === 'loading') {
    return <p className="muted">필요 메모리를 계산하는 중…</p>;
  }
  if (preview.state === 'unavailable') {
    return (
      <p className="muted" role="note">
        {preview.reason}
      </p>
    );
  }
  const e = preview.estimate;
  return (
    <div className="dialog-preview">
      <div className="rec-head">
        <span>
          필요 메모리 {formatGiB(e.requiredBytes)} / 쓸 수 있는 메모리{' '}
          {formatGiB(preview.availableBytes)}
        </span>
        <span className={`chip status-${e.status}`}>
          {STATUS_LABEL[e.status]}
        </span>
      </div>
      <div
        className="usage-bar"
        role="meter"
        aria-label="메모리 사용률"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(e.usagePct))}
      >
        <span
          className={`usage-fill status-${e.status}`}
          style={{ width: `${Math.min(100, e.usagePct)}%` }}
        />
      </div>
      {e.status === 'no' && (
        <p className="form-error" role="alert">
          이 문맥 길이는 메모리가 모자라 실행이 어렵거나 아주 느릴 수 있어요.
          저장은 할 수 있어요.
        </p>
      )}
      {e.status === 'tight' && (
        <p className="muted">
          빠듯해요. 일부 레이어가 CPU로 넘어가 느려질 수 있어요.
        </p>
      )}
    </div>
  );
}
