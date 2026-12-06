import { Card, PageHeader, Placeholder } from '../components/Page';

export function InstalledPage() {
  return (
    <div className="page">
      <PageHeader
        title="설치 모델"
        description="내 PC에 설치된 모델을 확인하고 정리합니다."
        actions={
          <button type="button" className="btn">
            다시 확인
          </button>
        }
      />
      <Card title="받는 중">
        <Placeholder minHeight={64}>
          진행률 막대 · 속도 · 취소 버튼 (F4-4)
        </Placeholder>
      </Card>
      <Card title="설치된 모델">
        <Placeholder minHeight={240}>
          모델별 크기 · 설치일 · 업데이트 배지(F4-3)
          <br />
          실행 설정(F4-6) · 삭제(F4-5) 버튼 (목록은 F4-1)
        </Placeholder>
      </Card>
    </div>
  );
}
