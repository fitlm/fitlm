// F1-3 후보 넓히기 파일 캐시. userData/cache/hf-candidates/ 에 둔다.
// 지워져도 다시 받으면 되는 캐시라 user.db에 넣지 않는다(docs/db-schema.md).
// 검색 결과는 1일, 저장소별 판정 값은 7일 쓴다(기간 판단은 서비스가 한다).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const HfRepoSummarySchema = z.strictObject({
  repoId: z.string().min(1),
  downloads: z.number().int().nonnegative(),
  baseModel: z.string().min(1).nullable(),
  license: z.string().min(1).nullable(),
  // null이면 저장소에 언어 정보가 없다(모름)
  languages: z.array(z.string().min(1)).nullable(),
  paramCount: z.number().int().positive().nullable(),
  contextLength: z.number().int().positive().nullable(),
  // gated·private·uncensored 류를 거른 결과. 사유는 기록용
  rejected: z.string().min(1).nullable(),
});

export type HfRepoSummary = z.infer<typeof HfRepoSummarySchema>;

const HfVariantSchema = z.strictObject({
  quantization: z.string().min(1),
  fileSizeBytes: z.number().int().positive(),
  ollamaTag: z.string().min(1),
});

const HfRepoSpecSchema = z.strictObject({
  repoId: z.string().min(1),
  name: z.string().min(1),
  baseModel: z.string().min(1),
  paramsB: z.number().positive(),
  // 빈 배열이면 언어를 모른다
  languages: z.array(z.string().min(1)),
  maxContext: z.number().int().positive(),
  license: z.string().min(1),
  numLayers: z.number().int().positive(),
  numKvHeads: z.number().int().positive(),
  headDim: z.number().int().positive(),
  variants: z.array(HfVariantSchema).min(1),
});

export type HfRepoSpec = z.infer<typeof HfRepoSpecSchema>;

const SearchEntrySchema = z.strictObject({
  version: z.literal(1),
  fetchedAt: z.iso.datetime(),
  repos: z.array(HfRepoSummarySchema),
});

const RepoEntrySchema = z.strictObject({
  // 2: 초안 모델 파일 제외·크기 확인 추가(2026-12-12). 1로 만든 값은 버리고 다시 받는다
  version: z.literal(2),
  fetchedAt: z.iso.datetime(),
  // 판정 값을 채울 수 없는 저장소면 null(다시 받아도 같으니 기간 안에는 다시 보지 않는다)
  spec: HfRepoSpecSchema.nullable(),
  // spec이 null인 이유. 기록용
  reason: z.string().min(1).nullable(),
});

export type HfSearchCacheEntry = z.infer<typeof SearchEntrySchema>;
export type HfRepoCacheEntry = z.infer<typeof RepoEntrySchema>;

export type HfCandidateCache = {
  // 없거나 깨진 파일이면 null(다시 받으면 된다)
  readSearch: (key: string) => Promise<HfSearchCacheEntry | null>;
  writeSearch: (key: string, entry: HfSearchCacheEntry) => Promise<void>;
  readRepo: (repoId: string) => Promise<HfRepoCacheEntry | null>;
  writeRepo: (repoId: string, entry: HfRepoCacheEntry) => Promise<void>;
};

// 키에 슬래시·공백이 들어가므로 파일 이름은 해시로 만든다.
function filePathOf(dir: string, kind: 'search' | 'repo', key: string) {
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 32);
  return path.join(dir, `${kind}-${hash}.json`);
}

async function readEntry<T>(
  file: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const entry = schema.safeParse(parsed);
  return entry.success ? entry.data : null;
}

async function writeEntry(dir: string, file: string, entry: unknown) {
  await mkdir(dir, { recursive: true });
  // 쓰다가 앱이 꺼져도 반쯤 쓴 파일을 읽지 않게 임시 파일에 쓴 뒤 바꾼다.
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, JSON.stringify(entry), 'utf8');
  await rename(temp, file);
}

export function createHfCandidateCache(dir: string): HfCandidateCache {
  return {
    readSearch: (key) =>
      readEntry(filePathOf(dir, 'search', key), SearchEntrySchema),
    writeSearch: (key, entry) =>
      writeEntry(dir, filePathOf(dir, 'search', key), entry),
    readRepo: (repoId) =>
      readEntry(filePathOf(dir, 'repo', repoId), RepoEntrySchema),
    writeRepo: (repoId, entry) =>
      writeEntry(dir, filePathOf(dir, 'repo', repoId), entry),
  };
}
