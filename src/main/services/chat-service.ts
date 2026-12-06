// F5 챗봇 서비스. 세션(F5-1), Gemini 상담(F5-2), 메시지별 추론 기록(F5-5)을 맡는다.
// 저장소·Gemini 호출·설치 목록·이벤트 전송은 주입받아 Electron·네트워크 없이 테스트한다.
// 해결 대화(F5-4)와 추천·비교(F5-3)는 다음 단계에서 붙인다.
import { GeminiError, type GeminiJsonRequest } from '../adapters/gemini';
import type {
  ChatSendChunk,
  ChatSendResponse,
  ChatSessionDetail,
  ChatSessionSummary,
} from '../../shared/ipc';
import { log } from '../logger';
import type { ChatSessionRepository } from '../db/chat-session-repository';
import {
  buildConsultInput,
  CONSULT_SCHEMA,
  CONSULT_SYSTEM_INSTRUCTION,
  ConsultReplySchema,
  isIntakeReady,
  normalizeIntake,
  titleFromMessage,
  type ConsultChoices,
} from './chat-consult';
import { normalizeOllamaTag } from './model-test-runner';

export const CHAT_TEXT_MAX = 8000;

export class ChatSessionNotFoundError extends Error {
  readonly code = 'SESSION_NOT_FOUND';
  constructor(sessionId: number) {
    super(`sessionId=${sessionId}`);
    this.name = 'ChatSessionNotFoundError';
  }
}

export class ChatBusyError extends Error {
  readonly code = 'CHAT_BUSY';
  constructor(sessionId: number) {
    super(`세션 ${sessionId}에서 답을 생성 중입니다`);
    this.name = 'ChatBusyError';
  }
}

export class ChatStageInvalidError extends Error {
  readonly code = 'CHAT_STAGE_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'ChatStageInvalidError';
  }
}

export class GeminiNotConfiguredError extends Error {
  readonly code = 'GEMINI_NOT_CONFIGURED';
  constructor() {
    super('Gemini 키가 없어 상담 세션을 만들 수 없습니다');
    this.name = 'GeminiNotConfiguredError';
  }
}

export class ChatModelNotInstalledError extends Error {
  readonly code = 'TEST_MODEL_NOT_INSTALLED';
  constructor(ollamaTag: string) {
    super(`설치되지 않은 모델: ${ollamaTag}`);
    this.name = 'ChatModelNotInstalledError';
  }
}

export type ChatServiceDeps = {
  repo: ChatSessionRepository;
  loadKey: () => string | null;
  // 상담용 Gemini 호출(타임아웃 60초 클라이언트)
  generateJson: <T>(request: GeminiJsonRequest<T>) => Promise<T>;
  // 기록에 남길 상담 모델 이름
  consultModel: string;
  getChoices: () => ConsultChoices;
  listInstalledModels: () => Promise<string[]>;
  onChunk: (chunk: ChatSendChunk) => void;
  now?: () => Date;
  monotonicNow?: () => number;
};

export type StartedSend = ChatSendResponse & {
  // 백그라운드 생성이 끝나면 resolve된다. reject되지 않는다(테스트용)
  done: Promise<void>;
};

export class ChatService {
  // 세션별 진행 중인 생성. 같은 세션에서 겹치면 CHAT_BUSY
  private readonly active = new Map<number, AbortController>();
  private readonly now: () => Date;
  private readonly monotonicNow: () => number;

  constructor(private readonly deps: ChatServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.monotonicNow = deps.monotonicNow ?? (() => performance.now());
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private requireSession(sessionId: number): ChatSessionDetail {
    const session = this.deps.repo.getSession(sessionId);
    if (!session) throw new ChatSessionNotFoundError(sessionId);
    return session;
  }

  // ollamaTag가 없으면 상담 단계(키 필요), 있으면 해결 단계로 바로 시작한다(F5-1).
  async createSession(input: {
    ollamaTag?: string;
  }): Promise<ChatSessionDetail> {
    const createdAt = this.stamp();
    if (input.ollamaTag === undefined) {
      if (!this.deps.loadKey()) throw new GeminiNotConfiguredError();
      const id = this.deps.repo.createSession({
        stage: 'consult',
        chosenOllamaTag: null,
        createdAt,
      });
      return this.requireSession(id);
    }

    const tag = input.ollamaTag.trim();
    const installed = new Set(
      (await this.deps.listInstalledModels()).map(normalizeOllamaTag),
    );
    if (!installed.has(normalizeOllamaTag(tag))) {
      throw new ChatModelNotInstalledError(tag);
    }
    const id = this.deps.repo.createSession({
      stage: 'solve',
      chosenOllamaTag: tag,
      createdAt,
    });
    this.deps.repo.addMessage({
      sessionId: id,
      role: 'system',
      kind: 'handoff',
      stage: 'solve',
      content: `여기부터 ${tag}가 답합니다 (내 PC에서만 처리)`,
      provider: null,
      model: null,
      finishReason: 'stop',
      createdAt,
    });
    return this.requireSession(id);
  }

  listSessions(): ChatSessionSummary[] {
    return this.deps.repo.listSessions();
  }

  getSession(sessionId: number): ChatSessionDetail {
    return this.requireSession(sessionId);
  }

  // 생성 중이면 먼저 멈춘다. 설치한 모델은 지우지 않는다(F5-1).
  deleteSession(sessionId: number): void {
    this.active.get(sessionId)?.abort();
    this.active.delete(sessionId);
    if (!this.deps.repo.deleteSession(sessionId)) {
      throw new ChatSessionNotFoundError(sessionId);
    }
  }

  // 생성 중이 아니어도 세션이 있으면 성공이다.
  cancelSend(sessionId: number): void {
    this.requireSession(sessionId);
    this.active.get(sessionId)?.abort();
  }

  send(input: { sessionId: number; text: string }): StartedSend {
    const session = this.requireSession(input.sessionId);
    if (this.active.has(session.id)) throw new ChatBusyError(session.id);
    if (session.stage !== 'consult') {
      throw new ChatStageInvalidError(
        session.stage === 'compare'
          ? '비교 단계에서는 메시지를 보낼 수 없습니다'
          : '해결 대화는 아직 지원하지 않습니다',
      );
    }
    return this.sendConsult(session, input.text.trim());
  }

  private sendConsult(session: ChatSessionDetail, text: string): StartedSend {
    const createdAt = this.stamp();
    const user = this.deps.repo.addMessage({
      sessionId: session.id,
      role: 'user',
      kind: 'text',
      stage: 'consult',
      content: text,
      provider: null,
      model: null,
      finishReason: 'stop',
      createdAt,
    });
    if (session.title === '') {
      this.deps.repo.updateSession(
        session.id,
        { title: titleFromMessage(text) },
        createdAt,
      );
    }
    const assistant = this.deps.repo.addMessage({
      sessionId: session.id,
      role: 'assistant',
      kind: 'text',
      stage: 'consult',
      content: '',
      provider: 'gemini',
      model: this.deps.consultModel,
      finishReason: null,
      createdAt,
    });

    const controller = new AbortController();
    this.active.set(session.id, controller);
    const done = this.runConsult(session.id, assistant.id, controller)
      .catch((e: unknown) => {
        // 저장 실패 등. 백그라운드라 던질 곳이 없으므로 기록만 남긴다
        log.error(`상담 생성 실패 sessionId=${session.id}`, e);
      })
      .finally(() => {
        if (this.active.get(session.id) === controller) {
          this.active.delete(session.id);
        }
      });
    return { userMessageId: user.id, assistantMessageId: assistant.id, done };
  }

  // 실패는 IPC 응답이 아니라 어시스턴트 메시지의 error로 남긴다(F5-2).
  private async runConsult(
    sessionId: number,
    messageId: number,
    controller: AbortController,
  ): Promise<void> {
    const startedAt = this.monotonicNow();
    const finish = (
      update: Parameters<ChatSessionRepository['updateMessage']>[1],
    ) => {
      // 생성 중에 세션이 지워졌으면 남길 곳이 없다
      if (!this.deps.repo.getSession(sessionId)) return;
      const message = this.deps.repo.updateMessage(messageId, {
        latencyMs: Math.round(this.monotonicNow() - startedAt),
        ...update,
      });
      this.deps.onChunk({
        sessionId,
        messageId,
        text: message.content,
        done: true,
        message,
      });
    };

    try {
      const apiKey = this.deps.loadKey();
      if (!apiKey) {
        finish({ finishReason: 'error', error: 'NO_KEY' });
        return;
      }
      const choices = this.deps.getChoices();
      const history = this.deps.repo
        .listStageMessages(sessionId, 'consult')
        .filter((m) => m.id !== messageId);
      const reply = await this.deps.generateJson({
        apiKey,
        systemInstruction: CONSULT_SYSTEM_INSTRUCTION,
        input: buildConsultInput(history, choices),
        schema: CONSULT_SCHEMA,
        parse: (value) => ConsultReplySchema.parse(value),
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        finish({ finishReason: 'cancelled' });
        return;
      }

      const intake = normalizeIntake(reply.intake, choices);
      if (isIntakeReady(intake)) {
        this.deps.repo.updateSession(
          sessionId,
          {
            intake,
            problemSummary: intake.problemSummary,
            ...(intake.title ? { title: intake.title } : {}),
          },
          this.stamp(),
        );
      } else if (intake.title) {
        this.deps.repo.updateSession(
          sessionId,
          { title: intake.title },
          this.stamp(),
        );
      }
      finish({ content: reply.reply, finishReason: 'stop' });
    } catch (e) {
      // 취소한 Gemini 요청은 응답을 버린다(F5-2)
      if (controller.signal.aborted) {
        finish({ finishReason: 'cancelled' });
        return;
      }
      if (e instanceof GeminiError) {
        finish({ finishReason: 'error', error: e.reason });
        return;
      }
      log.error(`상담 응답 처리 실패 sessionId=${sessionId}`, e);
      finish({ finishReason: 'error', error: 'BAD_RESPONSE' });
    }
  }
}
