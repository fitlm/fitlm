import { Placeholder } from '../components/Page';

// 기능명세서 8장 화면: 왼쪽 세션 목록, 위 단계 표시줄, 가운데 대화, 아래 입력창
const STAGES = ['상담', '비교', '해결'] as const;

export function ChatPage() {
  const currentStage: (typeof STAGES)[number] = '상담';

  return (
    <div className="chat">
      <aside className="card chat-sessions" aria-label="대화 세션">
        <button type="button" className="btn btn-primary">
          새 대화
        </button>
        <Placeholder minHeight={320}>
          세션 목록 (F5-1)
          <br />
          제목 · 단계 배지 · 사용 모델 · 수정 시각
        </Placeholder>
      </aside>

      <section className="card chat-body" aria-label="대화">
        <ol className="stage-bar" aria-label="진행 단계">
          {STAGES.map((stage, i) => (
            <li
              key={stage}
              aria-current={stage === currentStage ? 'step' : undefined}
            >
              <span className="chip">{stage}</span>
              {i < STAGES.length - 1 && <span aria-hidden="true"> → </span>}
            </li>
          ))}
        </ol>

        <div className="chat-messages">
          <Placeholder minHeight={240}>
            메시지 목록 (F5-2 · F5-4)
            <br />
            답한 주체 배지(Gemini / 모델 · 내 PC), 단계 구분선
            <br />
            비교 단계 카드: 추천 후보(F1-3) · 설치 진행률(F4-4) · 테스트
            진행률(F1-6) · A/B 비교(F1-7) · 최종 결정(F1-8)
          </Placeholder>
        </div>

        <p className="chat-notice">이 단계의 대화는 Gemini로 전송됩니다</p>
        <div className="chat-input">
          <textarea
            aria-label="메시지 입력"
            placeholder="풀고 싶은 문제를 적어 주세요"
          />
          <button type="button" className="btn btn-primary">
            보내기
          </button>
        </div>
      </section>
    </div>
  );
}
