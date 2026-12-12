// 모델 카드(F1-11) 파일 캐시. userData/cache/model-cards/{modelId}.json 에 둔다.
// 지워져도 다시 받으면 되는 캐시라 user.db에 넣지 않는다(docs/db-schema.md).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

// Hugging Face에서 받은 부분만 둔다. Ollama 정보는 설치 상태에 따라 바뀌므로 매번 새로 읽는다.
const ModelCardCacheEntrySchema = z.strictObject({
  version: z.literal(1),
  hfRepoId: z.string().min(1),
  architecture: z.string().min(1).nullable(),
  readme: z.string().nullable(),
  fetchedAt: z.iso.datetime(),
});

export type ModelCardCacheEntry = z.infer<typeof ModelCardCacheEntrySchema>;

export type ModelCardCache = {
  // 없거나 깨진 파일이면 null(다시 받으면 된다)
  read: (modelId: string) => Promise<ModelCardCacheEntry | null>;
  write: (modelId: string, entry: ModelCardCacheEntry) => Promise<void>;
};

// 기준 데이터 slug는 파일 이름으로 써도 경로를 벗어나지 않는다.
// 후보 넓히기 id(hf:{저장소})는 슬래시가 있어 해시로 파일 이름을 만든다(F1-3). 그 밖의 값은 막는다.
const SAFE_FILE_STEM = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;

function filePathOf(dir: string, modelId: string): string {
  if (SAFE_FILE_STEM.test(modelId)) {
    return path.join(dir, `${modelId}.json`);
  }
  if (modelId.startsWith('hf:') && modelId.length > 3) {
    const hash = createHash('sha256').update(modelId).digest('hex');
    return path.join(dir, `hf-${hash.slice(0, 32)}.json`);
  }
  throw new Error('모델 카드 캐시에 쓸 수 없는 modelId');
}

export function createModelCardCache(dir: string): ModelCardCache {
  return {
    async read(modelId) {
      let text: string;
      try {
        text = await readFile(filePathOf(dir, modelId), 'utf8');
      } catch {
        return null;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return null;
      }
      const entry = ModelCardCacheEntrySchema.safeParse(parsed);
      return entry.success ? entry.data : null;
    },

    async write(modelId, entry) {
      const target = filePathOf(dir, modelId);
      await mkdir(dir, { recursive: true });
      // 쓰다가 앱이 꺼져도 반쯤 쓴 파일을 읽지 않게 임시 파일에 쓴 뒤 바꾼다.
      const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temp, JSON.stringify(entry), 'utf8');
      await rename(temp, target);
    },
  };
}
