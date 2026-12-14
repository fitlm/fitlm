// 모델 카드 README(F1-11)의 링크·이미지 주소. 상대 주소는 Hugging Face 저장소 기준으로 푼다.
// kind: 링크는 blob(파일 보기), 이미지는 resolve(파일 원본)
export function resolveReadmeUrl(
  raw: string,
  hfUrl: string | null,
  kind: 'blob' | 'resolve',
): URL | null {
  const base = hfUrl ? `${hfUrl.replace(/\/$/, '')}/${kind}/main/` : undefined;
  const url = URL.parse(raw, base);
  return url && (url.protocol === 'https:' || url.protocol === 'http:')
    ? url
    : null;
}

// 앱 창이 외부 이미지를 불러오지 않게 Hugging Face 도메인(https)만 허용한다(12장 보안)
export function isHfImage(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    (url.hostname === 'huggingface.co' ||
      url.hostname.endsWith('.huggingface.co'))
  );
}
