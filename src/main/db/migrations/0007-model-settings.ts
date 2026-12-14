// 모델 실행 설정(기능명세 F4-6, docs/db-schema.md 6.9). 지금은 문맥 길이(num_ctx)만 저장한다.
// NULL은 기본값(세션 값, 없으면 8,192)을 쓴다는 뜻이다. 모델마다 다른 상한(maxContext)은 앱이 검증한다.
// ollama_tag는 사용자가 처음 저장한 표기 그대로이고, 대소문자·:latest만 다른 태그는 앱이 같은 행으로 찾는다.
export const up = `
CREATE TABLE model_settings (
  ollama_tag TEXT PRIMARY KEY,
  num_ctx INTEGER CHECK (num_ctx IS NULL OR num_ctx >= 1024),
  updated_at TEXT NOT NULL
);
`;
