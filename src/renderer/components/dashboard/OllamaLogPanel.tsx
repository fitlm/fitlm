import { useState } from 'react';
import { useOllamaLogs } from '../../hooks/use-ollama-logs';
import { Card } from '../Page';
import {
  hasOutOfMemory,
  logLevel,
  matchesFilter,
  type LevelFilter,
} from './logs';

const LEVEL_LABEL = { error: 'ERROR', warn: 'WARN', info: '' } as const;

// 대시보드 탭(자원·사용량 / Ollama 로그) 상태. 로그 탭을 붙이는 코드는 이 파일에 모아 둔다
export function useDashboardTab() {
  return useState<'overview' | 'logs'>('overview');
}

// F6-4 Ollama 서버 로그. 모델이 메모리 부족 등으로 뜨지 않을 때 원인을 앱 안에서 본다
export function OllamaLogPanel() {
  const { lines, where, error } = useOllamaLogs();
  const [filter, setFilter] = useState<LevelFilter>('all');
  const [query, setQuery] = useState('');
  const shown = lines.filter((l) => matchesFilter(l, filter, query));

  return (
    <Card title="Ollama 로그">
      {hasOutOfMemory(lines) && (
        <p className="rec-fallback" role="alert">
          로그에 메모리 부족 기록이 있어요. 모델이 내 PC 메모리(VRAM·RAM)에 다
          올라가지 못했을 수 있어요. 더 작은 모델이나 더 낮은 양자화를 쓰거나,
          메모리에 올라간 다른 모델을 내린 뒤 다시 시도해 주세요.
        </p>
      )}
      <div className="filter-row">
        <label>
          레벨
          <select
            value={filter}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'all' || v === 'warn' || v === 'error') setFilter(v);
            }}
          >
            <option value="all">전체</option>
            <option value="warn">경고 이상</option>
            <option value="error">오류만</option>
          </select>
        </label>
        <label>
          검색
          {/* 다른 입력란(테스트 카드 "목적" 등)과 같은 모양을 쓴다 */}
          <span className="key-row">
            <input
              type="search"
              value={query}
              placeholder="예: cuda"
              onChange={(e) => setQuery(e.target.value)}
            />
          </span>
        </label>
        <span className="muted">
          {shown.length}줄 / 전체 {lines.length}줄 · 2초마다 새로 읽어요
        </span>
      </div>
      {where && (
        <p className="nav-desc">
          로그 위치: <code>{where.path}</code>
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!where && !error && <p className="muted">불러오는 중…</p>}
      {where && (
        // column-reverse라 새 줄이 와도 스크롤이 맨 아래(최신)에 붙어 있다
        <div className="log-view" tabIndex={0} aria-label="Ollama 로그 내용">
          <div>
            {shown.length === 0 ? (
              <p className="muted">보여 줄 줄이 없어요.</p>
            ) : (
              shown.map((line, i) => {
                const level = logLevel(line);
                return (
                  <div key={i} className={`log-line log-${level}`}>
                    {LEVEL_LABEL[level] && (
                      <span className="log-badge">{LEVEL_LABEL[level]}</span>
                    )}
                    {line}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
