// IpcResult ok:false의 code를 사용자 문구로 바꾼다. 문구는 기능명세서 11장 "화면 처리"를 따른다
const MESSAGES: Record<string, string> = {
  GEMINI_KEY_INVALID:
    'Gemini가 키를 받아들이지 않았어요. 키를 다시 확인해 주세요.',
  HARDWARE_DETECT_FAILED:
    'PC 사양을 자동으로 확인하지 못했어요. 아래에서 GPU를 직접 골라 주세요.',
  HARDWARE_CONSENT_REQUIRED:
    '하드웨어 정보 수집에 동의하지 않아 자동 감지를 하지 않았어요. GPU와 메모리를 직접 입력해 주세요.',
  GPU_NOT_FOUND:
    '고른 GPU를 찾지 못했어요. 목록을 새로 불러왔으니 다시 골라 주세요.',
  NETWORK_UNAVAILABLE:
    '인터넷에 연결하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.',
  UPSTREAM_RATE_LIMITED: '요청 한도를 넘었어요. 잠시 후 다시 시도해 주세요.',
  SECURE_STORAGE_UNAVAILABLE:
    '이 PC에서는 키를 안전하게 저장할 수 없어요. Gemini 없이 기본 규칙으로 추천을 계속 쓸 수 있어요.',
  OLLAMA_UNAVAILABLE: 'Ollama가 꺼져 있거나 설치되어 있지 않아요.',
  OLLAMA_TIMEOUT: '로컬 모델이 제때 답하지 않았어요. 다시 시도해 주세요.',
  VALIDATION_ERROR: '입력값을 다시 확인해 주세요.',
  MODEL_NOT_FOUND: '이 모델을 기준 데이터에서 찾지 못했어요.',
  FILE_NOT_FOUND: '파일을 찾지 못했거나 읽을 수 없어요. 다시 골라 주세요.',
  SNAPSHOT_NOT_FOUND:
    '스냅샷을 찾지 못했어요. 비교할 스냅샷을 다시 골라 주세요.',
  GEMINI_NOT_CONFIGURED:
    '상담을 시작하려면 설정에서 Gemini API 키를 먼저 입력해 주세요.',
  SESSION_NOT_FOUND: '대화를 찾지 못했어요. 목록을 새로 불러왔어요.',
  CHAT_BUSY: '답을 만드는 중이에요. 끝난 뒤 다시 보내 주세요.',
  CHAT_STAGE_INVALID:
    '지금 단계에서는 할 수 없어요. 상담을 조금 더 이어 주세요.',
  LOCAL_MODEL_BUSY:
    '다른 작업이 로컬 모델을 쓰고 있어요. 끝난 뒤 다시 시도해 주세요.',
  TEST_MODEL_NOT_INSTALLED: '이 모델이 아직 설치되지 않았어요.',
  TEST_RUN_IN_PROGRESS:
    '다른 테스트가 이미 실행 중이에요. 끝나거나 취소한 뒤 다시 시도해 주세요.',
  TEST_RUN_NOT_FOUND: '테스트 결과를 찾지 못했어요.',
  RECOMMENDATION_NOT_FOUND: '추천 기록을 찾지 못했어요. 다시 추천받아 주세요.',
  DISK_SPACE_INSUFFICIENT:
    '디스크 공간이 부족해 모델을 받을 수 없어요. 공간을 비운 뒤 다시 시도해 주세요.',
  INSTALLED_NOT_FOUND:
    'Ollama에 이미 없는 모델이에요. 설치 목록을 새로 불러왔어요.',
  MODEL_PULL_IN_PROGRESS:
    '이 모델을 받는 중이에요. 받기가 끝나거나 취소한 뒤 다시 시도해 주세요.',
  MODEL_NOT_REMOVABLE: '이 모델은 여기서 지울 수 없어요.',
};

const FALLBACK = '문제가 생겼어요. 잠시 후 다시 시도해 주세요.';

export function errorMessage(code: string): string {
  return MESSAGES[code] ?? FALLBACK;
}
