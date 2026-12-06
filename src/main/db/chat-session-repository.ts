// 챗봇 세션·메시지 저장소(docs/db-schema.md 6.8 chat_sessions, chat_messages).
// 컬럼(snake_case)과 IPC 타입(camelCase) 변환을 여기서 끝낸다.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  ChatFinishReason,
  ChatIntake,
  ChatMessage,
  ChatMessageKind,
  ChatProvider,
  ChatRole,
  ChatSessionDetail,
  ChatSessionSummary,
  ChatStage,
} from '../../shared/ipc';
import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
  type Row,
} from './rows';

const STAGES: readonly ChatStage[] = ['consult', 'compare', 'solve'];
const ROLES: readonly ChatRole[] = ['user', 'assistant', 'system'];
const KINDS: readonly ChatMessageKind[] = [
  'text',
  'recommendation',
  'compare',
  'decision',
  'handoff',
];
const PROVIDERS: readonly ChatProvider[] = ['gemini', 'ollama'];
const FINISH_REASONS: readonly ChatFinishReason[] = [
  'stop',
  'length',
  'cancelled',
  'error',
];

function readOneOf<T extends string>(
  row: Row,
  column: string,
  allowed: readonly T[],
): T {
  const value = readString(row, column);
  const found = allowed.find((a) => a === value);
  if (!found) throw new Error(`알 수 없는 ${column}: ${value}`);
  return found;
}

function readNullableOneOf<T extends string>(
  row: Row,
  column: string,
  allowed: readonly T[],
): T | null {
  return row[column] === null ? null : readOneOf(row, column, allowed);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

// intake_json은 서비스가 검증한 값만 쓴다. 읽을 때는 형식이 어긋난 값을 null로 본다.
function readIntake(row: Row): ChatIntake | null {
  const raw = readNullableString(row, 'intake_json');
  if (raw === null) return null;
  const v: unknown = JSON.parse(raw);
  if (!isRecord(v) || typeof v.ready !== 'boolean') return null;
  if (typeof v.contextLength !== 'number') return null;
  return {
    ready: v.ready,
    title: nullableString(v.title),
    purpose: nullableString(v.purpose),
    language: nullableString(v.language),
    contextLength: v.contextLength,
    problemSummary: nullableString(v.problemSummary),
  };
}

function readOptions(row: Row): Record<string, unknown> | null {
  const raw = readNullableString(row, 'options_json');
  if (raw === null) return null;
  const v: unknown = JSON.parse(raw);
  return isRecord(v) ? v : null;
}

function toSummary(row: Row): ChatSessionSummary {
  return {
    id: readNumber(row, 'id'),
    title: readString(row, 'title'),
    stage: readOneOf(row, 'stage', STAGES),
    chosenOllamaTag: readNullableString(row, 'chosen_ollama_tag'),
    createdAt: readString(row, 'created_at'),
    updatedAt: readString(row, 'updated_at'),
  };
}

function toMessage(row: Row): ChatMessage {
  return {
    id: readNumber(row, 'id'),
    sessionId: readNumber(row, 'session_id'),
    role: readOneOf(row, 'role', ROLES),
    kind: readOneOf(row, 'kind', KINDS),
    stage: readOneOf(row, 'stage', STAGES),
    content: readString(row, 'content'),
    provider: readNullableOneOf(row, 'provider', PROVIDERS),
    model: readNullableString(row, 'model'),
    promptTokens: readNullableNumber(row, 'prompt_tokens'),
    completionTokens: readNullableNumber(row, 'completion_tokens'),
    ttftMs: readNullableNumber(row, 'ttft_ms'),
    latencyMs: readNullableNumber(row, 'latency_ms'),
    loadMs: readNullableNumber(row, 'load_ms'),
    tokensPerSec: readNullableNumber(row, 'tokens_per_sec'),
    options: readOptions(row),
    finishReason: readNullableOneOf(row, 'finish_reason', FINISH_REASONS),
    error: readNullableString(row, 'error'),
    createdAt: readString(row, 'created_at'),
  };
}

export type NewChatMessage = {
  sessionId: number;
  role: ChatRole;
  kind: ChatMessageKind;
  stage: ChatStage;
  content: string;
  provider: ChatProvider | null;
  model: string | null;
  options?: Record<string, unknown> | null;
  // 바로 끝난 메시지(사용자 메시지·카드)는 'stop', 생성할 메시지는 null
  finishReason: ChatFinishReason | null;
  createdAt: string;
};

// 생성이 끝났을 때 채우는 값. 넘긴 키만 바꾼다.
export type ChatMessageUpdate = Partial<
  Pick<
    ChatMessage,
    | 'content'
    | 'promptTokens'
    | 'completionTokens'
    | 'ttftMs'
    | 'latencyMs'
    | 'loadMs'
    | 'tokensPerSec'
    | 'finishReason'
    | 'error'
  >
>;

export type ChatSessionUpdate = Partial<{
  title: string;
  stage: ChatStage;
  intake: ChatIntake;
  problemSummary: string | null;
  recommendationId: number | null;
  runId: number | null;
  decisionId: number | null;
  chosenOllamaTag: string | null;
}>;

export type ChatSessionRepository = {
  createSession: (session: {
    stage: ChatStage;
    chosenOllamaTag: string | null;
    createdAt: string;
  }) => number;
  listSessions: () => ChatSessionSummary[];
  getSession: (sessionId: number) => ChatSessionDetail | null;
  // 메시지는 외래 키(ON DELETE CASCADE)로 함께 지워진다. 지웠으면 true
  deleteSession: (sessionId: number) => boolean;
  updateSession: (
    sessionId: number,
    update: ChatSessionUpdate,
    updatedAt: string,
  ) => void;
  addMessage: (message: NewChatMessage) => ChatMessage;
  updateMessage: (messageId: number, update: ChatMessageUpdate) => ChatMessage;
  // 한 단계의 메시지를 시간순으로. Gemini·Ollama에 보낼 대화를 만들 때 쓴다
  listStageMessages: (sessionId: number, stage: ChatStage) => ChatMessage[];
  // 세션이 없거나 요약이 아직 없으면 null(맞춤 테스트 F1-6이 쓴다)
  getProblemSummary: (sessionId: number) => string | null;
};

const SESSION_COLUMNS =
  'id, title, stage, chosen_ollama_tag, created_at, updated_at';
const DETAIL_COLUMNS = `${SESSION_COLUMNS}, intake_json, problem_summary,
  recommendation_id, run_id, decision_id`;

const SESSION_UPDATE_COLUMNS: Record<keyof ChatSessionUpdate, string> = {
  title: 'title',
  stage: 'stage',
  intake: 'intake_json',
  problemSummary: 'problem_summary',
  recommendationId: 'recommendation_id',
  runId: 'run_id',
  decisionId: 'decision_id',
  chosenOllamaTag: 'chosen_ollama_tag',
};

const MESSAGE_UPDATE_COLUMNS: Record<keyof ChatMessageUpdate, string> = {
  content: 'content',
  promptTokens: 'prompt_tokens',
  completionTokens: 'completion_tokens',
  ttftMs: 'ttft_ms',
  latencyMs: 'latency_ms',
  loadMs: 'load_ms',
  tokensPerSec: 'tokens_per_sec',
  finishReason: 'finish_reason',
  error: 'error',
};

function isSessionKey(key: string): key is keyof ChatSessionUpdate {
  return key in SESSION_UPDATE_COLUMNS;
}

function isMessageKey(key: string): key is keyof ChatMessageUpdate {
  return key in MESSAGE_UPDATE_COLUMNS;
}

function toSqlValue(key: string, value: unknown): SQLInputValue {
  if (key === 'intake') return JSON.stringify(value);
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number') return value;
  throw new TypeError(`저장할 수 없는 값: ${key}`);
}

export function createChatSessionRepository(
  db: DatabaseSync,
): ChatSessionRepository {
  const insertSession = db.prepare(
    `INSERT INTO chat_sessions (stage, chosen_ollama_tag, created_at, updated_at)
     VALUES (?, ?, ?, ?)`,
  );
  const selectSessions = db.prepare(
    `SELECT ${SESSION_COLUMNS} FROM chat_sessions ORDER BY updated_at DESC, id DESC`,
  );
  const selectDetail = db.prepare(
    `SELECT ${DETAIL_COLUMNS} FROM chat_sessions WHERE id = ?`,
  );
  const selectMessages = db.prepare(
    'SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id',
  );
  const selectStageMessages = db.prepare(
    'SELECT * FROM chat_messages WHERE session_id = ? AND stage = ? ORDER BY id',
  );
  const selectMessage = db.prepare('SELECT * FROM chat_messages WHERE id = ?');
  const deleteSessionStmt = db.prepare(
    'DELETE FROM chat_sessions WHERE id = ?',
  );
  const insertMessage = db.prepare(
    `INSERT INTO chat_messages
       (session_id, role, kind, stage, content, provider, model, options_json,
        finish_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const touchSession = db.prepare(
    'UPDATE chat_sessions SET updated_at = ? WHERE id = ?',
  );
  const selectSummary = db.prepare(
    'SELECT problem_summary FROM chat_sessions WHERE id = ?',
  );

  function getMessage(messageId: number): ChatMessage {
    const row = selectMessage.get(messageId);
    if (!row) throw new Error(`메시지 없음: ${messageId}`);
    return toMessage(row);
  }

  return {
    createSession({ stage, chosenOllamaTag, createdAt }) {
      const { lastInsertRowid } = insertSession.run(
        stage,
        chosenOllamaTag,
        createdAt,
        createdAt,
      );
      return Number(lastInsertRowid);
    },

    listSessions() {
      return selectSessions.all().map(toSummary);
    },

    getSession(sessionId) {
      const row = selectDetail.get(sessionId);
      if (!row) return null;
      return {
        ...toSummary(row),
        intake: readIntake(row),
        problemSummary: readNullableString(row, 'problem_summary'),
        recommendationId: readNullableNumber(row, 'recommendation_id'),
        runId: readNullableNumber(row, 'run_id'),
        decisionId: readNullableNumber(row, 'decision_id'),
        messages: selectMessages.all(sessionId).map(toMessage),
      };
    },

    deleteSession(sessionId) {
      return Number(deleteSessionStmt.run(sessionId).changes) > 0;
    },

    updateSession(sessionId, update, updatedAt) {
      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      for (const [key, value] of Object.entries(update)) {
        if (!isSessionKey(key) || value === undefined) continue;
        sets.push(`${SESSION_UPDATE_COLUMNS[key]} = ?`);
        values.push(toSqlValue(key, value));
      }
      sets.push('updated_at = ?');
      values.push(updatedAt, sessionId);
      // 컬럼 이름은 위 고정 표에서만 오므로 이어 붙여도 안전하다. 값은 바인딩한다.
      db.prepare(
        `UPDATE chat_sessions SET ${sets.join(', ')} WHERE id = ?`,
      ).run(...values);
    },

    addMessage(message) {
      const { lastInsertRowid } = insertMessage.run(
        message.sessionId,
        message.role,
        message.kind,
        message.stage,
        message.content,
        message.provider,
        message.model,
        message.options ? JSON.stringify(message.options) : null,
        message.finishReason,
        message.createdAt,
      );
      // 세션 목록은 최근 수정 순이라 메시지가 생기면 세션도 갱신한다
      touchSession.run(message.createdAt, message.sessionId);
      return getMessage(Number(lastInsertRowid));
    },

    updateMessage(messageId, update) {
      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      for (const [key, value] of Object.entries(update)) {
        if (!isMessageKey(key) || value === undefined) continue;
        sets.push(`${MESSAGE_UPDATE_COLUMNS[key]} = ?`);
        values.push(toSqlValue(key, value));
      }
      if (sets.length > 0) {
        values.push(messageId);
        db.prepare(
          `UPDATE chat_messages SET ${sets.join(', ')} WHERE id = ?`,
        ).run(...values);
      }
      return getMessage(messageId);
    },

    listStageMessages(sessionId, stage) {
      return selectStageMessages.all(sessionId, stage).map(toMessage);
    },

    getProblemSummary(sessionId) {
      const row = selectSummary.get(sessionId);
      if (!row) return null;
      const summary = readNullableString(row, 'problem_summary')?.trim();
      return summary ? summary : null;
    },
  };
}
