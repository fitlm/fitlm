import { useState } from 'react';
import {
  ConsentGate,
  Onboarding,
  isOnboarded,
  markOnboarded,
} from './components/Onboarding';
import { AppStatusProvider, useAppStatus } from './hooks/app-status';
import { useHardwareConsentAsked } from './hooks/use-hardware';
import { ChatPage } from './pages/ChatPage';
import { DashboardPage } from './pages/DashboardPage';
import { InstalledPage } from './pages/InstalledPage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { ModelsPage } from './pages/ModelsPage';
import { SettingsPage } from './pages/SettingsPage';
import logo from './assets/logo.png';

// 라우터 없이 상태 하나로 화면을 바꾼다. 데스크탑 앱이라 URL이 필요 없다
const NAV_ITEMS = [
  { id: 'chat', label: '챗봇', desc: '상담 · 비교 · 해결', Page: ChatPage },
  {
    id: 'dashboard',
    label: '대시보드',
    desc: '자원 · 실행 중인 모델',
    Page: DashboardPage,
  },
  { id: 'models', label: '모델 탐색', desc: '목록 · 상세', Page: ModelsPage },
  {
    id: 'installed',
    label: '설치 모델',
    desc: '설치 · 삭제 · 실행 설정',
    Page: InstalledPage,
  },
  {
    id: 'leaderboard',
    label: '리더보드',
    desc: '스냅샷 비교',
    Page: LeaderboardPage,
  },
  {
    id: 'settings',
    label: '설정',
    desc: '내 PC · Gemini 키',
    Page: SettingsPage,
  },
] as const;

type NavId = (typeof NAV_ITEMS)[number]['id'];

export function App() {
  return (
    <AppStatusProvider>
      <Shell />
    </AppStatusProvider>
  );
}

function Shell() {
  const [current, setCurrent] = useState<NavId>('chat');
  const [onboarded, setOnboarded] = useState(isOnboarded);
  const consent = useHardwareConsentAsked();
  const active = NAV_ITEMS.find((item) => item.id === current) ?? NAV_ITEMS[0];

  // 첫 실행이면 본 화면 대신 온보딩을 보여 주고, 끝내면 챗봇 화면으로 간다
  if (!onboarded)
    return (
      <Onboarding
        onDone={() => {
          markOnboarded();
          setOnboarded(true);
          setCurrent('chat');
        }}
      />
    );

  // 온보딩 1단계에서 답하지 않고 넘어갔거나 동의를 받기 전 버전에서 온 사용자
  if (consent.asked === false)
    return <ConsentGate onDone={consent.markAsked} />;

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <img className="brand-mark" src={logo} alt="" />
          <div>
            <div className="brand-name">FitLM</div>
            <div className="brand-desc">
              내 PC 사양에 맞는 로컬 LLM 추천 · 테스트 · 관리
            </div>
          </div>
        </div>
        <HeaderStatus onOpenSettings={() => setCurrent('settings')} />
      </header>

      <nav className="sidebar" aria-label="주 메뉴">
        <ul className="nav-list">
          {NAV_ITEMS.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="nav-item"
                aria-current={item.id === current ? 'page' : undefined}
                onClick={() => setCurrent(item.id)}
              >
                <span className="nav-label">{item.label}</span>
                <span className="nav-desc">{item.desc}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <main className="main">
        <active.Page />
      </main>
    </div>
  );
}

// 상단 상태 표시줄: Ollama 연결됨 / 꺼짐 / 미설치 (F1-5), Gemini 키 유무 (F1-9). 누르면 설정으로 간다
function HeaderStatus({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { ollama, ollamaError, gemini } = useAppStatus();

  const ollamaLabel = ollamaError
    ? 'Ollama 확인 실패'
    : ollama === null
      ? 'Ollama 확인 중'
      : ollama.running
        ? `Ollama 연결됨${ollama.version ? ` · ${ollama.version}` : ''}`
        : ollama.installed
          ? 'Ollama 꺼짐'
          : 'Ollama 미설치';
  const ollamaOk = ollama?.running === true;

  const geminiLabel =
    gemini === null
      ? 'Gemini 확인 중'
      : gemini.configured
        ? 'Gemini 키 있음'
        : 'Gemini 키 없음';

  return (
    <div className="header-status">
      <button
        type="button"
        className={`chip chip-btn ${ollamaOk ? 'chip-local' : 'status-tight'}`}
        onClick={onOpenSettings}
      >
        {ollamaLabel}
      </button>
      <button
        type="button"
        className={`chip chip-btn ${gemini?.configured ? 'chip-primary' : ''}`}
        onClick={onOpenSettings}
      >
        {geminiLabel}
      </button>
    </div>
  );
}
