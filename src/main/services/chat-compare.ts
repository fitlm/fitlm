// F5-3 상담 내용으로 추천 받기·비교. 추천(F1-3) → 없는 모델 받기(F4-4) → 테스트(F1-6)를 잇는다.
// 추천·받기·테스트·디스크 확인은 주입받아 Electron·네트워크 없이 테스트한다.
import { randomUUID } from 'node:crypto';
import type { ChatSessionRepository } from '../db/chat-session-repository';
import { log } from '../logger';
import type {
  ChatCompareProgress,
  ChatCompareStep,
  ChatSessionDetail,
  HardwareInput,
  InstalledPullProgress,
  RecommendationResponse,
  TestRunId,
} from '../../shared/ipc';
import { chatContextLength, isIntakeReady } from './chat-consult';
import {
  ChatBusyError,
  ChatSessionNotFoundError,
  ChatStageInvalidError,
} from './chat-service';
import type { TestRunner } from './model-test-runner';
import { normalizeOllamaTag } from './model-test-runner';
import type { PullManager } from './pull-manager';
import { DEFAULT_LIMIT, type RecommendRequest } from './recommend-create';

// 챗봇 추천에서 Hugging Face 후보 넓히기(F1-3)를 쓸지. 호환 판정(F3-4)·설치 목록 매칭(F4-1)·설치 디스크 확인(F4-4)이
// hf: 후보를 다루게 되어 2026-12-14에 켰다. 넓히기가 실패해도 models.json 후보로 이어 가므로, 다시 끌 때는 false로 바꾸면 된다
// (docs/feature-spec.md F1-3 "후보 넓히기").
export const CHAT_EXPAND_CANDIDATES = true;

export class ChatCompareInputError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ChatCompareInputError';
  }
}

export class DiskSpaceInsufficientError extends Error {
  readonly code = 'DISK_SPACE_INSUFFICIENT';
  constructor(
    readonly requiredBytes: number,
    readonly availableBytes: number,
  ) {
    super(
      `디스크 여유 공간 부족: 필요 ${requiredBytes}바이트, 여유 ${availableBytes}바이트`,
    );
    this.name = 'DiskSpaceInsufficientError';
  }
}

type CardKind = 'recommendation' | 'compare' | 'decision';

// 카드 content는 가리키는 id의 JSON만 둔다(docs/db-schema.md 카드 메시지).
function addCard(
  repo: ChatSessionRepository,
  sessionId: number,
  kind: CardKind,
  content: Record<string, number>,
  createdAt: string,
) {
  repo.addMessage({
    sessionId,
    role: 'assistant',
    kind,
    stage: 'compare',
    content: JSON.stringify(content),
    // 앱이 만든 카드라 provider·model은 비운다(F6-3 요청 수에서 빠진다)
    provider: null,
    model: null,
    finishReason: 'stop',
    createdAt,
  });
}

// F1-8 결정을 세션에 잇는다(recommend:decide에 sessionId를 준 경우). 결정 카드도 남긴다.
export function recordDecision(
  repo: ChatSessionRepository,
  sessionId: number,
  decisionId: number,
  at: string,
) {
  if (!repo.getSession(sessionId)) return;
  repo.updateSession(sessionId, { decisionId }, at);
  addCard(repo, sessionId, 'decision', { decisionId }, at);
}

export type ChatCompareDeps = {
  repo: ChatSessionRepository;
  createRecommendation: (
    request: RecommendRequest,
  ) => Promise<RecommendationResponse>;
  // F3-1이 저장한 PC 사양. 아직 없으면 null
  getStoredHardware: () => HardwareInput | null;
  getRecommendation: (id: number) => RecommendationResponse | null;
  listInstalledModels: () => Promise<string[]>;
  // 받을 파일 크기. models.json 태그와 후보 넓히기(F1-3)의 hf.co 태그를 안다.
  // 모르는 태그면 null(디스크 확인에서 뺀다). 던지지 않는다
  getFileSizeBytes: (ollamaTag: string) => Promise<number | null>;
  checkDiskSpace: (
    requiredBytes: number,
  ) => Promise<{ sufficient: boolean; availableBytes: number }>;
  pull: Pick<PullManager, 'startPull' | 'cancel'>;
  runner: Pick<TestRunner, 'start' | 'cancel'>;
  onPullProgress: (progress: InstalledPullProgress) => void;
  onProgress: (progress: ChatCompareProgress) => void;
  generateJobId?: () => string;
  now?: () => Date;
};

type CompareJob = {
  jobId: string;
  sessionId: number;
  cancelled: boolean;
  pullJobId: string | null;
  runId: TestRunId | null;
};

export type StartedCompare = {
  jobId: string;
  // 백그라운드 작업이 끝나면 resolve된다. reject되지 않는다(테스트용)
  done: Promise<void>;
};

export class ChatCompareService {
  // 받기는 순서대로, 테스트는 한 번에 하나라서 비교 작업도 앱 전체에서 하나만 돈다(명세 12장)
  private active: CompareJob | null = null;
  private readonly now: () => Date;
  private readonly generateJobId: () => string;

  constructor(private readonly deps: ChatCompareDeps) {
    this.now = deps.now ?? (() => new Date());
    this.generateJobId = deps.generateJobId ?? (() => randomUUID());
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private requireSession(sessionId: number): ChatSessionDetail {
    const session = this.deps.repo.getSession(sessionId);
    if (!session) throw new ChatSessionNotFoundError(sessionId);
    return session;
  }

  // 상담 intake로 F1-3을 부르고 비교 단계로 넘어간다. 다시 부르면 새 추천으로 바꾼다.
  async recommend(input: {
    sessionId: number;
    limit?: number;
    hardware?: HardwareInput;
  }): Promise<RecommendationResponse> {
    const session = this.requireSession(input.sessionId);
    if (session.stage !== 'consult' && session.stage !== 'compare') {
      throw new ChatStageInvalidError(
        '상담·비교 단계에서만 추천을 받을 수 있습니다',
      );
    }
    const intake = session.intake;
    if (!intake || !isIntakeReady(intake) || !intake.purpose) {
      throw new ChatStageInvalidError('상담에서 문제 파악이 끝나지 않았습니다');
    }
    if (this.active?.sessionId === session.id) {
      throw new ChatBusyError(session.id);
    }
    const hardware = input.hardware ?? this.deps.getStoredHardware();
    if (!hardware) {
      throw new ChatCompareInputError(
        '저장된 PC 사양이 없어 hardware를 함께 보내야 합니다',
      );
    }

    const response = await this.deps.createRecommendation({
      purpose: intake.purpose,
      language: intake.language,
      contextLength: chatContextLength(intake),
      limit: input.limit ?? DEFAULT_LIMIT,
      hardware,
      problemSummary: session.problemSummary ?? intake.problemSummary,
      expandCandidates: CHAT_EXPAND_CANDIDATES,
    });

    // 추천을 받는 사이에 세션이 지워졌으면 남길 곳이 없다
    if (!this.deps.repo.getSession(session.id)) {
      throw new ChatSessionNotFoundError(session.id);
    }
    const at = this.stamp();
    this.deps.repo.updateSession(
      session.id,
      { recommendationId: response.recommendationId, stage: 'compare' },
      at,
    );
    addCard(
      this.deps.repo,
      session.id,
      'recommendation',
      { recommendationId: response.recommendationId },
      at,
    );
    return response;
  }

  // 후보 밖이면 VALIDATION_ERROR, 디스크가 모자라면 아무것도 시작하지 않고 DISK_SPACE_INSUFFICIENT.
  async startCompare(input: {
    sessionId: number;
    ollamaTags: string[];
  }): Promise<StartedCompare> {
    const session = this.requireSession(input.sessionId);
    const purpose = session.intake?.purpose;
    if (
      session.stage !== 'compare' ||
      session.recommendationId === null ||
      !purpose
    ) {
      throw new ChatStageInvalidError('추천을 받은 뒤에 비교할 수 있습니다');
    }
    this.assertIdle();

    const recommendation = this.deps.getRecommendation(
      session.recommendationId,
    );
    const candidateTags = new Map(
      (recommendation?.candidates ?? []).flatMap((c) =>
        c.ollamaTag ? [[normalizeOllamaTag(c.ollamaTag), c.ollamaTag]] : [],
      ),
    );
    const tags = input.ollamaTags.map((raw) => {
      const tag = candidateTags.get(normalizeOllamaTag(raw.trim()));
      if (!tag) {
        throw new ChatCompareInputError(`이번 추천 후보가 아닙니다: ${raw}`);
      }
      return tag;
    });
    if (new Set(tags).size !== tags.length) {
      throw new ChatCompareInputError('같은 모델을 두 번 고를 수 없습니다');
    }

    const installed = new Set(
      (await this.deps.listInstalledModels()).map(normalizeOllamaTag),
    );
    const missing = tags.filter(
      (tag) => !installed.has(normalizeOllamaTag(tag)),
    );
    const sizes = await Promise.all(
      missing.map((tag) => this.deps.getFileSizeBytes(tag)),
    );
    const requiredBytes = sizes.reduce<number>(
      (sum, size) => sum + (size ?? 0),
      0,
    );
    if (requiredBytes > 0) {
      const disk = await this.deps.checkDiskSpace(requiredBytes);
      if (!disk.sufficient) {
        throw new DiskSpaceInsufficientError(
          requiredBytes,
          disk.availableBytes,
        );
      }
    }
    // 위 확인(await) 사이에 다른 비교가 시작됐을 수 있다
    this.assertIdle();

    const job: CompareJob = {
      jobId: this.generateJobId(),
      sessionId: session.id,
      cancelled: false,
      pullJobId: null,
      runId: null,
    };
    this.active = job;
    const done = this.run(job, missing, tags, purpose)
      .catch((e: unknown) => {
        log.error(`비교 실패 jobId=${job.jobId}`, e);
        this.emit(job, 'failed');
      })
      .finally(() => {
        if (this.active === job) this.active = null;
      });
    return { jobId: job.jobId, done };
  }

  private assertIdle() {
    if (this.active) throw new ChatBusyError(this.active.sessionId);
  }

  // 진행 중인 받기·테스트를 멈춘다. 이미 받은 모델은 남긴다. 모르는 jobId면 false.
  cancelCompare(jobId: string): boolean {
    const job = this.active;
    if (!job || job.jobId !== jobId) return false;
    job.cancelled = true;
    if (job.pullJobId) this.deps.pull.cancel(job.pullJobId);
    if (job.runId !== null) this.deps.runner.cancel(job.runId);
    return true;
  }

  private emit(job: CompareJob, step: ChatCompareStep) {
    this.deps.onProgress({
      sessionId: job.sessionId,
      jobId: job.jobId,
      step,
      ...(job.runId === null ? {} : { runId: job.runId }),
    });
  }

  private async run(
    job: CompareJob,
    missing: string[],
    tags: string[],
    purpose: string,
  ): Promise<void> {
    for (const tag of missing) {
      if (job.cancelled) {
        this.emit(job, 'cancelled');
        return;
      }
      this.emit(job, 'pull');
      const handle = this.deps.pull.startPull(tag, this.deps.onPullProgress, {
        sessionId: job.sessionId,
      });
      job.pullJobId = handle.jobId;
      // 받기 실패(OLLAMA_UNAVAILABLE 등)는 reject되어 failed로 끝난다
      const outcome = await handle.completion;
      job.pullJobId = null;
      if (outcome.status === 'cancelled') {
        this.emit(job, 'cancelled');
        return;
      }
    }
    if (job.cancelled) {
      this.emit(job, 'cancelled');
      return;
    }

    const started = await this.deps.runner.start({
      modelTags: tags,
      purpose,
      mode: 'auto',
      sessionId: job.sessionId,
    });
    job.runId = started.runId;
    if (job.cancelled) this.deps.runner.cancel(started.runId);
    // 받는 사이에 세션이 지워졌으면 남길 곳이 없다
    if (this.deps.repo.getSession(job.sessionId)) {
      const at = this.stamp();
      this.deps.repo.updateSession(job.sessionId, { runId: started.runId }, at);
      addCard(
        this.deps.repo,
        job.sessionId,
        'compare',
        { runId: started.runId },
        at,
      );
    }
    this.emit(job, 'test');

    const status = await started.finished;
    this.emit(
      job,
      status === 'done'
        ? 'done'
        : status === 'cancelled'
          ? 'cancelled'
          : 'failed',
    );
  }
}
