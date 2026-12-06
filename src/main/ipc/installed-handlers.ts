// installed:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { OllamaError } from '../adapters/ollama';
import type { InstalledModelRecord } from '../db/installed-repository';
import { log } from '../logger';
import type { InstalledScanResult } from '../services/installed-scan';
import type { InstalledModel, IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export type InstalledScanner = () => Promise<InstalledScanResult>;

// digest 같은 저장소 내부 값은 명세 InstalledModel에 없어 뺀다.
export function toInstalledModel(record: InstalledModelRecord): InstalledModel {
  return {
    id: record.id,
    modelId: record.modelId,
    model: record.model,
    ollamaTag: record.ollamaTag,
    quantization: record.quantization,
    revisionSha: record.revisionSha,
    installedAt: record.installedAt,
    source: record.source,
    sizeBytes: record.sizeBytes,
    filePath: record.filePath,
    removedAt: record.removedAt,
  };
}

// user.db를 열지 못했으면 scanner가 null이다. 핸들러는 등록해 두고 INTERNAL_ERROR를 돌려준다.
export function createInstalledHandlers(scanner: InstalledScanner | null) {
  // 앱 시작 스캔과 탭 진입 스캔이 겹치면 새로 시작하지 않고 진행 중인 결과를 함께 쓴다.
  let inFlight: Promise<InstalledScanResult> | null = null;

  function scanOnce(run: InstalledScanner): Promise<InstalledScanResult> {
    if (inFlight === null) {
      const current = run().finally(() => {
        inFlight = null;
      });
      inFlight = current;
    }
    return inFlight;
  }

  async function scan(): Promise<IpcResult<{ items: InstalledModel[] }>> {
    if (scanner === null) {
      return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
    }
    try {
      const result = await scanOnce(scanner);
      log.info(
        `설치 모델 스캔: 추가 ${result.added}, 갱신 ${result.updated}, 삭제 ${result.removed}, 변경 없음 ${result.unchanged}, 건너뜀 ${result.skippedInvalid}`,
      );
      return ok({ items: result.items.map(toInstalledModel) });
    } catch (e) {
      if (e instanceof OllamaError) {
        return fail(e.code, e.message);
      }
      log.error('설치 모델 스캔 실패', e);
      return fail('INTERNAL_ERROR', '설치 모델을 확인하지 못했습니다');
    }
  }

  return {
    scan,

    /** 앱 시작 때 부른다. 기다리지 않고 시작하며 실패는 로그만 남긴다. */
    scanInBackground(): void {
      void scan().then((result) => {
        if (!result.ok) {
          log.warn(`시작 때 설치 모델 스캔 실패: ${result.code}`);
        }
      });
    },
  };
}
