// F2-1 리더보드 출처: LMArena(lmarena-ai/leaderboard-dataset, CC-BY-4.0).
// Hugging Face datasets-server의 공식 JSON API로 받아 화면 HTML 파싱에 기대지 않는다.
import { z } from 'zod';
import type {
  LeaderboardRawEntry,
  LeaderboardSource,
} from './leaderboard-source';
import { UpstreamError } from './upstream-error';

export const LMARENA_SOURCE_ID = 'lmarena-text-overall';
export const LMARENA_DATASET_URL =
  'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset';

const FILTER_URL = 'https://datasets-server.huggingface.co/filter';
const DATASET = 'lmarena-ai/leaderboard-dataset';
// 텍스트 대화 리더보드의 최신 발표분, 전체(overall) 카테고리
const CONFIG = 'text';
const SPLIT = 'latest';
const WHERE = `"category" = 'overall'`;
// datasets-server가 한 번에 돌려주는 최대 행 수
const PAGE_SIZE = 100;
// 응답이 이상해도 끝없이 요청하지 않도록 상한을 둔다(현재 약 430행).
const MAX_PAGES = 50;
const TIMEOUT_MS = 30_000;

const RowSchema = z.object({
  model_name: z.string().min(1),
  license: z.string().nullable(),
  rating: z.number(),
});

const PageSchema = z.object({
  rows: z.array(z.object({ row: z.unknown() })),
  num_rows_total: z.number().int().nonnegative(),
});

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type LmArenaSourceOptions = {
  fetch?: FetchFn;
  timeoutMs?: number;
};

// 로컬에서 돌릴 수 없는 독점 모델은 비교 대상이 아니므로 뺀다.
function isOpenLicense(license: string | null): boolean {
  return license !== null && license.trim().toLowerCase() !== 'proprietary';
}

export function createLmArenaSource(
  options: LmArenaSourceOptions = {},
): LeaderboardSource {
  const fetchFn = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  async function fetchPage(offset: number, signal?: AbortSignal) {
    const params = new URLSearchParams({
      dataset: DATASET,
      config: CONFIG,
      split: SPLIT,
      where: WHERE,
      offset: String(offset),
      length: String(PAGE_SIZE),
    });
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(`${FILTER_URL}?${params}`, {
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new UpstreamError('NETWORK_UNAVAILABLE', 'LMArena 연결 실패', {
        cause: e,
      });
    }
    if (res.status === 429) {
      throw new UpstreamError(
        'UPSTREAM_RATE_LIMITED',
        'LMArena 요청 한도 초과',
      );
    }
    if (!res.ok) {
      throw new UpstreamError(
        'NETWORK_UNAVAILABLE',
        `LMArena HTTP ${res.status}`,
      );
    }
    // 형식이 바뀐 것은 네트워크 문제가 아니라 어댑터를 고쳐야 하는 문제라 일반 오류로 던진다.
    return PageSchema.parse(await res.json());
  }

  return {
    id: LMARENA_SOURCE_ID,
    async fetchEntries(signal) {
      const entries: LeaderboardRawEntry[] = [];
      let offset = 0;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const { rows, num_rows_total: total } = await fetchPage(offset, signal);
        for (const { row } of rows) {
          // 행 하나라도 형식이 다르면 일부만 저장하지 않도록 전체를 실패시킨다.
          const parsed = RowSchema.parse(row);
          if (!isOpenLicense(parsed.license)) continue;
          entries.push({
            model: parsed.model_name.trim(),
            hfRepoId: null,
            score: parsed.rating,
          });
        }
        offset += rows.length;
        if (rows.length === 0 || offset >= total) return entries;
      }
      throw new Error(`LMArena 응답이 ${MAX_PAGES}페이지를 넘음`);
    },
  };
}
