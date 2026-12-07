// 0~100(%) 값들을 width×height 상자의 꺾은선 path로. 측정 못 한 칸(null)에서는 선을 끊는다
export function sparkPath(
  values: (number | null)[],
  width: number,
  height: number,
): string {
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  let path = '';
  let drawing = false;
  values.forEach((v, i) => {
    if (v === null) {
      drawing = false;
      return;
    }
    const pct = Math.min(100, Math.max(0, v));
    const x = (i * step).toFixed(1);
    const y = (height - (pct / 100) * height).toFixed(1);
    path += `${drawing ? 'L' : 'M'}${x} ${y}`;
    drawing = true;
  });
  return path;
}

export function percent(
  used: number | null,
  total: number | null,
): number | null {
  return used === null || !total ? null : (used / total) * 100;
}
