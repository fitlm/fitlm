// F6-3 사용량 통계의 원본 행을 읽는다. 집계는 시간대를 알아야 해서 services/usage-stats.ts에서 한다.
import type { DatabaseSync } from 'node:sqlite';
import type { UsageRecord } from '../services/usage-stats';
import {
  readNullableNumber,
  readNullableString,
  readString,
  type Row,
} from './rows';

export type UsageRepository = {
  // createdAt이 since(ISO) 이상인 추론 기록. 순서는 정하지 않는다.
  listSince: (since: string) => UsageRecord[];
};

function readProvider(row: Row): UsageRecord['provider'] {
  const value = readString(row, 'provider');
  // 0003-chat의 CHECK가 막지만 행 형식이 어긋나면 바로 드러나게 한다.
  if (value !== 'gemini' && value !== 'ollama') {
    throw new Error(`알 수 없는 provider: ${value}`);
  }
  return value;
}

export function createUsageRepository(db: DatabaseSync): UsageRepository {
  // 사용자 메시지·앱 카드는 provider가 NULL이라 요청이 아니다(chat_messages_usage 인덱스와 같은 조건).
  const selectChat = db.prepare(
    `SELECT created_at, provider, model, prompt_tokens, completion_tokens,
            tokens_per_sec, ttft_ms, finish_reason
       FROM chat_messages
      WHERE provider IS NOT NULL AND created_at >= ?`,
  );
  // 테스트는 문항마다 Ollama에 한 번 묻는다. 토큰 수·첫 토큰 시간은 저장하지 않는다.
  const selectTest = db.prepare(
    `SELECT created_at, ollama_tag, tokens_per_sec, finish_reason
       FROM test_results
      WHERE created_at >= ?`,
  );

  return {
    listSince(since) {
      const chat = selectChat.all(since).map(
        (row): UsageRecord => ({
          at: readString(row, 'created_at'),
          provider: readProvider(row),
          model: readNullableString(row, 'model') ?? 'unknown',
          promptTokens: readNullableNumber(row, 'prompt_tokens'),
          completionTokens: readNullableNumber(row, 'completion_tokens'),
          tokensPerSec: readNullableNumber(row, 'tokens_per_sec'),
          ttftMs: readNullableNumber(row, 'ttft_ms'),
          truncated: readNullableString(row, 'finish_reason') === 'length',
        }),
      );
      const tests = selectTest.all(since).map(
        (row): UsageRecord => ({
          at: readString(row, 'created_at'),
          provider: 'ollama',
          model: readString(row, 'ollama_tag'),
          promptTokens: null,
          completionTokens: null,
          tokensPerSec: readNullableNumber(row, 'tokens_per_sec'),
          ttftMs: null,
          truncated: readNullableString(row, 'finish_reason') === 'length',
        }),
      );
      return [...chat, ...tests];
    },
  };
}
