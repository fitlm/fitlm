import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CompareModelResult } from '../../../shared/ipc';
import { errorMessage } from '../../error-messages';
import {
  PROMPT_MAX_LENGTH,
  useInstalledTags,
  usePlayground,
  type PlaygroundOutput,
} from '../../hooks/use-playground';
import { MessageText } from './MessageText';

const dash = <span className="muted">-</span>;

// F1-10 비교 플레이그라운드. 직접 쓴 질문 하나를 두 모델에 보내 답을 나란히 본다(결과는 저장하지 않음).
// preferredTags(이번 추천 후보)가 설치돼 있으면 처음 선택으로 쓴다
export function PlaygroundPanel({
  preferredTags,
}: {
  preferredTags: string[];
}) {
  const installed = useInstalledTags();
  const pg = usePlayground();
  const [picked, setPicked] = useState<[string, string] | null>(null);
  const [prompt, setPrompt] = useState('');
  const [system, setSystem] = useState('');

  const tags = installed.tags ?? [];
  const defaults = [
    ...new Set([...preferredTags.filter((t) => tags.includes(t)), ...tags]),
  ];
  const [a, b] = picked ?? [defaults[0] ?? '', defaults[1] ?? ''];
  const run = pg.run;
  const busy = pg.starting || pg.running;
  const canSend = !busy && a !== '' && b !== '' && a !== b && !!prompt.trim();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (canSend) void pg.send([a, b], prompt, system);
  }

  if (installed.error)
    return (
      <p className="form-error" role="alert">
        {installed.error}
      </p>
    );
  if (!installed.tags) return <p className="muted">설치 모델을 불러오는 중…</p>;
  if (tags.length < 2)
    return (
      <p className="muted">
        Ollama로 설치한 모델이 2개 있어야 비교할 수 있어요. 설치 모델 화면에서
        받아 주세요.
      </p>
    );

  const pick = (slot: 0 | 1) => (
    <label>
      {slot === 0 ? 'A' : 'B'}
      <select
        value={slot === 0 ? a : b}
        disabled={busy}
        onChange={(e) =>
          setPicked(slot === 0 ? [e.target.value, b] : [a, e.target.value])
        }
      >
        {tags.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="rec-card">
      <p className="nav-desc">
        같은 질문을 두 모델에 보내 답을 나란히 봐요. 메모리 때문에 A가 끝난 뒤
        B가 시작하고, 결과는 저장하지 않아요. 모두 내 PC에서만 처리돼요.
      </p>
      <form className="playground-form" onSubmit={onSubmit}>
        <div className="filter-row">
          {pick(0)}
          {pick(1)}
          {a === b && (
            <span className="form-error">서로 다른 모델을 골라 주세요.</span>
          )}
        </div>
        <textarea
          aria-label="질문"
          placeholder="두 모델에 보낼 질문"
          value={prompt}
          maxLength={PROMPT_MAX_LENGTH}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <details>
          <summary>시스템 지시문 (선택)</summary>
          <textarea
            aria-label="시스템 지시문"
            placeholder="예: 한국어로 짧게 답해 줘"
            value={system}
            maxLength={PROMPT_MAX_LENGTH}
            disabled={busy}
            onChange={(e) => setSystem(e.target.value)}
          />
        </details>
        <div className="filter-row">
          {busy ? (
            <button type="button" className="btn" onClick={pg.cancel}>
              멈추기
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!canSend}
            >
              두 모델에 보내기
            </button>
          )}
          <span className="muted">
            {prompt.length.toLocaleString()} /{' '}
            {PROMPT_MAX_LENGTH.toLocaleString()}자
          </span>
        </div>
      </form>
      {pg.error && (
        <p className="form-error" role="alert">
          {pg.error}
        </p>
      )}

      {run && (
        <div className="rec-grid">
          {run.tags.map((tag, i) => (
            <Column
              key={tag}
              tag={tag}
              output={pg.outputs[tag]}
              // 앞 모델의 done 조각이 오기 전까지 두 번째 모델은 대기 상태다
              waiting={i > 0 && !pg.outputs[run.tags[0]]?.result}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const END_LABEL: Record<CompareModelResult['finishReason'], string | null> = {
  stop: null,
  length: '잘림',
  cancelled: '멈춤',
  error: '실패',
};

function Column({
  tag,
  output,
  waiting,
}: {
  tag: string;
  output: PlaygroundOutput | undefined;
  waiting: boolean;
}) {
  const r = output?.result ?? null;
  const label = r ? END_LABEL[r.finishReason] : null;
  return (
    <article className="rec-item" aria-live="polite">
      <header className="rec-head">
        <strong>{tag}</strong>
        {label ? (
          <span className="chip status-tight">{label}</span>
        ) : (
          <span className="chip">
            {r ? '완료' : waiting ? '대기' : '생성 중'}
          </span>
        )}
      </header>
      {waiting && !output?.text && !r ? (
        <p className="muted">앞 모델 생성이 끝나면 시작해요.</p>
      ) : output?.text ? (
        <MessageText text={output.text} />
      ) : (
        !r && <p className="muted">답을 기다리는 중…</p>
      )}
      {r?.finishReason === 'length' && (
        <p className="msg-error" role="note">
          답이 길이 제한으로 끊겼어요.
        </p>
      )}
      {r?.error && (
        <p className="msg-error" role="alert">
          {errorMessage(r.error)}
        </p>
      )}
      {r && <Metrics result={r} />}
    </article>
  );
}

function Metrics({ result: r }: { result: CompareModelResult }) {
  const sec = (ms: number | null) =>
    ms === null ? dash : `${(ms / 1000).toFixed(1)}초`;
  return (
    <dl className="trace-list">
      <div className="trace-row">
        <dt>입력 / 생성 토큰</dt>
        <dd>
          {r.promptTokens ?? dash} / {r.completionTokens ?? dash}
        </dd>
      </div>
      <div className="trace-row">
        <dt title="요청을 보낸 뒤 첫 토큰이 올 때까지. 모델을 메모리에 올리는 시간이 들어 있어요">
          첫 토큰까지
        </dt>
        <dd>{sec(r.ttftMs)}</dd>
      </div>
      <div className="trace-row">
        <dt>응답 시간 (전체)</dt>
        <dd>{sec(r.latencyMs)}</dd>
      </div>
      <div className="trace-row">
        <dt>생성 속도 (토큰/초)</dt>
        <dd>{r.tokensPerSec ?? dash}</dd>
      </div>
    </dl>
  );
}
