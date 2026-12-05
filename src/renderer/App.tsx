import { useState } from 'react';
import { ChatPage } from './pages/ChatPage';
import { DashboardPage } from './pages/DashboardPage';
import { InstalledPage } from './pages/InstalledPage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { ModelsPage } from './pages/ModelsPage';
import { SettingsPage } from './pages/SettingsPage';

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
  const [current, setCurrent] = useState<NavId>('chat');
  const active = NAV_ITEMS.find((item) => item.id === current) ?? NAV_ITEMS[0];

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            FL
          </span>
          <div>
            <div className="brand-name">FitLM</div>
            <div className="brand-desc">
              내 PC 사양에 맞는 로컬 LLM 추천 · 테스트 · 관리
            </div>
          </div>
        </div>
        {/* 상태 칩은 F1-5(ollama:status) 훅을 붙일 자리 */}
        <div className="header-status">
          <span className="chip">Ollama 확인 전</span>
          <span className="chip">Gemini 키 확인 전</span>
        </div>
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
