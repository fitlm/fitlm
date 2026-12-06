import { Card, PageHeader, Placeholder } from '../components/Page';

export function LeaderboardPage() {
  return (
    <div className="page">
      <PageHeader
        title="리더보드"
        description="리더보드 스냅샷을 비교해 새로 올라온 모델을 확인합니다."
        actions={
          <button type="button" className="btn">
            새로 받기
          </button>
        }
      />
      <Card title="스냅샷 선택">
        <Placeholder minHeight={56}>스냅샷 두 개 드롭다운 (F2-2)</Placeholder>
      </Card>
      <div className="grid-2">
        <Card title="신규">
          <Placeholder>추가된 모델 (F2-3)</Placeholder>
        </Card>
        <Card title="삭제">
          <Placeholder>빠진 모델 (F2-3)</Placeholder>
        </Card>
        <Card title="변동">
          <Placeholder>점수가 바뀐 모델 (F2-3)</Placeholder>
        </Card>
      </div>
      <p className="nav-desc">출처: LMArena (CC-BY-4.0)</p>
    </div>
  );
}
