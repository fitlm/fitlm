import { Card, PageHeader, Placeholder } from '../components/Page';

export function ModelsPage() {
  return (
    <div className="page">
      <PageHeader
        title="모델 탐색"
        description="내 PC에서 실행할 수 있는 모델을 찾고 자세히 봅니다."
      />
      <Card title="필터">
        <Placeholder minHeight={56}>
          용도 · 언어 · 실행 가능 여부 (F1-1)
        </Placeholder>
      </Card>
      <div className="grid-2">
        <Card title="모델 목록">
          <Placeholder minHeight={320}>
            모델 카드: 이름 · 파라미터 · 용량 · ok/tight 배지 (F1-1)
          </Placeholder>
        </Card>
        <Card title="모델 상세">
          <Placeholder minHeight={320}>
            양자화 목록(F1-2) · 양자화×문맥 길이 판정 표(F3-4)
            <br />
            모델 카드 탭(F1-11) · 설치 버튼(F4-4)
          </Placeholder>
        </Card>
      </div>
    </div>
  );
}
