import type { ChatStage } from '../../hooks/use-chat';

export const STAGES: ChatStage[] = ['consult', 'compare', 'solve'];

export const STAGE_LABEL: Record<ChatStage, string> = {
  consult: '상담',
  compare: '비교',
  solve: '해결',
};

// 입력창 위 안내 (기능명세서 8장 "화면")
export const STAGE_NOTICE: Record<ChatStage, string> = {
  consult: '이 단계의 대화는 Gemini로 전송됩니다',
  compare: '후보 모델을 설치하고 테스트하는 단계예요',
  solve: '이 대화는 내 PC에서만 처리됩니다',
};
