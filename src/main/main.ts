import { app, BrowserWindow } from 'electron';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import started from 'electron-squirrel-startup';
import { openUserDb } from './db/connection';
import { registerChatIpc } from './ipc/chat';
import { registerGeminiIpc } from './ipc/gemini';
import { registerSettingsIpc } from './ipc/settings';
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
import { PullManager } from './services/pull-manager';
import type { ResourceMonitor } from './services/resource-monitor';

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

let userDb: DatabaseSync | null = null;
let resourceMonitor: ResourceMonitor | null = null;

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
  initLogger({
    dir: path.join(app.getPath('userData'), 'logs'),
    echo: !app.isPackaged,
  });
  // DB를 쓰는 IPC 핸들러가 창보다 먼저 준비되도록 창을 만들기 전에 연다.
  await initUserDb();
  registerSettingsIpc(userDb);
  const gemini = registerGeminiIpc(userDb);
  // 테스트(F1-6)와 해결 대화(F5-4)는 로컬 모델을 한 번에 하나만 쓴다(명세 12장).
  // 생성 중인 모델은 메모리에서 내리지 않는다(F6-2)
  const localModelLock = new LocalModelLock();
  registerModelsIpc();
  registerOllamaIpc(localModelLock);
  registerGpusIpc();
  resourceMonitor = registerDashboardIpc();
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
  registerChatIpc(userDb, gemini, localModelLock, testRunner, pullManager);
  const installed = registerInstalledIpc(userDb, pullManager);
  createWindow();
  // 기다리지 않고 시작한다. Ollama가 꺼져 있거나 실패해도 로그만 남기고 앱은 계속 동작한다.
  installed.scanInBackground();
  // 창이 뜬 뒤에 기다리지 않고 시작한다. 저장된 프로필이 없을 때만 감지하고, 실패해도 앱은 계속 동작한다.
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
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  resourceMonitor?.shutdown();
  userDb?.close();
  userDb = null;
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
