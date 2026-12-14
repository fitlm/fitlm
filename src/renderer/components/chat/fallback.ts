import type { FallbackReason } from '../../../shared/ipc';
import { errorMessage } from '../../error-messages';

// Gemini를 못 쓴 이유를 사용자 문구로 (기능명세 5장 fallbackReason 표 "화면 처리")
const REASON_TEXT: Record<FallbackReason, string> = {
  NO_KEY:
    'Gemini 키가 없어요. 설정에서 키를 넣으면 더 정확한 결과를 받을 수 있어요.',
  OFFLINE: '인터넷에 연결되어 있지 않아요.',
  KEY_INVALID: 'Gemini가 키를 거부했어요. 설정에서 키를 다시 입력해 주세요.',
  // 429(한도 초과)와 503(Gemini 서버 혼잡)이 같은 코드로 온다. 실제로는 503이 훨씬 잦아 둘 다 말한다
  RATE_LIMITED:
    'Gemini 서버가 붐비거나 요청 한도를 넘었어요. 잠시 후 다시 시도해 주세요.',
  TIMEOUT: 'Gemini가 30초 안에 답하지 않았어요. 다시 시도해 주세요.',
  BAD_RESPONSE: 'Gemini 응답 형식이 맞지 않았어요.',
};

// 메시지 error에는 fallbackReason 말고도 OLLAMA_TIMEOUT 같은 에러 코드가 온다
export function reasonText(code: string): string {
  const byCode: Record<string, string> = REASON_TEXT;
  return Object.hasOwn(byCode, code) ? byCode[code] : errorMessage(code);
}
