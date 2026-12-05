import { Card, PageHeader, Placeholder } from '../components/Page';

// 기능명세서 9장 화면: 요약 카드 4개, 왼쪽 자원 게이지, 오른쪽 사용량, 아래 실행 중인 모델
const SUMMARY = [
  '설치 모델',
  '메모리에 올라간 모델',
  '진행 중 세션',
  '완료된 테스트',
] as const;

export function DashboardPage() {
  return (
    <div className="page">
      <PageHeader
        title="대시보드"
        description="로컬 모델이 내 PC 자원을 얼마나 쓰는지 한 화면에서 봅니다."
      />

      <div className="grid-4">
        {SUMMARY.map((label) => (
          <div key={label} className="card">
            <div className="nav-desc">{label}</div>
            <div className="card-title">–</div>
          </div>
        ))}
      </div>

      <div className="dashboard-body">
        <Card title="자원 사용률">
          <Placeholder minHeight={240}>
            게이지: CPU · RAM · GPU · VRAM (F6-1)
            <br />
            최근 30분 꺾은선 그래프
          </Placeholder>
        </Card>
        <Card title="추론 사용량">
          <Placeholder minHeight={240}>
            막대 그래프 + 기간 선택 15분 / 1시간 / 24시간 / 7일 (F6-3)
          </Placeholder>
        </Card>
      </div>

      <Card title="실행 중인 모델">
        <Placeholder>모델 · GPU/CPU 분배 · 내리기 버튼 (F6-2)</Placeholder>
      </Card>
    </div>
  );
}
