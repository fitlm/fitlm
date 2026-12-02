// hardware_profile 읽기 전용. 쓰기(감지·보정)는 F3-1·F3-3 담당이라 여기서 하지 않는다.
// F1-3이 hardware 입력을 생략했을 때 저장된 프로필을 쓰기 위해서만 읽는다.
import type { DatabaseSync } from 'node:sqlite';
import type { HardwareInput } from '../../shared/ipc';
import { readNullableNumber, readNumber, readString, type Row } from './rows';

const MEMORY_TYPES = ['dedicated', 'unified', 'cpu_only'] as const;
const OSES = ['win32', 'darwin', 'linux'] as const;

function pick<T extends string>(
  allowed: readonly T[],
  value: string,
): T | undefined {
  return allowed.find((a) => a === value);
}

function readGpuNames(row: Row): { name: string }[] {
  const parsed: unknown = JSON.parse(readString(row, 'gpus_json'));
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((g) =>
    typeof g === 'object' &&
    g !== null &&
    'name' in g &&
    typeof g.name === 'string'
      ? [{ name: g.name }]
      : [],
  );
}

export function createHardwareProfileReader(db: DatabaseSync) {
  const select = db.prepare(
    `SELECT gpus_json, memory_type, available_bytes, bandwidth_bytes_per_sec,
            ram_bytes, os, override_available_bytes
       FROM hardware_profile WHERE id = 1`,
  );
  return {
    getStoredHardware(): HardwareInput | null {
      const row = select.get();
      if (!row) return null;
      // 수동 보정(F3-3)이 있으면 자동 감지 값보다 우선한다.
      const override = readNullableNumber(row, 'override_available_bytes');
      return {
        availableBytes: override ?? readNumber(row, 'available_bytes'),
        bandwidthBytesPerSec: readNullableNumber(
          row,
          'bandwidth_bytes_per_sec',
        ),
        memoryType: pick(MEMORY_TYPES, readString(row, 'memory_type')),
        ramBytes: readNumber(row, 'ram_bytes'),
        os: pick(OSES, readString(row, 'os')),
        gpus: readGpuNames(row),
      };
    },
  };
}
