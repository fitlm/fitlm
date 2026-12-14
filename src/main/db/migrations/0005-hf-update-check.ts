// 수동 등록한 GGUF의 새 버전 확인(기능명세 F4-3)에 필요한 컬럼을 더한다(docs/db-schema.md 6.6).
// hf_repo_id: 사용자가 알려 준 Hugging Face 저장소(owner/repo). 확인할 곳이 없으면 NULL이고 Ollama 행도 NULL이다.
// file_sha256 계열: 로컬 파일의 sha256 캐시. 20GB 파일은 해시에 10초 넘게 걸리므로 해시를 낸 시점의
// 크기와 수정 시각을 함께 두고, 둘 다 같을 때만 다시 쓴다. 셋 중 하나라도 NULL이면 캐시가 없는 것이다.
// mtime_ms가 REAL인 이유: Node의 stat().mtimeMs는 소수부가 있고 float64는 SQLite REAL에서 그대로 오간다.
// 기존 행은 모두 NULL로 남는다. 같은 파일을 다시 등록해도 캐시를 지우지 않는다(크기·수정 시각이 무효화한다).
export const up = `
ALTER TABLE installed_models ADD COLUMN hf_repo_id TEXT;
ALTER TABLE installed_models ADD COLUMN file_sha256 TEXT;
ALTER TABLE installed_models ADD COLUMN file_sha256_size_bytes INTEGER;
ALTER TABLE installed_models ADD COLUMN file_sha256_mtime_ms REAL;
`;
