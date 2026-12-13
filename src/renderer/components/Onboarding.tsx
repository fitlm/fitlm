import { useState } from 'react';
import { useAppStatus } from '../hooks/app-status';
import { GeminiKeyCard, OllamaCard } from '../pages/SettingsPage';
import { HardwareCard } from './HardwareCard';

// shortcut: 끝냈는지를 settings 채널이 아니라 렌더러 localStorage에 둔다(허용 키에 없음), 다른 기기와 맞춰야 하면 settings 키로 옮기기
const DONE_KEY = 'fitlm.onboardingDone';

export function isOnboarded(): boolean {
  return localStorage.getItem(DONE_KEY) === '1';
}

export function markOnboarded() {
  localStorage.setItem(DONE_KEY, '1');
}

// 단계마다 설정 화면의 카드를 그대로 쓴다. 여기서 고친 값은 설정 화면과 같은 곳에 저장된다
const STEPS = [
  {
    title: '내 PC 사양 확인',
    desc: '이 사양으로 실행할 수 있는 모델을 골라 드려요. 자동 감지 결과가 다르거나 감지에 동의하지 않았다면 아래에서 직접 입력해 주세요.',
    Body: HardwareCard,
  },
  {
    title: 'Ollama 연결',
    desc: '로컬 모델을 받고 실행하려면 Ollama가 필요해요. 지금 없으면 나중에 설치해도 돼요.',
    Body: OllamaCard,
  },
  {
    title: 'Gemini 키 (선택)',
    desc: '키를 넣으면 Gemini와 상담하고 더 정확한 추천을 받을 수 있어요. 건너뛰면 앱 규칙으로 추천해요.',
    Body: GeminiKeyCard,
  },
] as const;

// 첫 실행 화면 (F3-1 온보딩): 사양 확인 → Ollama → Gemini 키 3단계를 마치면 본 화면으로 간다
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0);
  const { gemini } = useAppStatus();
  const { title, desc, Body } = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <div className="onboarding">
      <div className="onboarding-body">
        <header className="brand">
          <span className="brand-mark" aria-hidden="true">
            FL
          </span>
          <div>
            <h1>FitLM에 오신 걸 환영해요</h1>
            <p className="nav-desc">
              내 PC에 맞는 로컬 LLM을 추천하고 직접 비교해 골라 드려요. 시작
              전에 세 가지만 확인할게요.
            </p>
          </div>
        </header>

        <ol className="stage-bar" aria-label="첫 실행 단계">
          {STEPS.map((s, i) => (
            <li key={s.title} aria-current={i === step ? 'step' : undefined}>
              <span className="chip">
                {i + 1}. {s.title}
              </span>
            </li>
          ))}
        </ol>

        <h2>
          {step + 1}/{STEPS.length} · {title}
        </h2>
        <p className="nav-desc">{desc}</p>
        <Body />

        <div className="onboarding-actions">
          {step > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => setStep(step - 1)}
            >
              이전
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={last ? onDone : () => setStep(step + 1)}
          >
            {!last
              ? '다음'
              : gemini?.configured
                ? '시작하기'
                : '키 없이 시작하기'}
          </button>
        </div>
      </div>
    </div>
  );
}

// 동의를 받기 전에 온보딩을 마친 사용자(이전 버전)에게 한 번 띄운다. 답하면 본 화면으로 간다
export function ConsentGate({ onDone }: { onDone: () => void }) {
  return (
    <div className="onboarding">
      <div className="onboarding-body">
        <header className="brand">
          <span className="brand-mark" aria-hidden="true">
            FL
          </span>
          <div>
            <h1>PC 사양 확인 전에 동의가 필요해요</h1>
            <p className="nav-desc">
              이제 하드웨어 정보를 수집하기 전에 동의를 받아요. 동의하지 않아도
              사양을 직접 입력해 계속 쓸 수 있어요.
            </p>
          </div>
        </header>
        <HardwareCard onConsentAnswered={onDone} />
      </div>
    </div>
  );
}
