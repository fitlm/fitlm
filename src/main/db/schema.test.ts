import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { IN_MEMORY, openUserDb } from './connection';

const T = '2026-12-02T00:00:00.000Z';

describe('0001-init 스키마 제약', () => {
  let db: DatabaseSync;
  const run = (sql: string, ...params: SQLInputValue[]) =>
    db.prepare(sql).run(...params);

  beforeEach(async () => {
    db = await openUserDb(IN_MEMORY);
  });

  it('hardware_profile은 한 행만 허용한다', () => {
    const insert = (id: number) =>
      run(
        `INSERT INTO hardware_profile
           (id, gpus_json, memory_type, available_bytes, ram_bytes, cpu_cores,
            cpu_model, os, confidence, detected_at)
         VALUES (?, '[]', 'unified', 1, 1, 8, 'M3', 'darwin', 'detected', ?)`,
        id,
        T,
      );

    insert(1);
    expect(() => insert(2)).toThrow(/CHECK constraint failed/);
  });

  it('JSON 컬럼은 올바른 JSON만 받는다', () => {
    expect(() =>
      run("INSERT INTO settings VALUES ('k', '{broken', ?)", T),
    ).toThrow(/json_valid/);
  });

  it('없는 실행에 결과를 넣을 수 없고, 실행을 지우면 결과도 지워진다', () => {
    run(
      `INSERT INTO test_runs (purpose, model_tags_json, item_ids_json, status, started_at)
       VALUES ('general', '["m"]', '["i"]', 'running', ?)`,
      T,
    );
    const insertResult = (runId: number, error: string | null) =>
      run(
        `INSERT INTO test_results (run_id, item_id, ollama_tag, is_correct, error, created_at)
         VALUES (?, 'i', 'm', 0, ?, ?)`,
        runId,
        error,
        T,
      );

    expect(() => insertResult(99, null)).toThrow(/FOREIGN KEY/);
    expect(() => insertResult(1, 'OTHER')).toThrow(/CHECK constraint failed/);
    insertResult(1, 'OLLAMA_TIMEOUT');
    expect(() => insertResult(1, null)).toThrow(/UNIQUE/);

    run('DELETE FROM test_runs WHERE id = 1');
    expect(db.prepare('SELECT count(*) AS n FROM test_results').get()).toEqual({
      n: 0,
    });
  });

  it('installed_models는 출처별 필수 컬럼을 검사한다', () => {
    const insert = (source: string, tag: string | null, file: string | null) =>
      run(
        `INSERT INTO installed_models (model_name, source, ollama_tag, file_path, size_bytes, installed_at)
         VALUES ('m', ?, ?, ?, 1, ?)`,
        source,
        tag,
        file,
        T,
      );

    expect(() => insert('ollama', null, null)).toThrow(/CHECK/);
    expect(() => insert('ollama', 'a:b', '/x.gguf')).toThrow(/CHECK/);
    expect(() => insert('hf', 'a:b', '/x.gguf')).toThrow(/CHECK/);
    expect(() => insert('cloud', 'a:b', null)).toThrow(/CHECK/);
    insert('hf', null, '/x.gguf');
  });

  it('현재 설치된 Ollama 태그는 하나뿐이고, 삭제 표시 후에는 다시 설치할 수 있다', () => {
    const install = () =>
      run(
        `INSERT INTO installed_models (model_name, source, ollama_tag, size_bytes, installed_at)
         VALUES ('m', 'ollama', 'qwen2.5:7b', 1, ?)`,
        T,
      );

    install();
    expect(install).toThrow(/UNIQUE/);
    run('UPDATE installed_models SET removed_at = ? WHERE id = 1', T);
    install();
  });

  it('추천 후보 status는 ok·tight만 받는다', () => {
    run(
      `INSERT INTO recommendations (purpose, context_length, limit_count, hardware_json, created_at)
       VALUES ('general', 4096, 5, '{}', ?)`,
      T,
    );
    const candidate = (status: string) =>
      run(
        `INSERT INTO recommendation_candidates
           (recommendation_id, rank, model_id, model_name, quantization, required_bytes, usage_pct, status)
         VALUES (1, 0, 'm', 'M', 'Q4_K_M', 1, 50, ?)`,
        status,
      );

    expect(() => candidate('no')).toThrow(/CHECK/);
    candidate('tight');
  });
});
