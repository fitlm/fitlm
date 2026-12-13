import { reasonText } from './fallback';
import type {
  TestItemResult,
  TestModelSummary,
  TestRunId,
} from '../../../shared/ipc';
import { useTestRun } from '../../hooks/use-test-run';
import { leaderTag } from './leader';

const STATUS_LABEL = {
  running: '테스트 중',
  done: '완료',
  cancelled: '멈춤',
  failed: '실패',
} as const;

const dash = <span className="muted">-</span>;

// 대화 안의 A/B 비교 카드 (F1-6 진행률 · F1-7 비교). onDecide가 있으면 끝난 뒤 최종 결정(F1-8) 버튼을 둔다
export function CompareCard({
  runId,
  onDecide,
}: {
  runId: TestRunId;
  onDecide?: (runId: TestRunId) => void;
}) {
  const { result, progress, error } = useTestRun(runId);

  if (error)
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  if (!result) return <p className="muted">테스트 결과를 불러오는 중…</p>;

  const leader = result.status === 'done' ? leaderTag(result.models) : null;
  const custom = result.mode === 'custom';
  // 진행 이벤트가 오기 전이면 모델 목록이 비어 있을 수 있어 진행률 쪽 태그도 함께 보여 준다
  const tags = [
    ...new Set([
      ...result.models.map((m) => m.ollamaTag),
      ...Object.keys(progress),
    ]),
  ];
  const byTag = new Map(result.models.map((m) => [m.ollamaTag, m]));

  return (
    <div className="rec-card">
      <div className="rec-head">
        <span>
          <span className="chip chip-primary">
            {custom ? '맞춤 테스트' : '기본 테스트'}
          </span>{' '}
          <span className="chip">{STATUS_LABEL[result.status]}</span>
        </span>
        <span className="nav-desc">목적: {result.purpose}</span>
      </div>
      {custom && (
        <p className="nav-desc">
          맞춤 테스트는 Gemini가 채점해서 정답 비교보다 덜 객관적일 수 있어요.
        </p>
      )}
      {result.fallbackReason && (
        <p className="rec-fallback" role="note">
          맞춤 테스트를 못 해 기본 테스트로 바꿨어요.{' '}
          {reasonText(result.fallbackReason)}
        </p>
      )}

      <div className="rec-grid">
        {tags.map((tag) => {
          const m = byTag.get(tag);
          const p = progress[tag];
          return (
            <article key={tag} className="rec-item">
              <header className="rec-head">
                <strong>{tag}</strong>
                {tag === leader && <span className="chip status-ok">우세</span>}
              </header>
              {result.status === 'running' && p && (
                <Progress done={p.done} total={p.total} />
              )}
              {m && <Metrics summary={m} />}
            </article>
          );
        })}
      </div>
      {byTag.size > 0 && (
        <p className="nav-desc">
          응답 시간은 답 길이에 따라 달라져요. 짧게 답한 모델은 생성 속도가
          느려도 응답 시간이 짧게 나올 수 있어요.
        </p>
      )}

      {result.items.length > 0 && <ItemsByQuestion items={result.items} />}

      {onDecide && result.status === 'done' && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onDecide(runId)}
        >
          최종 결정
        </button>
      )}
    </div>
  );
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <>
      <div
        className="usage-bar"
        role="progressbar"
        aria-label="테스트 진행률"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span className="usage-fill status-ok" style={{ width: `${pct}%` }} />
      </div>
      <div className="nav-desc">
        문항 {done} / {total}
      </div>
    </>
  );
}

function Metrics({ summary: m }: { summary: TestModelSummary }) {
  return (
    <dl className="trace-list">
      <div className="trace-row">
        <dt>평균 점수</dt>
        <dd>{m.avgScore ?? dash} / 10</dd>
      </div>
      <div className="trace-row">
        <dt>정답</dt>
        <dd>
          {m.correct} / {m.total} ({m.accuracyPct}%)
        </dd>
      </div>
      <div className="trace-row">
        <dt title="요청을 보낸 뒤 답이 끝날 때까지. 답이 짧을수록 짧아요">
          평균 응답 시간 (전체)
        </dt>
        <dd>
          {m.avgLatencyMs === null
            ? dash
            : `${(m.avgLatencyMs / 1000).toFixed(1)}초`}
        </dd>
      </div>
      <div className="trace-row">
        <dt title="답을 만드는 동안의 속도. 답 길이와 관계없이 모델 자체의 빠르기예요">
          생성 속도 (토큰/초)
        </dt>
        <dd>{m.avgTokensPerSec ?? dash}</dd>
      </div>
      {m.truncated > 0 && (
        <div className="trace-row">
          <dt title="길이 제한에 걸려 답이 중간에 끊긴 문항이에요. 끊긴 답은 점수가 낮게 나올 수 있어요">
            잘린 응답
          </dt>
          <dd>
            <span className="chip status-tight">{m.truncated}개</span>
          </dd>
        </div>
      )}
    </dl>
  );
}

// 같은 문항에 대한 모델별 응답과 점수를 나란히 본다
function ItemsByQuestion({ items }: { items: TestItemResult[] }) {
  const groups = new Map<string, TestItemResult[]>();
  for (const item of items) {
    groups.set(item.itemId, [...(groups.get(item.itemId) ?? []), item]);
  }
  return (
    <details>
      <summary>문항별 응답 보기 ({groups.size}개)</summary>
      {[...groups].map(([itemId, answers], i) => (
        <section key={itemId} className="rec-item">
          <strong>
            {i + 1}. {answers[0]?.question ?? itemId}
          </strong>
          <div className="rec-grid">
            {answers.map((a) => (
              <div key={a.ollamaTag}>
                <div className="rec-head">
                  <span className="nav-desc">{a.ollamaTag}</span>
                  {/* 0006 이전에 돌린 문항은 finishReason이 null이라 표시하지 않는다 */}
                  {a.finishReason === 'length' && (
                    <span className="chip status-tight">잘림</span>
                  )}
                  <span className="chip">
                    {a.error
                      ? '시간 초과'
                      : a.score === null
                        ? '채점 없음'
                        : `${a.score}점`}
                  </span>
                </div>
                <p className="msg-text">{a.responseText ?? ''}</p>
                {a.judgeReason && <p className="rec-reason">{a.judgeReason}</p>}
              </div>
            ))}
          </div>
        </section>
      ))}
    </details>
  );
}
