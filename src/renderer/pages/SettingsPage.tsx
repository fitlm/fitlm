import { useState } from 'react';
import type { FormEvent } from 'react';
import { HardwareCard } from '../components/HardwareCard';
import { Card, PageHeader } from '../components/Page';
import { useAppStatus } from '../hooks/app-status';
import { useExplainModel } from '../hooks/use-explain-model';
import { API_KEY_MAX_LENGTH, useGeminiKey } from '../hooks/use-gemini-key';

export function SettingsPage() {
  return (
    <div className="page">
      <PageHeader
        title="설정"
        description="내 PC 사양과 Gemini 연동을 관리합니다."
      />
      <GeminiKeyCard />
      <OllamaCard />
      <HardwareCard />
      <ExplainModelCard />
    </div>
  );
}

// 규칙 추천 카드의 "왜 이 모델인가" 설명을 만들 로컬 모델(F1-4). 고르면 바로 저장한다
function ExplainModelCard() {
  const explain = useExplainModel();
  // 저장된 모델이 지워졌어도 목록에서 보이게 한다
  const tags =
    explain.value && !explain.tags.includes(explain.value)
      ? [explain.value, ...explain.tags]
      : explain.tags;

  return (
    <Card title="추천 설명 모델">
      <p className="nav-desc">
        Gemini 키 없이 받은 추천에 설명을 붙일 때 쓰는 로컬 모델이에요. 자동이면
        설치된 모델 중 가장 작은 것을 써요.
      </p>
      <div className="filter-row">
        <label>
          모델
          <select
            value={explain.value ?? ''}
            disabled={explain.value === undefined}
            onChange={(e) => void explain.save(e.target.value || null)}
          >
            <option value="">자동 (가장 작은 모델)</option>
            {tags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>
        {explain.saved && (
          <span className="nav-desc" role="status">
            저장했어요
          </span>
        )}
      </div>
      {explain.error && (
        <p className="form-error" role="alert">
          {explain.error}
        </p>
      )}
    </Card>
  );
}

// 기능명세서 5장 "보내는 정보". 키 입력란 옆에 보여 주고, 키 저장을 동의로 본다
const SENT_INFO = [
  '어떤 모델을 찾는지: 쓰려는 용도, 언어, 한 번에 다룰 글 길이(문맥 길이)',
  '내 PC가 감당할 수 있는 정도: 모델에 쓸 수 있는 메모리 크기와 종류, RAM 용량, GPU 이름, OS 종류',
  '추천 후보 모델: 이름, 크기, 지원 언어, 양자화, 필요한 메모리와 내 PC에서 차지하는 비율, 실행 가능 판정, LMArena 점수',
  '최종 모델을 고를 때: 모델별 테스트 점수, 맞힌 문항 수, 응답 시간, 생성 속도 같은 요약 숫자만',
  '상담 단계에서 내가 쓴 메시지와 Gemini의 답',
  '맞춤 테스트를 할 때: 상담에서 정리한 문제 요약, 그리고 채점을 위해 Gemini가 낸 문항과 그 문항에 대한 로컬 모델의 답',
];

// 5장 "보내는 정보"의 보내지 않는 항목. 사용자가 걱정할 만한 것을 따로 짚어 준다
const NOT_SENT_INFO = [
  'CPU 모델명, 파일 위치 같은 사용자 경로, 기기를 알아볼 수 있는 식별자',
  '기본 테스트의 문항과 모델 답 원문 (최종 결정에는 점수 요약만 보내요)',
  '해결 단계 대화 (로컬 모델로 넘어간 뒤의 대화는 내 PC 밖으로 나가지 않아요)',
];

export function GeminiKeyCard() {
  const { gemini, geminiError } = useAppStatus();
  const { saving, error, save, clear } = useGeminiKey();
  const [apiKey, setApiKey] = useState('');

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    // 저장에 성공하면 입력란을 비워 키 원문이 화면에 남지 않게 한다. 실패하면 고칠 수 있게 둔다
    const ok = await save(apiKey);
    if (ok) setApiKey('');
  }

  function onClear() {
    if (
      window.confirm(
        'Gemini 키를 지울까요? 지우면 바로 기본 규칙으로 추천하고 상담 대화를 쓸 수 없어요.',
      )
    )
      void clear();
  }

  const cannotStore = gemini !== null && !gemini.encryptionAvailable;

  return (
    <Card title="Gemini API 키">
      <div className="settings-grid">
        <div className="settings-main">
          {gemini === null && !geminiError && (
            <p className="muted">상태를 확인하는 중…</p>
          )}
          {geminiError && (
            <p className="form-error" role="alert">
              {geminiError}
            </p>
          )}

          {gemini?.configured ? (
            <div className="key-saved">
              <span className="chip chip-local">키 저장됨</span>
              <p className="muted">
                Gemini 상담과 추천을 쓸 수 있어요. 키는 이 PC에 암호화되어
                저장되고 다시 보여 주지 않아요.
              </p>
              <button type="button" className="btn" onClick={onClear}>
                키 지우기
              </button>
            </div>
          ) : (
            gemini && (
              <form className="key-form" onSubmit={onSubmit}>
                <label htmlFor="gemini-key">API 키</label>
                <div className="key-row">
                  <input
                    id="gemini-key"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Google AI Studio에서 발급한 키"
                    value={apiKey}
                    maxLength={API_KEY_MAX_LENGTH}
                    disabled={saving || cannotStore}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saving || cannotStore || !apiKey.trim()}
                  >
                    {saving ? '확인하는 중…' : '확인하고 저장'}
                  </button>
                </div>
                <p className="muted">
                  저장하기 전에 Gemini에 키가 유효한지 확인해요. 키를 저장하면
                  오른쪽 정보를 Gemini로 보내는 데 동의한 것으로 봐요.
                </p>
              </form>
            )
          )}

          {cannotStore && (
            <p className="form-error" role="alert">
              이 PC에서는 키를 안전하게 저장할 수 없어요. Gemini 없이 기본
              규칙으로 추천을 계속 쓸 수 있어요.
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <aside className="sent-info" aria-label="Gemini로 보내는 정보">
          <h3>Gemini로 보내는 정보</h3>
          <ul>
            {SENT_INFO.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <h3>보내지 않는 정보</h3>
          <ul>
            {NOT_SENT_INFO.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="muted">
            이 목록 밖의 정보는 보내지 않아요. 보낸 요청은 Google 서버에
            저장하지 말라고 표시해서 보내요. 키를 지우면 그때부터 아무것도
            보내지 않아요.
          </p>
        </aside>
      </div>
    </Card>
  );
}

export function OllamaCard() {
  const {
    ollama,
    ollamaError,
    ollamaChecking,
    refreshOllama,
    openOllamaDownload,
  } = useAppStatus();

  return (
    <Card title="Ollama">
      <div className="ollama-row">
        <div>
          {ollama === null && !ollamaError && (
            <p className="muted">연결을 확인하는 중…</p>
          )}
          {ollama?.running && (
            <p>
              <span className="chip chip-local">연결됨</span>{' '}
              {ollama.version && `버전 ${ollama.version}`}
            </p>
          )}
          {ollama && !ollama.running && ollama.installed && (
            <p>
              <span className="chip status-tight">꺼짐</span> Ollama가 설치되어
              있지만 실행 중이 아니에요. Ollama를 실행한 뒤 다시 확인해 주세요.
            </p>
          )}
          {ollama && !ollama.installed && (
            <p>
              <span className="chip status-tight">미설치</span> 로컬 모델을
              실행하려면 Ollama가 필요해요.
            </p>
          )}
          {ollamaError && (
            <p className="form-error" role="alert">
              {ollamaError}
            </p>
          )}
        </div>
        <div className="ollama-actions">
          {ollama && !ollama.installed && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void openOllamaDownload()}
            >
              Ollama 받기
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={ollamaChecking}
            onClick={() => void refreshOllama()}
          >
            {ollamaChecking ? '확인하는 중…' : '다시 확인'}
          </button>
        </div>
      </div>
    </Card>
  );
}
