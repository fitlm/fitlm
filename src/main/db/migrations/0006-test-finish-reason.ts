// 테스트 문항 응답이 끝난 이유를 저장한다(기능명세 F1-6·F5-6, docs/db-schema.md 6.10).
// stop: 끝까지 답함, length: 길이 제한으로 잘림, error: 타임아웃 등으로 응답을 받지 못함.
// 0006 이전 행은 끝난 이유를 모르므로 NULL로 두고, 타임아웃이 남은 행만 error로 채운다.
export const up = `
ALTER TABLE test_results ADD COLUMN finish_reason TEXT
  CHECK (finish_reason IS NULL OR finish_reason IN ('stop', 'length', 'error'));
UPDATE test_results SET finish_reason = 'error' WHERE error IS NOT NULL;
`;
