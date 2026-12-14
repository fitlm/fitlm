// 로컬 모델 생성 공용 잠금(명세 12장 "동시 실행").
// 테스트(F1-6), 해결 대화(F5-4), 비교 플레이그라운드(F1-10)가 같은 잠금을 써서 한 번에 하나만 로컬 모델로 생성한다.
// 두 모델을 동시에 올리면 메모리가 부족하고 속도 측정도 섞이기 때문이다.

import { normalizeOllamaTag } from './model-test-runner';

export type LocalModelUser = 'test' | 'solve' | 'playground';

const BUSY_MESSAGES: Record<LocalModelUser, string> = {
  test: '모델 테스트가 로컬 모델로 생성 중입니다',
  solve: '해결 대화가 로컬 모델로 생성 중입니다',
  playground: '비교 플레이그라운드가 로컬 모델로 생성 중입니다',
};

export class LocalModelBusyError extends Error {
  readonly code = 'LOCAL_MODEL_BUSY';

  constructor(readonly holder: LocalModelUser) {
    super(BUSY_MESSAGES[holder]);
    this.name = 'LocalModelBusyError';
  }
}

export class LocalModelLock {
  private current: { user: LocalModelUser; models: Set<string> } | null = null;

  get holder(): LocalModelUser | null {
    return this.current?.user ?? null;
  }

  // 잠금을 잡고 푸는 함수를 돌려준다. 이미 잡혀 있으면 LOCAL_MODEL_BUSY.
  // models는 이번에 생성에 쓰는 모델 태그다. 메모리에서 내리기(ollama:unload, F6-2)가 확인한다.
  // 푸는 함수는 여러 번 불러도 한 번만 푼다.
  acquire(user: LocalModelUser, models: readonly string[] = []): () => void {
    if (this.current) throw new LocalModelBusyError(this.current.user);
    const held = { user, models: new Set(models.map(normalizeOllamaTag)) };
    this.current = held;
    return () => {
      if (this.current === held) this.current = null;
    };
  }

  // 이 모델로 생성 중이면 잡고 있는 쪽, 아니면 null
  holderUsing(ollamaTag: string): LocalModelUser | null {
    const current = this.current;
    if (!current || !current.models.has(normalizeOllamaTag(ollamaTag))) {
      return null;
    }
    return current.user;
  }
}
