import { useEffect, useState } from 'react';
import type {
  GpuInfo,
  HardwareOverrideInput,
  HardwareProfile,
} from '../../shared/ipc';
import { errorMessage } from '../error-messages';

// 내 PC 사양 감지(F3-1) · GPU 검색(F3-2) · 수동 보정(F3-3)
export function useHardware() {
  const [profile, setProfile] = useState<HardwareProfile | null>(null);
  const [gpus, setGpus] = useState<GpuInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 감지가 실패하면 GPU 직접 선택으로 안내한다(기능명세 F3-1 예외)
  const [detectFailed, setDetectFailed] = useState(false);
  // F3-1 수집 동의. undefined는 아직 불러오는 중, null은 아직 묻지 않음
  const [consent, setConsentState] = useState<boolean | null | undefined>();

  useEffect(() => {
    void (async () => {
      const res = await window.fitlm.hardware.getConsent();
      if (!res.ok) {
        setError(errorMessage(res.code));
        return;
      }
      setConsentState(res.data.granted);
      // 동의하지 않았어도 직접 입력한 사양이 있으면 저장본을 받는다
      void detect(false);
    })();
    void searchGpus('');
  }, []);

  async function run(
    call: () => ReturnType<typeof window.fitlm.hardware.detect>,
  ) {
    setBusy(true);
    setError(null);
    const res = await call();
    if (res.ok) {
      setProfile(res.data);
      setDetectFailed(false);
    } else if (res.code === 'HARDWARE_CONSENT_REQUIRED') {
      // 저장본이 없을 뿐이다. 동의 안내나 직접 입력 폼이 이미 보인다
    } else {
      setError(errorMessage(res.code));
      if (res.code === 'HARDWARE_DETECT_FAILED') setDetectFailed(true);
      // 기준 데이터가 바뀌어 고른 GPU가 없어졌으면 목록을 새로 받는다
      if (res.code === 'GPU_NOT_FOUND') void searchGpus('');
    }
    setBusy(false);
    return res.ok;
  }

  // force가 false면 저장된 프로필을 먼저 돌려받는다
  function detect(force: boolean) {
    return run(() => window.fitlm.hardware.detect({ force }));
  }

  // null이면 보정을 지우고 다시 감지한다
  function saveOverride(input: HardwareOverrideInput | null) {
    return run(() => window.fitlm.hardware.saveOverride(input));
  }

  // 동의하면 바로 감지하고, 거부·철회하면 Main이 저장된 사양을 지운다
  async function setConsent(granted: boolean) {
    setBusy(true);
    setError(null);
    const res = await window.fitlm.hardware.setConsent({ granted });
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.code));
      return false;
    }
    setConsentState(granted);
    if (granted) await detect(true);
    else {
      setProfile(null);
      setDetectFailed(false);
    }
    return true;
  }

  async function searchGpus(q: string) {
    const res = await window.fitlm.gpus.list({ q });
    if (res.ok) setGpus(res.data.items);
    else setError(errorMessage(res.code));
  }

  return {
    profile,
    gpus,
    busy,
    error,
    detectFailed,
    consent,
    setConsent,
    detect,
    saveOverride,
    searchGpus,
  };
}

// 앱 첫 화면용. 이미 온보딩을 마친 사용자도 수집 동의를 아직 답하지 않았으면 동의 화면을 띄운다(F3-1).
// asked가 undefined면 아직 불러오는 중이거나 조회에 실패한 것이라 화면을 막지 않는다.
export function useHardwareConsentAsked() {
  const [asked, setAsked] = useState<boolean>();

  useEffect(() => {
    void (async () => {
      const res = await window.fitlm.hardware.getConsent();
      if (res.ok) setAsked(res.data.granted !== null);
    })();
  }, []);

  return { asked, markAsked: () => setAsked(true) };
}
