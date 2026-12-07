import { useState } from 'react';
import { useHardware } from '../hooks/use-hardware';
import { ProfileView } from './HardwareCard';
import { Card } from './Page';

// shortcut: 확인 여부를 settings 채널이 아니라 렌더러 localStorage에 둔다(허용 키에 없음), 다른 기기와 맞춰야 하면 settings 키로 옮기기
const DONE_KEY = 'fitlm.onboardingDone';

// 첫 실행 온보딩 (F3-1 화면): 감지 결과를 보여 주고 "맞아요 / 고칠게요"를 묻는다
export function Onboarding({ onFix }: { onFix: () => void }) {
  const [done, setDone] = useState(
    () => localStorage.getItem(DONE_KEY) === '1',
  );

  function close() {
    localStorage.setItem(DONE_KEY, '1');
    setDone(true);
  }

  if (done) return null;
  return <OnboardingCard onClose={close} onFix={onFix} />;
}

// 확인을 마친 뒤에는 사양을 다시 읽지 않도록 감지 훅을 이 안에서만 쓴다
function OnboardingCard({
  onClose,
  onFix,
}: {
  onClose: () => void;
  onFix: () => void;
}) {
  const hw = useHardware();
  // 이미 직접 보정했으면 물을 필요가 없다
  if (hw.profile?.confidence === 'manual') return null;

  function fix() {
    onClose();
    onFix();
  }

  return (
    <Card title="내 PC 사양을 확인해 주세요">
      {!hw.profile && !hw.detectFailed && (
        <p className="muted">PC 사양을 확인하는 중…</p>
      )}
      {hw.detectFailed && (
        <p className="form-error" role="alert">
          {hw.error}
        </p>
      )}
      {hw.profile && (
        <>
          <p className="nav-desc">
            이 사양으로 실행할 수 있는 모델을 골라 드려요. 다르면 고쳐 주세요.
          </p>
          <ProfileView profile={hw.profile} />
        </>
      )}
      <div className="ollama-actions">
        {hw.profile && (
          <button type="button" className="btn btn-primary" onClick={onClose}>
            맞아요
          </button>
        )}
        <button
          type="button"
          className={hw.profile ? 'btn' : 'btn btn-primary'}
          onClick={fix}
        >
          {hw.profile ? '고칠게요' : 'GPU 직접 고르기'}
        </button>
      </div>
    </Card>
  );
}
