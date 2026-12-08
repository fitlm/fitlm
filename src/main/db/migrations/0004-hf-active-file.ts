// 수동 등록(F4-2) hf 행도 Ollama 행(installed_models_active_tag)처럼 파일 하나에 활성 행 하나만 둔다.
// 이전 앱은 같은 파일을 다시 등록하면 새 행을 만들었다. 중복이 남은 DB에서 인덱스부터 만들면
// 마이그레이션이 실패해 앱이 user.db를 쓰지 못하므로, 경로마다 가장 최근 행만 남기고 나머지는 removed_at을 찍는다.
// 지우지 않는 이유: 설치 이력이다. 기존 경로 문자열은 SQL로 실제 경로를 풀 수 없어 그대로 둔다.
// 인덱스의 WHERE는 installed-repository.ts upsert의 ON CONFLICT … WHERE와 항 순서까지 같아야 한다.
export const up = `
UPDATE installed_models
   SET removed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE source = 'hf' AND removed_at IS NULL
   AND id NOT IN (
     SELECT MAX(id) FROM installed_models
      WHERE source = 'hf' AND removed_at IS NULL
      GROUP BY file_path
   );
CREATE UNIQUE INDEX installed_models_active_file
  ON installed_models (file_path) WHERE removed_at IS NULL AND source = 'hf';
`;
