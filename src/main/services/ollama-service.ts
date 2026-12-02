import { OllamaError } from '../adapters/ollama';
import type { OllamaStatus } from '../../shared/ipc';

export type OllamaStatusDeps = {
  getVersion: () => Promise<string>;
  findExecutable: () => Promise<string | null>;
};

export async function getOllamaStatus(
  deps: OllamaStatusDeps,
): Promise<OllamaStatus> {
  try {
    const version = await deps.getVersion();
    // 응답이 오면 Docker 등 실행 파일을 못 찾는 설치 방식이어도 설치된 것으로 본다.
    return { installed: true, running: true, version };
  } catch (e) {
    if (!(e instanceof OllamaError)) throw e;
  }
  const executable = await deps.findExecutable();
  return { installed: executable !== null, running: false };
}
