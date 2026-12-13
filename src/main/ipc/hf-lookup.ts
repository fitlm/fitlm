// 후보 넓히기(F1-3) 캐시·클라이언트를 모델 상세·카드(F1-2·F1-11)와 챗봇 비교(F5-3)가 같이 쓴다.
// 추천 때 받은 값을 그대로 보여 주려고 같은 캐시 폴더를 쓴다.
import path from 'node:path';
import { app } from 'electron';
import { createHfCandidateCache } from '../adapters/hf-candidate-cache';
import { createHfSearchClient } from '../adapters/hf-search';
import type { HfLookupDeps } from '../services/hf-candidates';

export function hfCandidateCacheDir(): string {
  return path.join(app.getPath('userData'), 'cache', 'hf-candidates');
}

export function createHfLookupDeps(): HfLookupDeps {
  return {
    client: createHfSearchClient(),
    cache: createHfCandidateCache(hfCandidateCacheDir()),
  };
}
