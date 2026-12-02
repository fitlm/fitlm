// 외부 API(Hugging Face 등) 호출 실패. code는 기능명세 9장 에러 코드와 같다.
export type UpstreamErrorCode = 'NETWORK_UNAVAILABLE' | 'UPSTREAM_RATE_LIMITED';

export class UpstreamError extends Error {
  readonly code: UpstreamErrorCode;

  constructor(
    code: UpstreamErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'UpstreamError';
    this.code = code;
  }
}
