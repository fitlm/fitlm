// F4-3 ollama 행 새 버전 확인(명세 F4-3 `ollama`). 설치 digest를 공개 레지스트리의 태그와 비교하고,
// 업데이트면 받을 크기를 로컬 Ollama에 없는 레이어로 센다. 행 고르기는 installed-update.ts가 한다.
import { OllamaError } from '../adapters/ollama';
import {
  normalizeOllamaDigest,
  OllamaRegistryError,
  parseOllamaRegistryRef,
  type OllamaRegistryClient,
  type OllamaRegistryLayer,
} from '../adapters/ollama-registry';
import { log } from '../logger';
import type {
  UpdateChangedFile,
  UpdateCheckResponse,
  UpdateUndeterminedReason,
} from '../../shared/ipc';

// installedRevision·latestRevision은 digest 앞 12자다(hf 행의 sha256 앞 12자와 같은 모양)
const REVISION_PREFIX_LENGTH = 12;
const LAYER_MEDIA_TYPE_PREFIX = 'application/vnd.ollama.image.';

// 설치 기록에 판정에 필요한 값이 없다. 스캔이 채우는 값이라 저장 값이 잘못된 것이다(내부 오류).
// 핸들러는 INTERNAL_ERROR로 돌려주고 로그에는 이 이름을 남긴다.
export class OllamaRecordInvalidError extends Error {
  constructor(field: 'ollamaTag' | 'digest') {
    super(`설치 기록의 ${field} 값이 없거나 형식이 틀립니다`);
    this.name = 'OllamaRecordInvalidError';
  }
}

export type OllamaUpdateDeps = {
  registry: OllamaRegistryClient;
  // 로컬 Ollama에 blob이 있는지. 물을 수 없으면 OllamaError를 던진다(adapters/ollama.ts hasBlob)
  hasBlob: (digest: string) => Promise<boolean>;
  // manifest list 태그에서 Ollama가 어느 자식을 받을지 앱이 알 수 없으면 true.
  // Ollama는 Apple Silicon에서 mlx 자식을 먼저 고르는데, 그 규칙은 버전마다 다르고 물어볼 API가 없다.
  listChildUnknown: boolean;
};

export type OllamaUpdateInput = {
  // 저장한 원문 태그. 레지스트리가 대소문자를 무시하므로 그대로 보낸다
  ollamaTag: string | null;
  // 마지막 스캔 때 /api/tags가 준 digest
  digest: string | null;
};

// 레이어 종류(mediaType 끝)를 그대로 이름으로 쓴다. 종류를 나열해 거르지 않아 Ollama가 종류를 더해도 빠뜨리지 않는다.
function layerName(mediaType: string): string {
  const name = mediaType.startsWith(LAYER_MEDIA_TYPE_PREFIX)
    ? mediaType.slice(LAYER_MEDIA_TYPE_PREFIX.length)
    : '';
  return name || mediaType;
}

export function createOllamaUpdateCheck(deps: OllamaUpdateDeps) {
  // 로컬에 없는 레이어. 로컬 Ollama에 물을 수 없으면 null(틀릴 수 있는 크기는 내지 않는다).
  // config는 수백 바이트라 세지 않는다. 그래야 changedFiles 합과 downloadSizeBytes가 같다.
  async function missingLayers(
    layers: readonly OllamaRegistryLayer[],
  ): Promise<UpdateChangedFile[] | null> {
    const unique = [
      ...new Map(layers.map((layer) => [layer.digest, layer])).values(),
    ];
    const missing: UpdateChangedFile[] = [];
    // 하나씩 묻는다. 로컬 요청이라 레이어 몇 개는 금방 끝나고, Ollama가 멈췄으면 첫 요청에서 그쳐
    // 제한 시간을 한 번만 기다리고 요청을 더 쌓지 않는다.
    for (const layer of unique) {
      let present: boolean;
      try {
        present = await deps.hasBlob(layer.digest);
      } catch (e) {
        if (!(e instanceof OllamaError)) throw e;
        log.warn('받을 크기를 세려고 로컬 Ollama에 묻지 못했습니다', e);
        return null;
      }
      if (!present) {
        missing.push({
          fileName: layerName(layer.mediaType),
          sizeBytes: layer.sizeBytes,
        });
      }
    }
    return missing;
  }

  return async function check(
    input: OllamaUpdateInput,
  ): Promise<UpdateCheckResponse> {
    // 스캔은 태그를 늘 채우고, digest는 /api/tags가 모델마다 주는 값을 저장한다
    if (input.ollamaTag === null) {
      throw new OllamaRecordInvalidError('ollamaTag');
    }
    const installed = normalizeOllamaDigest(input.digest);
    if (installed === null) throw new OllamaRecordInvalidError('digest');
    const installedRevision = installed.slice(0, REVISION_PREFIX_LENGTH);

    const undetermined = (
      reason: UpdateUndeterminedReason,
    ): UpdateCheckResponse => ({
      installedRevision,
      latestRevision: null,
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: reason,
    });
    const upToDate = (latest: string): UpdateCheckResponse => ({
      installedRevision,
      latestRevision: latest.slice(0, REVISION_PREFIX_LENGTH),
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: null,
    });
    const updateFound = (
      latest: string,
      missing: UpdateChangedFile[] | null,
    ): UpdateCheckResponse => ({
      installedRevision,
      latestRevision: latest.slice(0, REVISION_PREFIX_LENGTH),
      hasUpdate: true,
      changedFiles: missing ?? [],
      downloadSizeBytes:
        missing === null
          ? null
          : missing.reduce((sum, file) => sum + file.sizeBytes, 0),
      undeterminedReason: null,
    });

    // hf.co/…나 개인 레지스트리 이름은 공개 레지스트리에 없어 묻지 않는다
    const ref = parseOllamaRegistryRef(input.ollamaTag);
    if (ref === null) return undetermined('source_not_found');

    // 업데이트가 없을 때(대부분)는 HEAD 하나로 끝난다.
    // 없는 태그: 레지스트리에서 내려갔거나, 레지스트리에 없는 이름으로 로컬에서 만든 모델이다.
    const latest = await deps.registry.headDigest(ref);
    if (latest === null) return undetermined('source_not_found');
    if (latest === installed) return upToDate(latest);

    // list 태그는 Ollama가 자식 하나(Apple Silicon이면 mlx)를 받아 그 digest를 낸다.
    // 기본 HEAD는 llamacpp 자식 digest라, 자식 중 하나와 같으면 최신이다.
    const listed = await deps.registry.getManifestOrList(ref);
    if (listed === null) {
      // 방금 HEAD가 있다고 한 태그라 없다고 판정하지 않는다. 다시 확인하면 HEAD부터 다시 묻는다.
      throw new OllamaRegistryError(
        'NETWORK_UNAVAILABLE',
        'Ollama 레지스트리가 확인한 태그의 manifest를 주지 않았습니다',
      );
    }
    if (listed.kind === 'list') {
      if (listed.childDigests.includes(installed)) return upToDate(installed);
      if (deps.listChildUnknown) return updateFound(latest, null);
    }

    // 일반 태그는 list Accept로 받은 본문이 곧 manifest다. list 태그는 Accept 없이 llamacpp 자식을 받는다.
    const manifest =
      listed.kind === 'manifest'
        ? listed
        : await deps.registry.getManifest(ref);
    // 업데이트는 이미 판정했다. 크기를 셀 manifest만 받지 못했다.
    if (manifest === null) return updateFound(latest, null);
    return updateFound(latest, await missingLayers(manifest.layers));
  };
}
