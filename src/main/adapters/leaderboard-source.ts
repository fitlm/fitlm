// F2-1: 리더보드 출처가 아직 정해지지 않았으므로 출처별 어댑터가 따를 계약만 둔다.
// 출처가 바뀌어도 이 인터페이스를 구현한 어댑터만 교체하면 된다.

export type LeaderboardRawEntry = {
  model: string;
  hfRepoId: string | null;
  score: number;
};

export type LeaderboardSource = {
  // 스냅샷의 source 컬럼에 저장되는 출처 식별자
  readonly id: string;
  fetchEntries: (signal?: AbortSignal) => Promise<LeaderboardRawEntry[]>;
};
