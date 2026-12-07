import { useEffect, useState } from 'react';
import { errorMessage } from '../error-messages';

// F1-4 추천 설명에 쓸 로컬 모델(settings explainModel). null이면 설치된 모델 중 가장 작은 것
export function useExplainModel() {
  const [value, setValue] = useState<string | null | undefined>(undefined);
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void (async () => {
      const [setting, installed] = await Promise.all([
        window.fitlm.settings.get({ key: 'explainModel' }),
        window.fitlm.installed.list(),
      ]);
      if (setting.ok) setValue(setting.data.value);
      else setError(errorMessage(setting.code));
      if (installed.ok)
        setTags(installed.data.items.flatMap((m) => m.ollamaTag ?? []));
    })();
  }, []);

  async function save(next: string | null) {
    setSaved(false);
    const res = await window.fitlm.settings.set({
      key: 'explainModel',
      value: next,
    });
    if (!res.ok) return setError(errorMessage(res.code));
    setError(null);
    setValue(next);
    setSaved(true);
  }

  return { value, tags, error, saved, save };
}
