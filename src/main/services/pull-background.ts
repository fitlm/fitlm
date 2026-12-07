import type { PullManager, PullSettledInfo } from './pull-manager';

/**
 * 받기가 모두 끝난 뒤 앱을 끝내기 전에 기다리는 시간.
 * 완료 알림이 OS로 넘어갈 시간을 주고, 챗봇 비교(F5-3)처럼 한 모델을 받은 뒤
 * 다음 모델을 이어 거는 쪽이 줄을 설 틈을 준다.
 */
export const BACKGROUND_QUIT_GRACE_MS = 3_000;

export type PullNotice = { title: string; body: string };

/** 창을 닫았지만 받기가 남아 있을 때 한 번 띄운다. 트레이가 없어 앱이 꺼진 것처럼 보이기 때문이다. */
export const BACKGROUND_PULL_NOTICE: PullNotice = {
  title: '모델을 계속 받고 있어요',
  body: '창을 닫아도 받기는 계속돼요. 다 받으면 알려 드리고 앱을 종료할게요.',
};

/** 받기 결과 알림 문구. 취소는 사용자가 한 일이라 알리지 않는다. */
export function pullSettledNotice(info: PullSettledInfo): PullNotice | null {
  switch (info.status) {
    case 'completed':
      return {
        title: '모델 받기 완료',
        body: `${info.ollamaTag}을(를) 다 받았어요.`,
      };
    case 'failed':
      return {
        title: '모델 받기 실패',
        body: `${info.ollamaTag}을(를) 받지 못했어요.`,
      };
    case 'cancelled':
      return null;
  }
}

export interface PullBackgroundDeps {
  platform: NodeJS.Platform;
  pulls: Pick<PullManager, 'hasActiveJobs' | 'whenIdle' | 'cancelAll'>;
  windowCount: () => number;
  hasFocusedWindow: () => boolean;
  quit: () => void;
  notify: (notice: PullNotice) => void;
  delay?: (ms: number) => Promise<void>;
  graceMs?: number;
}

export interface PullBackground {
  /** `window-all-closed`에서 부른다. 받는 중이면 다 받을 때까지 종료를 미룬다. */
  handleAllWindowsClosed: () => Promise<void>;
  /** `before-quit`에서 부른다. 사용자가 직접 종료하면 받기를 취소한다. */
  handleBeforeQuit: () => void;
  /** `PullManager`의 settled 리스너로 건다. */
  handleSettled: (info: PullSettledInfo) => void;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * 창을 닫아도 받기를 이어 가는 앱 생명주기(명세 F4-4 "창을 닫아도 받기는 계속되고,
 * 완료하면 OS 알림"). Electron 값은 `main.ts`가 주입한다.
 */
export function createPullBackground(deps: PullBackgroundDeps): PullBackground {
  const delay = deps.delay ?? sleep;
  const graceMs = deps.graceMs ?? BACKGROUND_QUIT_GRACE_MS;
  let waiting = false;

  return {
    async handleAllWindowsClosed() {
      // macOS는 창을 모두 닫아도 앱이 남는 것이 관례라 받기도 그대로 이어진다.
      if (deps.platform === 'darwin') return;
      if (!deps.pulls.hasActiveJobs()) {
        deps.quit();
        return;
      }
      // 기다리는 중에 창을 다시 열었다 닫으면 이미 도는 기다림이 이어서 맡는다.
      if (waiting) return;
      waiting = true;
      deps.notify(BACKGROUND_PULL_NOTICE);
      try {
        do {
          await deps.pulls.whenIdle();
          await delay(graceMs);
        } while (deps.pulls.hasActiveJobs());
      } finally {
        waiting = false;
      }
      // 기다리는 동안 앱을 다시 켜서 창이 열렸으면 끝내지 않는다.
      if (deps.windowCount() === 0) {
        deps.quit();
      }
    },

    handleBeforeQuit() {
      // 받기가 끝나 스스로 종료할 때는 활성 작업이 없어 아무 일도 하지 않는다.
      deps.pulls.cancelAll();
    },

    handleSettled(info) {
      // 창을 보고 있으면 화면 진행률로 충분하다. 비교 시연 중에 알림이 끼어들지 않게 한다.
      if (deps.hasFocusedWindow()) return;
      const notice = pullSettledNotice(info);
      if (notice) deps.notify(notice);
    },
  };
}
