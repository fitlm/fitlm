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

  useEffect(() => {
    void detect(false);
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
    detect,
    saveOverride,
    searchGpus,
  };
}
