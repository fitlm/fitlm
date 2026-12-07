import { describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_PULL_NOTICE,
  createPullBackground,
  pullSettledNotice,
  type PullBackgroundDeps,
} from './pull-background';

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(overrides: Partial<PullBackgroundDeps> = {}) {
  let active = false;
  let idle = deferred();
  let windows = 0;
  let focused = false;
  const quit = vi.fn();
  const notify = vi.fn();
  const cancelAll = vi.fn(() => 0);
  const deps: PullBackgroundDeps = {
    platform: 'win32',
    pulls: {
      hasActiveJobs: () => active,
      whenIdle: () => (active ? idle.promise : Promise.resolve()),
      cancelAll,
    },
    windowCount: () => windows,
    hasFocusedWindow: () => focused,
    quit,
    notify,
    delay: async () => undefined,
    ...overrides,
  };
  return {
    background: createPullBackground(deps),
    quit,
    notify,
    cancelAll,
    setActive: (value: boolean) => {
      active = value;
    },
    // 받기가 모두 끝난 것처럼 만든다
    finishPulls: () => {
      active = false;
      idle.resolve();
      idle = deferred();
    },
    setWindows: (count: number) => {
      windows = count;
    },
    setFocused: (value: boolean) => {
      focused = value;
    },
  };
}

describe('createPullBackground 창을 모두 닫았을 때(명세 F4-4)', () => {
  it('받는 중이 아니면 바로 종료한다', async () => {
    const t = setup();
    await t.background.handleAllWindowsClosed();
    expect(t.quit).toHaveBeenCalledTimes(1);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('macOS는 받는 중이 아니어도 종료하지 않는다(기존 동작)', async () => {
    const t = setup({ platform: 'darwin' });
    await t.background.handleAllWindowsClosed();
    expect(t.quit).not.toHaveBeenCalled();
  });

  it('받는 중이면 안내 알림을 띄우고 다 받은 뒤에 종료한다', async () => {
    const t = setup();
    t.setActive(true);

    const closing = t.background.handleAllWindowsClosed();
    await Promise.resolve();
    expect(t.notify).toHaveBeenCalledWith(BACKGROUND_PULL_NOTICE);
    expect(t.quit).not.toHaveBeenCalled();

    t.finishPulls();
    await closing;
    expect(t.quit).toHaveBeenCalledTimes(1);
  });

  it('유예 시간 동안 다음 받기가 이어지면 그것까지 기다린다', async () => {
    let afterGrace: () => void = () => undefined;
    const t = setup({
      delay: async () => {
        afterGrace();
      },
    });
    t.setActive(true);
    // 첫 유예 시간 동안 비교(F5-3)가 다음 모델을 건 것처럼 만든다
    afterGrace = () => {
      afterGrace = () => undefined;
      t.setActive(true);
    };

    const closing = t.background.handleAllWindowsClosed();
    t.finishPulls();
    await vi.waitFor(() => expect(t.notify).toHaveBeenCalled());
    await Promise.resolve();
    expect(t.quit).not.toHaveBeenCalled();

    t.finishPulls();
    await closing;
    expect(t.quit).toHaveBeenCalledTimes(1);
  });

  it('기다리는 동안 창을 다시 열었으면 종료하지 않는다', async () => {
    const t = setup();
    t.setActive(true);

    const closing = t.background.handleAllWindowsClosed();
    t.setWindows(1);
    t.finishPulls();
    await closing;

    expect(t.quit).not.toHaveBeenCalled();
  });

  it('기다리는 중에 다시 닫혀도 안내와 종료는 한 번만 한다', async () => {
    const t = setup();
    t.setActive(true);

    const first = t.background.handleAllWindowsClosed();
    const second = t.background.handleAllWindowsClosed();
    t.finishPulls();
    await Promise.all([first, second]);

    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.quit).toHaveBeenCalledTimes(1);
  });
});

describe('createPullBackground 직접 종료와 받기 결과 알림', () => {
  it('직접 종료하면 받기를 모두 취소한다', () => {
    const t = setup();
    t.background.handleBeforeQuit();
    expect(t.cancelAll).toHaveBeenCalledTimes(1);
  });

  it('포커스된 창이 없으면 성공·실패를 알린다', () => {
    const t = setup();
    t.background.handleSettled({
      jobId: 'j1',
      ollamaTag: 'qwen3:8b',
      status: 'completed',
    });
    t.background.handleSettled({
      jobId: 'j2',
      ollamaTag: 'gemma3:4b',
      status: 'failed',
      code: 'NETWORK_UNAVAILABLE',
    });

    expect(t.notify.mock.calls.map(([notice]) => notice)).toEqual([
      { title: '모델 받기 완료', body: 'qwen3:8b을(를) 다 받았어요.' },
      { title: '모델 받기 실패', body: 'gemma3:4b을(를) 받지 못했어요.' },
    ]);
  });

  it('창을 보고 있으면 알리지 않는다', () => {
    const t = setup();
    t.setFocused(true);
    t.background.handleSettled({
      jobId: 'j1',
      ollamaTag: 'qwen3:8b',
      status: 'completed',
    });
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('취소는 알리지 않는다', () => {
    expect(
      pullSettledNotice({
        jobId: 'j1',
        ollamaTag: 'qwen3:8b',
        status: 'cancelled',
      }),
    ).toBeNull();
  });
});
