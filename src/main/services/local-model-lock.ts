// 로컬 모델 생성 공용 잠금(명세 12장 "동시 실행").
// 테스트(F1-6)와 해결 대화(F5-4)가 같은 잠금을 써서 한 번에 하나만 로컬 모델로 생성한다.
// 두 모델을 동시에 올리면 메모리가 부족하고 속도 측정도 섞이기 때문이다.

export type LocalModelUser = 'test' | 'solve';

export class LocalModelBusyError extends Error {
  readonly code = 'LOCAL_MODEL_BUSY';

  constructor(readonly holder: LocalModelUser) {
    super(
      holder === 'test'
        ? '모델 테스트가 로컬 모델로 생성 중입니다'
        : '해결 대화가 로컬 모델로 생성 중입니다',
    );
    this.name = 'LocalModelBusyError';
  }
}

export class LocalModelLock {
  private current: LocalModelUser | null = null;

  get holder(): LocalModelUser | null {
    return this.current;
  }

  // 잠금을 잡고 푸는 함수를 돌려준다. 이미 잡혀 있으면 LOCAL_MODEL_BUSY.
  // 푸는 함수는 여러 번 불러도 한 번만 푼다.
  acquire(user: LocalModelUser): () => void {
    if (this.current) throw new LocalModelBusyError(this.current);
    this.current = user;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.current = null;
    };
  }
}
