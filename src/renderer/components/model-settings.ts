// 실행 설정(F4-6) 창의 입력 규칙. 화면과 떼어 두어 테스트한다.

// 모델 상한을 모를 때 쓰는 앱 전체 최대(Main의 NUM_CTX_MAX와 같다)
export const APP_MAX_CONTEXT = 1_048_576;
// 해결 대화의 최소·기본 문맥 길이와 비교 플레이그라운드의 기본값(명세 F4-6 "기본값")
export const DEFAULT_CONTEXT = 8192;

const PRESETS = [4096, 8192, 16384, 32768, 65536, 131072];

export type NumCtxRange = { min: number; max: number | null };

export function upperOf(range: NumCtxRange): number {
  return range.max ?? APP_MAX_CONTEXT;
}

// 빠른 선택 버튼. 범위 안의 값만 두고, 모델 상한이 목록에 없으면 끝에 더한다
export function presetsFor(range: NumCtxRange): number[] {
  const upper = upperOf(range);
  const fit = PRESETS.filter((p) => p >= range.min && p <= upper);
  if (range.max !== null && !fit.includes(range.max)) fit.push(range.max);
  return fit;
}

export type ParsedNumCtx =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

// 입력칸의 글자를 저장할 값으로 바꾼다. 빈칸은 기본값(null)이다
export function parseNumCtx(text: string, range: NumCtxRange): ParsedNumCtx {
  const trimmed = text.replaceAll(',', '').trim();
  if (trimmed === '') return { ok: true, value: null };
  const value = Number(trimmed);
  const upper = upperOf(range);
  if (!Number.isInteger(value) || value < range.min || value > upper) {
    return {
      ok: false,
      error: `${range.min.toLocaleString()}~${upper.toLocaleString()} 사이의 정수를 넣어 주세요.`,
    };
  }
  return { ok: true, value };
}

// "길이 제한 늘리기"(F5-6)로 열 때 넣어 둘 값. 지금 쓰는 값의 두 배를 상한에서 자른다.
// 이미 상한이면 더 늘릴 수 없어 null(입력칸을 지금 값 그대로 둔다)이다
export function suggestNumCtx(
  current: number,
  range: NumCtxRange,
): number | null {
  const upper = upperOf(range);
  if (current >= upper) return null;
  return Math.min(current * 2, upper);
}
