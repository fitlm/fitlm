// hardware_profile 읽기·쓰기·수동 보정 저장소(F1-3·F3-1·F3-3).
// createHardwareProfileReader는 감지 값만 읽는다. 보정 반영은 services/hardware-resolve가 맡는다.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { NativeHardwareProfile } from '../adapters/hardware-native';
import type {
  GpuInfo,
  HardwareInput,
  HardwareMemoryType,
  HardwareOs,
} from '../../shared/ipc';
import { withTransaction } from './connection';
import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
  type Row,
} from './rows';

const MEMORY_TYPES: readonly HardwareMemoryType[] = [
  'dedicated',
  'unified',
  'cpu_only',
];
const OSES: readonly HardwareOs[] = ['win32', 'darwin', 'linux'];
const CONFIDENCES: readonly ('detected' | 'partial')[] = [
  'detected',
  'partial',
];

const DETECTED_COLUMNS = `gpus_json, memory_type, available_bytes, bandwidth_bytes_per_sec,
  ram_bytes, cpu_cores, cpu_model, os, confidence, detected_at`;
const OVERRIDE_COLUMNS =
  'override_gpu_id, override_available_bytes, override_updated_at';

export type HardwareProfileOverride = {
  gpuId: string | null;
  availableBytes: number | null;
  updatedAt: string;
};

export type StoredHardwareProfile = {
  gpus: GpuInfo<string>[];
  memoryType: HardwareMemoryType;
  availableBytes: number;
  bandwidthBytesPerSec: number | null;
  ramBytes: number;
  cpuCores: number;
  cpuModel: string;
  os: HardwareOs;
  confidence: 'detected' | 'partial';
  detectedAt: string;
  override: HardwareProfileOverride | null;
};

export type SaveOverrideInput = {
  gpuId: string | null;
  availableBytes: number | null;
};

export type HardwareProfileRepository = {
  get: () => StoredHardwareProfile | null;
  getStoredHardware: () => HardwareInput | null;
  saveDetected: (
    profile: NativeHardwareProfile<string>,
    options?: { clearOverride?: boolean },
  ) => StoredHardwareProfile;
  saveOverride: (
    override: SaveOverrideInput,
    fallbackDetected?: NativeHardwareProfile<string>,
  ) => StoredHardwareProfile;
  clearOverride: () => void;
  // 동의 철회(F3-1) 때 감지·보정 값을 모두 지운다.
  delete: () => void;
};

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

function readEnumColumn<T extends string>(
  row: Row,
  column: string,
  allowed: readonly T[],
): T {
  const value = readString(row, column);
  const parsed = pick(allowed, value);
  if (!parsed) {
    throw new Error(`알 수 없는 hardware_profile.${column}: ${value}`);
  }
  return parsed;
}

function parseGpuInfo(item: unknown, index: number): GpuInfo<string> {
  if (
    typeof item !== 'object' ||
    item === null ||
    Array.isArray(item) ||
    !('id' in item) ||
    !('name' in item) ||
    !('vendor' in item) ||
    !('vramBytes' in item) ||
    !('bandwidthBytesPerSec' in item) ||
    !('memoryType' in item)
  ) {
    throw new Error(
      `hardware_profile.gpus_json[${index}] 항목 형식이 올바르지 않습니다`,
    );
  }

  const { id, name, vendor, vramBytes, bandwidthBytesPerSec, memoryType } =
    item;

  if (id !== null && typeof id !== 'string') {
    throw new Error(
      `hardware_profile.gpus_json[${index}].id는 string | null이어야 합니다`,
    );
  }
  if (typeof name !== 'string') {
    throw new Error(
      `hardware_profile.gpus_json[${index}].name은 string이어야 합니다`,
    );
  }
  if (typeof vendor !== 'string') {
    throw new Error(
      `hardware_profile.gpus_json[${index}].vendor는 string이어야 합니다`,
    );
  }
  if (
    vramBytes !== null &&
    (typeof vramBytes !== 'number' || !Number.isFinite(vramBytes))
  ) {
    throw new Error(
      `hardware_profile.gpus_json[${index}].vramBytes는 유한한 number | null이어야 합니다`,
    );
  }
  if (
    bandwidthBytesPerSec !== null &&
    (typeof bandwidthBytesPerSec !== 'number' ||
      !Number.isFinite(bandwidthBytesPerSec))
  ) {
    throw new Error(
      `hardware_profile.gpus_json[${index}].bandwidthBytesPerSec는 유한한 number | null이어야 합니다`,
    );
  }
  if (typeof memoryType !== 'string') {
    throw new Error(
      `hardware_profile.gpus_json[${index}].memoryType은 string이어야 합니다`,
    );
  }
  const parsedMemoryType = pick(MEMORY_TYPES, memoryType);
  if (!parsedMemoryType) {
    throw new Error(
      `알 수 없는 hardware_profile.gpus_json[${index}].memoryType: ${memoryType}`,
    );
  }

  return {
    id,
    name,
    vendor,
    vramBytes,
    bandwidthBytesPerSec,
    memoryType: parsedMemoryType,
  };
}

function readGpus(row: Row): GpuInfo<string>[] {
  const parsed: unknown = JSON.parse(readString(row, 'gpus_json'));
  if (!Array.isArray(parsed)) {
    throw new Error('hardware_profile.gpus_json은 배열이어야 합니다');
  }
  return parsed.map((item, index) => parseGpuInfo(item, index));
}

function toDetectedParams(
  profile: NativeHardwareProfile<string>,
  detectedAt: string,
): SQLInputValue[] {
  return [
    JSON.stringify(profile.gpus),
    profile.memoryType,
    profile.availableBytes,
    profile.bandwidthBytesPerSec,
    profile.ramBytes,
    profile.cpuCores,
    profile.cpuModel,
    profile.os,
    profile.confidence,
    detectedAt,
  ];
}

function toStoredProfile(row: Row): StoredHardwareProfile {
  const detectedAt = readString(row, 'detected_at');
  const overrideGpuId = readNullableString(row, 'override_gpu_id');
  const overrideAvailableBytes = readNullableNumber(
    row,
    'override_available_bytes',
  );
  const overrideUpdatedAt = readNullableString(row, 'override_updated_at');

  const override: HardwareProfileOverride | null =
    overrideGpuId === null &&
    overrideAvailableBytes === null &&
    overrideUpdatedAt === null
      ? null
      : {
          gpuId: overrideGpuId,
          availableBytes: overrideAvailableBytes,
          // override_updated_at이 비어 있는 비정상 행도 조회가 실패하지 않도록 detectedAt으로 폴백한다.
          updatedAt: overrideUpdatedAt ?? detectedAt,
        };

  return {
    gpus: readGpus(row),
    memoryType: readEnumColumn(row, 'memory_type', MEMORY_TYPES),
    availableBytes: readNumber(row, 'available_bytes'),
    bandwidthBytesPerSec: readNullableNumber(row, 'bandwidth_bytes_per_sec'),
    ramBytes: readNumber(row, 'ram_bytes'),
    cpuCores: readNumber(row, 'cpu_cores'),
    cpuModel: readString(row, 'cpu_model'),
    os: readEnumColumn(row, 'os', OSES),
    confidence: readEnumColumn(row, 'confidence', CONFIDENCES),
    detectedAt,
    override,
  };
}

export function createHardwareProfileReader(db: DatabaseSync) {
  const select = db.prepare(
    `SELECT gpus_json, memory_type, available_bytes, bandwidth_bytes_per_sec,
            ram_bytes, os
       FROM hardware_profile WHERE id = 1`,
  );
  return {
    getStoredHardware(): HardwareInput | null {
      const row = select.get();
      if (!row) return null;
      // 감지 값만 돌려준다. 수동 보정은 services/hardware-resolve가 읽을 때 한 곳에서 반영한다(이중 적용 방지).
      return {
        availableBytes: readNumber(row, 'available_bytes'),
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

export function createHardwareProfileRepository(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): HardwareProfileRepository {
  const reader = createHardwareProfileReader(db);
  const selectFull = db.prepare(
    `SELECT ${DETECTED_COLUMNS}, ${OVERRIDE_COLUMNS}
       FROM hardware_profile WHERE id = 1`,
  );
  const selectExists = db.prepare(
    'SELECT 1 FROM hardware_profile WHERE id = 1',
  );

  const detectedUpdateSet = `
    gpus_json = excluded.gpus_json,
    memory_type = excluded.memory_type,
    available_bytes = excluded.available_bytes,
    bandwidth_bytes_per_sec = excluded.bandwidth_bytes_per_sec,
    ram_bytes = excluded.ram_bytes,
    cpu_cores = excluded.cpu_cores,
    cpu_model = excluded.cpu_model,
    os = excluded.os,
    confidence = excluded.confidence,
    detected_at = excluded.detected_at`;

  const upsertDetectedPreserveOverride = db.prepare(
    `INSERT INTO hardware_profile (id, ${DETECTED_COLUMNS}, ${OVERRIDE_COLUMNS})
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
     ON CONFLICT (id) DO UPDATE SET ${detectedUpdateSet}`,
  );
  const upsertDetectedClearOverride = db.prepare(
    `INSERT INTO hardware_profile (id, ${DETECTED_COLUMNS}, ${OVERRIDE_COLUMNS})
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
     ON CONFLICT (id) DO UPDATE SET ${detectedUpdateSet},
       override_gpu_id = NULL,
       override_available_bytes = NULL,
       override_updated_at = NULL`,
  );

  const updateOverride = db.prepare(
    `UPDATE hardware_profile
        SET override_gpu_id = ?,
            override_available_bytes = ?,
            override_updated_at = ?
      WHERE id = 1`,
  );
  const insertDetectedWithOverride = db.prepare(
    `INSERT INTO hardware_profile (id, ${DETECTED_COLUMNS}, ${OVERRIDE_COLUMNS})
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const clearOverrideStmt = db.prepare(
    `UPDATE hardware_profile
        SET override_gpu_id = NULL,
            override_available_bytes = NULL,
            override_updated_at = NULL
      WHERE id = 1`,
  );
  const deleteStmt = db.prepare('DELETE FROM hardware_profile WHERE id = 1');

  function get(): StoredHardwareProfile | null {
    const row = selectFull.get();
    return row ? toStoredProfile(row) : null;
  }

  return {
    get,

    getStoredHardware() {
      return reader.getStoredHardware();
    },

    saveDetected(profile, options) {
      const detectedAt = now().toISOString();
      const stmt =
        options?.clearOverride === true
          ? upsertDetectedClearOverride
          : upsertDetectedPreserveOverride;
      stmt.run(...toDetectedParams(profile, detectedAt));

      const saved = get();
      if (!saved) {
        throw new Error('hardware_profile 저장 후 조회에 실패했습니다');
      }
      return saved;
    },

    saveOverride(override, fallbackDetected) {
      return withTransaction(db, () => {
        const nowIso = now().toISOString();
        const exists = selectExists.get() !== undefined;
        if (exists) {
          updateOverride.run(override.gpuId, override.availableBytes, nowIso);
        } else {
          if (!fallbackDetected) {
            throw new Error(
              '저장된 하드웨어 프로필이 없어 수동 보정을 저장할 수 없습니다',
            );
          }
          insertDetectedWithOverride.run(
            ...toDetectedParams(fallbackDetected, nowIso),
            override.gpuId,
            override.availableBytes,
            nowIso,
          );
        }

        const saved = get();
        if (!saved) {
          throw new Error(
            'hardware_profile 수동 보정 저장 후 조회에 실패했습니다',
          );
        }
        return saved;
      });
    },

    clearOverride() {
      clearOverrideStmt.run();
    },

    delete() {
      deleteStmt.run();
    },
  };
}
