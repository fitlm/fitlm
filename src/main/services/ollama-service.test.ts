import { describe, expect, it } from 'vitest';
import { OllamaError } from '../adapters/ollama';
import { getOllamaStatus } from './ollama-service';

describe('getOllamaStatus', () => {
  it('버전 응답이 오면 연결됨', async () => {
    let searched = false;
    const status = await getOllamaStatus({
      getVersion: async () => '0.12.3',
      findExecutable: async () => {
        searched = true;
        return null;
      },
    });

    expect(status).toEqual({
      installed: true,
      running: true,
      version: '0.12.3',
    });
    // 실행 중이면 설치 경로 탐색은 필요 없다.
    expect(searched).toBe(false);
  });

  it('응답이 없고 실행 파일이 있으면 꺼짐', async () => {
    const status = await getOllamaStatus({
      getVersion: async () => {
        throw new OllamaError('OLLAMA_UNAVAILABLE', '연결 실패');
      },
      findExecutable: async () => '/usr/local/bin/ollama',
    });

    expect(status).toEqual({ installed: true, running: false });
  });

  it('응답이 없고 실행 파일도 없으면 미설치', async () => {
    const status = await getOllamaStatus({
      getVersion: async () => {
        throw new OllamaError('OLLAMA_TIMEOUT', '응답 없음');
      },
      findExecutable: async () => null,
    });

    expect(status).toEqual({ installed: false, running: false });
  });

  it('Ollama 오류가 아닌 예외는 그대로 던진다', async () => {
    await expect(
      getOllamaStatus({
        getVersion: async () => {
          throw new Error('예상 못 한 오류');
        },
        findExecutable: async () => null,
      }),
    ).rejects.toThrow('예상 못 한 오류');
  });
});
