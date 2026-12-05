import { Card, PageHeader, Placeholder } from '../components/Page';

export function SettingsPage() {
  return (
    <div className="page">
      <PageHeader
        title="설정"
        description="내 PC 사양과 Gemini 연동을 관리합니다."
      />
      <Card title="내 PC">
        <Placeholder>
          CPU · RAM · GPU/VRAM · 디스크 (F3-1) · 다시 감지 버튼
          <br />
          GPU 직접 선택(F3-2) · 수동 보정 저장(F3-3)
        </Placeholder>
      </Card>
      <Card title="Gemini API 키">
        <Placeholder>
          키 입력 · 확인 · 지우기 (F1-9)
          <br />
          &quot;보내는 정보&quot; 안내
        </Placeholder>
      </Card>
      <Card title="Ollama">
        <Placeholder>연결 상태 · 미설치 시 다운로드 안내 (F1-5)</Placeholder>
      </Card>
    </div>
  );
}
