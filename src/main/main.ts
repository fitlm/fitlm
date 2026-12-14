import { app, BrowserWindow, Notification, shell } from 'electron';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import started from 'electron-squirrel-startup';
import { openUserDb } from './db/connection';
import { registerCompareIpc } from './ipc/compare';
import { registerChatIpc } from './ipc/chat';
import { registerGeminiIpc } from './ipc/gemini';
import { registerSettingsIpc } from './ipc/settings';
import { registerModelSettingsIpc } from './ipc/model-settings';
import { registerLeaderboardIpc } from './ipc/leaderboard';
import { registerModelsIpc } from './ipc/models';
import { registerTestIpc } from './ipc/test';
import { registerOllamaIpc } from './ipc/ollama';
import { registerGpusIpc } from './ipc/gpus';
import { registerDashboardIpc } from './ipc/dashboard';
import { registerHardwareIpc } from './ipc/hardware';
import { registerCompatIpc } from './ipc/compat';
import { registerRecommendIpc } from './ipc/recommend';
import { registerInstalledIpc } from './ipc/installed';
import { createOllamaClient } from './adapters/ollama';
import { initLogger, log } from './logger';
import { LocalModelLock } from './services/local-model-lock';
import {
  createPullBackground,
  type PullBackground,
  type PullNotice,
} from './services/pull-background';
import { PullManager } from './services/pull-manager';
import type { ResourceMonitor } from './services/resource-monitor';

// 앱은 하나만 실행한다. 창을 닫고 받는 중에(명세 F4-4) 다시 켜면 user.db와
// 받기 관리자가 둘이 되므로, 두 번째 실행은 기존 앱의 창을 띄우고 끝낸다.
const isPrimaryInstance = !started && app.requestSingleInstanceLock();

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (!isPrimaryInstance) {
  app.quit();
}

let userDb: DatabaseSync | null = null;
let resourceMonitor: ResourceMonitor | null = null;
let pullBackground: PullBackground | null = null;
// IPC 핸들러를 모두 등록한 뒤에만 창을 새로 만든다.
let ipcReady = false;

function showNotice(notice: PullNotice) {
  if (!Notification.isSupported()) return;
  new Notification(notice).show();
}

async function initUserDb() {
  try {
    userDb = await openUserDb(path.join(app.getPath('userData'), 'user.db'));
  } catch (e) {
    // DB를 못 열어도 Ollama 상태 확인 등 DB와 무관한 기능은 동작해야 한다.
    log.error('user.db 열기 실패', e);
  }
}

const createWindow = () => {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 앱 창에서는 외부 사이트를 열지 않는다. 새 창 링크(모델 카드 README 등, F1-11)는
  // http(s)만 기본 브라우저로 넘기고, 창 자체가 다른 페이지로 넘어가는 것은 막는다(12장 보안)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // 개발 서버 새로고침 같은 같은 출처 이동은 그대로 둔다
    const origin = (u: string) => URL.parse(u)?.origin;
    if (origin(url) !== origin(mainWindow.webContents.getURL()))
      event.preventDefault();
  });

  // 창을 최소화하거나 숨기면 대시보드 보내기를 멈추고 5초 수집으로 돌아간다(F6-1)
  const setVisible = (visible: boolean) =>
    resourceMonitor?.setWindowVisible(visible);
  mainWindow.on('minimize', () => setVisible(false));
  mainWindow.on('hide', () => setVisible(false));
  mainWindow.on('restore', () => setVisible(true));
  mainWindow.on('show', () => setVisible(true));

  // and load the index.html of the app.
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }

  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
  // 설치 이벤트 처리 중이거나 두 번째 실행이면 이미 종료 중이다.
  if (!isPrimaryInstance) return;
  initLogger({
    dir: path.join(app.getPath('userData'), 'logs'),
    echo: !app.isPackaged,
  });
  // DB를 쓰는 IPC 핸들러가 창보다 먼저 준비되도록 창을 만들기 전에 연다.
  await initUserDb();
  registerSettingsIpc(userDb);
  const gemini = registerGeminiIpc(userDb);
  // 테스트(F1-6)·해결 대화(F5-4)·비교 플레이그라운드(F1-10)는 로컬 모델을 한 번에 하나만 쓴다(명세 12장).
  // 생성 중인 모델은 메모리에서 내리거나(F6-2) 지우지 않는다(F4-5)
  const localModelLock = new LocalModelLock();
  registerModelsIpc();
  registerOllamaIpc(localModelLock);
  registerGpusIpc();
  resourceMonitor = registerDashboardIpc(userDb);
  const hardware = registerHardwareIpc(userDb);
  registerCompatIpc(userDb);
  registerLeaderboardIpc(userDb);
  const testRunner = registerTestIpc(userDb, gemini, localModelLock);
  registerRecommendIpc(userDb, gemini);
  // 모델 받기는 앱 전체에서 순서대로 한다. 설치 모델 탭(F4-4)과 챗봇 비교(F5-3)가 이 하나를 같이 쓴다.
  const ollama = createOllamaClient();
  const pullManager = new PullManager({
    streamFactory: (tag, signal) => ollama.pullStream({ model: tag, signal }),
  });
  // 모델 실행 설정(F4-6)의 문맥 길이는 해결 대화(F5-4)와 비교 플레이그라운드(F1-10)에만 쓴다
  const modelNumCtx = registerModelSettingsIpc(userDb);
  registerChatIpc(
    userDb,
    gemini,
    localModelLock,
    testRunner,
    pullManager,
    modelNumCtx,
  );
  registerCompareIpc(localModelLock, modelNumCtx);
  const installed = registerInstalledIpc(userDb, pullManager, localModelLock);
  // 창을 닫아도 받기를 이어 가고, 끝나면 OS 알림을 띄운다(명세 F4-4).
  pullBackground = createPullBackground({
    platform: process.platform,
    pulls: pullManager,
    windowCount: () => BrowserWindow.getAllWindows().length,
    hasFocusedWindow: () => BrowserWindow.getFocusedWindow() !== null,
    quit: () => app.quit(),
    notify: showNotice,
  });
  pullManager.setSettledListener(pullBackground.handleSettled);
  ipcReady = true;
  createWindow();
  // 기다리지 않고 시작한다. Ollama가 꺼져 있거나 실패해도 로그만 남기고 앱은 계속 동작한다.
  installed.scanInBackground();
  // 창이 뜬 뒤에 기다리지 않고 시작한다. 수집에 동의했을 때만(명세 F3-1) 저장된 프로필이 없으면 감지해 저장하고, 있으면 다시 감지해
  // 두 번 같은 결과가 나올 때만 바꾼다(명세 F3-1). 실패해도 앱은 계속 동작한다.
  hardware.detectInBackground();

  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
// 받는 중이면 다 받을 때까지 종료를 미룬다(pull-background).
app.on('window-all-closed', () => {
  if (pullBackground) {
    void pullBackground.handleAllWindowsClosed();
    return;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 두 번째 실행은 기존 창을 앞으로 가져온다. 받는 중에 창을 닫았다면 새로 연다.
app.on('second-instance', () => {
  // IPC 등록 전이면 곧 첫 창이 뜬다.
  if (!ipcReady) return;
  const [window] = BrowserWindow.getAllWindows();
  if (!window) {
    createWindow();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});

// 사용자가 직접 종료하면 받기를 취소한다(명세 F4-4).
app.on('before-quit', () => {
  pullBackground?.handleBeforeQuit();
});

app.on('will-quit', () => {
  resourceMonitor?.shutdown();
  userDb?.close();
  userDb = null;
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
