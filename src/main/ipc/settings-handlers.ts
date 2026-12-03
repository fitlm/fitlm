// settings:* 핸들러 본문. electron을 import하지 않아 IPC 없이 테스트한다.
import { z } from 'zod';
import { log } from '../logger';
import {
  APP_SETTING_KEYS,
  APP_SETTING_SCHEMAS,
  readAppSetting,
  writeAppSetting,
  type AppSettingsStore,
} from '../services/app-settings';
import type { AppSettingKey, IpcResult } from '../../shared/ipc';
import { fail, ok } from './result';

const KeySchema = z.enum(APP_SETTING_KEYS);

const GetInputSchema = z.strictObject({ key: KeySchema });

const SetInputSchema = z.strictObject({ key: KeySchema, value: z.unknown() });

const DB_UNAVAILABLE_MESSAGE = '데이터베이스를 열지 못했습니다';

export function createSettingsHandlers(store: AppSettingsStore | null) {
  return {
    async get(
      raw: unknown,
    ): Promise<IpcResult<{ key: AppSettingKey; value: unknown }>> {
      const input = GetInputSchema.safeParse(raw);
      if (!input.success) {
        return fail('VALIDATION_ERROR', '허용되지 않은 설정 키입니다');
      }
      if (!store) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        const { key } = input.data;
        return ok({ key, value: readAppSetting(store, key) });
      } catch (e) {
        log.error('설정 조회 실패', e);
        return fail('INTERNAL_ERROR', '설정을 불러오지 못했습니다');
      }
    },

    async set(raw: unknown): Promise<IpcResult<null>> {
      const input = SetInputSchema.safeParse(raw);
      if (!input.success) {
        // 허용 목록 밖 키(geminiApiKey 등)는 값과 관계없이 여기서 막힌다.
        return fail('VALIDATION_ERROR', '허용되지 않은 설정 키입니다');
      }
      const { key } = input.data;
      const value = APP_SETTING_SCHEMAS[key].safeParse(input.data.value);
      if (!value.success) {
        return fail('VALIDATION_ERROR', z.prettifyError(value.error));
      }
      if (!store) return fail('INTERNAL_ERROR', DB_UNAVAILABLE_MESSAGE);
      try {
        writeAppSetting(store, key, value.data);
        return ok(null);
      } catch (e) {
        log.error('설정 저장 실패', e);
        return fail('INTERNAL_ERROR', '설정을 저장하지 못했습니다');
      }
    },
  };
}
