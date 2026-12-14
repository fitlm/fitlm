// F5 챗봇 서비스. 세션(F5-1), Gemini 상담(F5-2), 해결 대화(F5-4), 메시지별 추론 기록(F5-5)을 맡는다.
// 저장소·Gemini·Ollama 호출·설치 목록·이벤트 전송은 주입받아 Electron·네트워크 없이 테스트한다.
// 추천·비교(F5-3)는 다음 단계에서 붙인다.
import {
  GeminiError,
  type GeminiJsonRequest,
  type GeminiUsage,
} from '../adapters/gemini';
import {
  OllamaError,
  type OllamaChatMessage,
  type OllamaClient,
} from '../adapters/ollama';
import type {
  ChatMessage,
  ChatSendChunk,
  DecisionResponse,
  RecommendationResponse,
  ChatSendResponse,
  ChatSessionDetail,
  ChatSessionSummary,
} from '../../shared/ipc';
import { log } from '../logger';
import type { ChatSessionRepository } from '../db/chat-session-repository';
import {
  buildConsultInput,
  CONSULT_SCHEMA,
  chatContextLength,
  CONSULT_SYSTEM_INSTRUCTION,
  ConsultReplySchema,
  isIntakeReady,
  normalizeIntake,
  titleFromMessage,
  type ConsultChoices,
} from './chat-consult';
import { buildSolveRequest } from './chat-solve';
import type { LocalModelLock } from './local-model-lock';
import { tokensPerSec } from './model-test-metrics';
import { normalizeOllamaTag } from './model-test-runner';

const NANOS_PER_MS = 1e6;

function cardId(content: string, key: string): number | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== 'object' || parsed === null || !(key in parsed)) {
      return null;
    }
    const value: unknown = Reflect.get(parsed, key);
    return typeof value === 'number' && Number.isInteger(value) ? value : null;
  } catch {
    return null;
  }
}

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
  loadKey: () => Promise<string | null>;
  // 상담용 Gemini 호출(타임아웃 60초 클라이언트)
  generateJson: <T>(request: GeminiJsonRequest<T>) => Promise<T>;
  // 기록에 남길 상담 모델 이름
  consultModel: string;
  getChoices: () => ConsultChoices;
  listInstalledModels: () => Promise<string[]>;
  // 해결 대화용 Ollama 스트림(토큰 사이 30초 무응답이면 OLLAMA_TIMEOUT)
  chatStream: OllamaClient['chatStream'];
  // 테스트(F1-6)와 같이 쓰는 로컬 모델 잠금
  localModelLock: LocalModelLock;
  onChunk: (chunk: ChatSendChunk) => void;
  // 카드 메시지(F5-3)의 내용을 채운다. 없으면 카드는 content의 id만 갖는다
  getRecommendation?: (id: number) => RecommendationResponse | null;
  getDecision?: (id: number) => DecisionResponse | null;
  // 모델 실행 설정(F4-6)의 문맥 길이. 없거나 null이면 세션 값을 쓴다
  modelNumCtx?: (ollamaTag: string) => number | null;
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
      if (!(await this.deps.loadKey())) throw new GeminiNotConfiguredError();
      const id = this.deps.repo.createSession({
        stage: 'consult',
        chosenOllamaTag: null,
        createdAt,
      });
      return this.requireSession(id);
    }

    const tag = input.ollamaTag.trim();
    await this.requireInstalled(tag);
    const id = this.deps.repo.createSession({
      stage: 'solve',
      chosenOllamaTag: tag,
      createdAt,
    });
    this.addHandoff(id, tag, createdAt);
    return this.requireSession(id);
  }

  // 고른 로컬 모델로 해결 단계를 시작한다. 해결 중에 다시 부르면 모델을 바꾼다(새 구분선, F5-4).
  async startSolve(input: {
    sessionId: number;
    ollamaTag: string;
  }): Promise<ChatSessionDetail> {
    this.requireSession(input.sessionId);
    const tag = input.ollamaTag.trim();
    await this.requireInstalled(tag);
    // 설치 확인(await) 중에 지워졌거나 생성이 시작됐을 수 있어 다시 확인한다
    const session = this.requireSession(input.sessionId);
    if (this.active.has(session.id)) throw new ChatBusyError(session.id);
    const at = this.stamp();
    this.deps.repo.updateSession(
      session.id,
      {
        stage: 'solve',
        chosenOllamaTag: tag,
        // 상담 뒤 처음 넘어오면 intake의 요약을 넘긴다
        problemSummary:
          session.problemSummary ?? session.intake?.problemSummary ?? null,
      },
      at,
    );
    this.addHandoff(session.id, tag, at);
    return this.requireSession(session.id);
  }

  private async requireInstalled(tag: string): Promise<void> {
    const installed = new Set(
      (await this.deps.listInstalledModels()).map(normalizeOllamaTag),
    );
    if (!installed.has(normalizeOllamaTag(tag))) {
      throw new ChatModelNotInstalledError(tag);
    }
  }

  private addHandoff(sessionId: number, tag: string, createdAt: string) {
    this.deps.repo.addMessage({
      sessionId,
      role: 'system',
      kind: 'handoff',
      stage: 'solve',
      content: `여기부터 ${tag}가 답합니다 (내 PC에서만 처리)`,
      provider: null,
      model: null,
      finishReason: 'stop',
      createdAt,
    });
  }

  listSessions(): ChatSessionSummary[] {
    return this.deps.repo.listSessions();
  }

  getSession(sessionId: number): ChatSessionDetail {
    const session = this.requireSession(sessionId);
    return {
      ...session,
      messages: session.messages.map((m) => this.withCard(m)),
    };
  }

  // 카드 content는 가리키는 id의 JSON이다(docs/db-schema.md). 내용은 원래 테이블에서 읽는다.
  private withCard(message: ChatMessage): ChatMessage {
    if (message.kind !== 'recommendation' && message.kind !== 'decision') {
      return message;
    }
    const id = cardId(
      message.content,
      message.kind === 'recommendation' ? 'recommendationId' : 'decisionId',
    );
    if (id === null) return message;
    if (message.kind === 'recommendation') {
      const recommendation = this.deps.getRecommendation?.(id);
      return recommendation ? { ...message, recommendation } : message;
    }
    const decision = this.deps.getDecision?.(id);
    return decision ? { ...message, decision } : message;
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
    const text = input.text.trim();
    if (session.stage === 'consult') return this.sendConsult(session, text);
    if (session.stage === 'solve') return this.sendSolve(session, text);
    throw new ChatStageInvalidError(
      '비교 단계에서는 메시지를 보낼 수 없습니다',
    );
  }

  // 사용자 메시지를 저장하고 제목이 없으면 앞 30자로 정한다.
  private addUserMessage(
    session: ChatSessionDetail,
    stage: 'consult' | 'solve',
    text: string,
    createdAt: string,
  ) {
    const user = this.deps.repo.addMessage({
      sessionId: session.id,
      role: 'user',
      kind: 'text',
      stage,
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
    return user;
  }

  // 백그라운드 생성을 등록하고 끝나면 정리한다. done은 reject되지 않는다.
  private track(
    sessionId: number,
    controller: AbortController,
    run: Promise<void>,
    label: string,
  ): Promise<void> {
    return run
      .catch((e: unknown) => {
        // 저장 실패 등. 백그라운드라 던질 곳이 없으므로 기록만 남긴다
        log.error(`${label} 실패 sessionId=${sessionId}`, e);
      })
      .finally(() => {
        if (this.active.get(sessionId) === controller) {
          this.active.delete(sessionId);
        }
      });
  }

  private sendConsult(session: ChatSessionDetail, text: string): StartedSend {
    const createdAt = this.stamp();
    const user = this.addUserMessage(session, 'consult', text, createdAt);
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
    const done = this.track(
      session.id,
      controller,
      this.runConsult(session.id, assistant.id, controller),
      '상담 생성',
    );
    return { userMessageId: user.id, assistantMessageId: assistant.id, done };
  }

  // 해결 대화(F5-4). 로컬 모델 잠금을 먼저 잡아, 테스트가 생성 중이면 아무것도 저장하지 않고 LOCAL_MODEL_BUSY.
  private sendSolve(session: ChatSessionDetail, text: string): StartedSend {
    const model = session.chosenOllamaTag;
    if (!model) {
      throw new ChatStageInvalidError('해결 단계에 고른 모델이 없습니다');
    }
    const releaseLock = this.deps.localModelLock.acquire('solve', [model]);
    try {
      const createdAt = this.stamp();
      const history = this.deps.repo.listStageMessages(session.id, 'solve');
      // 적용 순서는 모델 설정 → 세션 값(명세 F4-6)
      const numCtx =
        this.deps.modelNumCtx?.(model) ?? chatContextLength(session.intake);
      const request = buildSolveRequest({
        problemSummary: session.problemSummary,
        history,
        text,
        numCtx,
      });
      const user = this.addUserMessage(session, 'solve', text, createdAt);
      const options = { num_ctx: numCtx };
      const assistant = this.deps.repo.addMessage({
        sessionId: session.id,
        role: 'assistant',
        kind: 'text',
        stage: 'solve',
        content: '',
        provider: 'ollama',
        model,
        // 보낸 옵션과, 문맥 넘침으로 빼고 보낸 메시지 수(화면 안내용)
        options:
          request.droppedMessages > 0
            ? { ...options, droppedMessages: request.droppedMessages }
            : options,
        finishReason: null,
        createdAt,
      });

      const controller = new AbortController();
      this.active.set(session.id, controller);
      const done = this.track(
        session.id,
        controller,
        this.runSolve({
          sessionId: session.id,
          messageId: assistant.id,
          model,
          messages: request.messages,
          options,
          controller,
        }),
        '해결 대화 생성',
      ).finally(releaseLock);
      return { userMessageId: user.id, assistantMessageId: assistant.id, done };
    } catch (e) {
      releaseLock();
      throw e;
    }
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
      const apiKey = await this.deps.loadKey();
      // 키를 읽는 사이에 취소·세션 삭제가 들어왔을 수 있다. 이미 중단된 신호로 Gemini를 부르지 않는다
      if (controller.signal.aborted) {
        finish({ finishReason: 'cancelled' });
        return;
      }
      if (!apiKey) {
        finish({ finishReason: 'error', error: 'NO_KEY' });
        return;
      }
      const choices = this.deps.getChoices();
      const history = this.deps.repo
        .listStageMessages(sessionId, 'consult')
        .filter((m) => m.id !== messageId);
      // 콜백 안에서 채우므로 객체로 둔다(지역 변수면 TS가 null로 좁힌다)
      const usage: { value: GeminiUsage | null } = { value: null };
      const reply = await this.deps.generateJson({
        apiKey,
        systemInstruction: CONSULT_SYSTEM_INSTRUCTION,
        input: buildConsultInput(history, choices),
        schema: CONSULT_SCHEMA,
        parse: (value) => ConsultReplySchema.parse(value),
        signal: controller.signal,
        onUsage: (value) => {
          usage.value = value;
        },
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
      finish({
        content: reply.reply,
        finishReason: 'stop',
        promptTokens: usage.value?.promptTokens ?? null,
        completionTokens: usage.value?.completionTokens ?? null,
      });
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
  // 토큰 조각을 그대로 보내고, 끝나면 측정값과 함께 저장한다(F5-4·F5-5).
  // 취소·실패해도 받은 데까지 저장한다.
  private async runSolve(input: {
    sessionId: number;
    messageId: number;
    model: string;
    messages: OllamaChatMessage[];
    options: Record<string, number>;
    controller: AbortController;
  }): Promise<void> {
    const { sessionId, messageId, controller } = input;
    const startedAt = this.monotonicNow();
    let firstTokenAt: number | null = null;
    let received = '';

    const finish = (
      update: Parameters<ChatSessionRepository['updateMessage']>[1],
    ) => {
      if (!this.deps.repo.getSession(sessionId)) return;
      const message = this.deps.repo.updateMessage(messageId, {
        content: received,
        ttftMs:
          firstTokenAt === null ? null : Math.round(firstTokenAt - startedAt),
        latencyMs: Math.round(this.monotonicNow() - startedAt),
        ...update,
      });
      this.deps.onChunk({
        sessionId,
        messageId,
        text: '',
        done: true,
        message,
      });
    };

    try {
      const result = await this.deps.chatStream({
        model: input.model,
        messages: input.messages,
        options: input.options,
        signal: controller.signal,
        onChunk: (text) => {
          if (controller.signal.aborted) return;
          firstTokenAt ??= this.monotonicNow();
          received += text;
          this.deps.onChunk({ sessionId, messageId, text, done: false });
        },
      });
      received = result.content;
      finish({
        promptTokens: result.promptEvalCount,
        completionTokens: result.evalCount,
        loadMs:
          result.loadDurationNs === null
            ? null
            : Math.round(result.loadDurationNs / NANOS_PER_MS),
        tokensPerSec: tokensPerSec(result.evalCount, result.evalDurationNs),
        // 길이 제한으로 끊긴 답(F5-6에서 화면 안내)
        finishReason: result.doneReason === 'length' ? 'length' : 'stop',
      });
    } catch (e) {
      if (controller.signal.aborted) {
        finish({ finishReason: 'cancelled' });
        return;
      }
      if (e instanceof OllamaError) {
        finish({ finishReason: 'error', error: e.code });
        return;
      }
      throw e;
    }
  }
}
