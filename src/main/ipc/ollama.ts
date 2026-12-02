import { ipcMain, shell } from 'electron';
import {
  createOllamaClient,
  findOllamaExecutable,
  OLLAMA_DOWNLOAD_URL,
} from '../adapters/ollama';
import { log } from '../logger';
import { getOllamaStatus } from '../services/ollama-service';
import { IPC, type IpcResult, type OllamaStatus } from '../../shared/ipc';
import { fail, ok } from './result';

export function registerOllamaIpc() {
  const client = createOllamaClient();

  ipcMain.handle(
    IPC.ollama.status,
    async (): Promise<IpcResult<OllamaStatus>> => {
      try {
        const status = await getOllamaStatus({
          getVersion: client.getVersion,
          findExecutable: () => findOllamaExecutable(),
        });
        return ok(status);
      } catch (e) {
        log.error('Ollama 상태 확인 실패', e);
        return fail('INTERNAL_ERROR', 'Ollama 상태를 확인하지 못했습니다');
      }
    },
  );

  // 렌더러가 URL을 넘기지 않게 해서 임의 주소를 열 수 없도록 한다.
  ipcMain.handle(
    IPC.ollama.openDownload,
    async (): Promise<IpcResult<null>> => {
      try {
        await shell.openExternal(OLLAMA_DOWNLOAD_URL);
        return ok(null);
      } catch (e) {
        log.error('Ollama 다운로드 페이지 열기 실패', e);
        return fail('INTERNAL_ERROR', '다운로드 페이지를 열지 못했습니다');
      }
    },
  );
}
