import { describe, expect, it } from 'vitest';
import {
  matchGpuCatalogEntry,
  normalizeGpuName,
  type GpuCatalogEntry,
} from '../adapters/hardware-native';
import { loadGpus, SeedGpusSchema } from './gpus';

const BYTES_PER_GIB = 1_073_741_824;

const validDedicated = {
  id: 'nvidia-rtx-4090',
  name: 'NVIDIA GeForce RTX 4090',
  vendor: 'nvidia',
  vramBytes: 24 * BYTES_PER_GIB,
  bandwidthBytesPerSec: 1_008_000_000_000,
  memoryType: 'dedicated',
  aliases: ['GeForce RTX 4090'],
};

const validUnified = {
  id: 'apple-m4-pro',
  name: 'Apple M4 Pro',
  vendor: 'apple',
  vramBytes: null,
  bandwidthBytesPerSec: 273_000_000_000,
  memoryType: 'unified',
};

describe('gpus.json', () => {
  it('배포되는 GPU 데이터가 스키마를 통과하고 비어 있지 않으며 GpuCatalogEntry<string>[]와 호환된다', () => {
    const gpus = loadGpus();
    const catalog: GpuCatalogEntry<string>[] = gpus;

    expect(catalog.length).toBeGreaterThan(0);
    expect(loadGpus()).toBe(gpus);
  });

  it('dedicated GPU는 GiB 단위 정수 바이트를, unified GPU는 null vramBytes를 가진다', () => {
    const gpus = loadGpus();

    for (const gpu of gpus) {
      if (gpu.memoryType === 'unified') {
        expect(gpu.vramBytes).toBeNull();
      } else {
        expect(gpu.vramBytes).not.toBeNull();
        if (gpu.vramBytes !== null) {
          expect(Number.isInteger(gpu.vramBytes)).toBe(true);
          expect(gpu.vramBytes % BYTES_PER_GIB).toBe(0);
        }
      }
      if (gpu.bandwidthBytesPerSec !== null) {
        expect(Number.isInteger(gpu.bandwidthBytesPerSec)).toBe(true);
        expect(gpu.bandwidthBytesPerSec).toBeGreaterThan(0);
      }
    }
  });

  it('모든 GPU 대표 이름과 별칭이 정규화 충돌 없이 자기 자신으로 매칭된다', () => {
    const gpus = loadGpus();
    const seenNormalizedNames = new Set<string>();
    const aliasOwners = new Map<string, string>();

    for (const gpu of gpus) {
      const normalizedName = normalizeGpuName(gpu.name);
      expect(normalizedName.length).toBeGreaterThan(0);
      expect(seenNormalizedNames.has(normalizedName)).toBe(false);
      seenNormalizedNames.add(normalizedName);

      expect(matchGpuCatalogEntry(gpu.name, gpus)?.id).toBe(gpu.id);

      for (const alias of gpu.aliases) {
        const normalizedAlias = normalizeGpuName(alias);
        expect(normalizedAlias.length).toBeGreaterThan(0);

        const existingOwner = aliasOwners.get(normalizedAlias);
        if (existingOwner !== undefined) {
          expect(existingOwner).toBe(gpu.id);
        }
        aliasOwners.set(normalizedAlias, gpu.id);

        expect(matchGpuCatalogEntry(alias, gpus)?.id).toBe(gpu.id);
      }
    }
  });

  it('대표 NVIDIA·AMD·Intel·Apple 이름과 별칭 및 용량 변형 모델을 충돌 없이 매칭한다', () => {
    const gpus = loadGpus();

    expect(matchGpuCatalogEntry('GeForce RTX 4090', gpus)?.id).toBe(
      'nvidia-rtx-4090',
    );
    expect(matchGpuCatalogEntry('NVIDIA GeForce RTX 4090', gpus)?.id).toBe(
      'nvidia-rtx-4090',
    );
    expect(matchGpuCatalogEntry('RTX 4090 Founders Edition', gpus)?.id).toBe(
      'nvidia-rtx-4090',
    );
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti 16GB', gpus)?.id,
    ).toBe('nvidia-rtx-4060-ti-16gb');
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti 8GB', gpus)?.id,
    ).toBe('nvidia-rtx-4060-ti-8gb');
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti 16 GB', gpus)?.id,
    ).toBe('nvidia-rtx-4060-ti-16gb');
    expect(matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti', gpus)).toBeNull();
    expect(matchGpuCatalogEntry('NVIDIA GeForce RTX 3080 12GB', gpus)?.id).toBe(
      'nvidia-rtx-3080-12gb',
    );
    expect(matchGpuCatalogEntry('NVIDIA GeForce RTX 3080 10GB', gpus)?.id).toBe(
      'nvidia-rtx-3080-10gb',
    );
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 3080 12 GB', gpus)?.id,
    ).toBe('nvidia-rtx-3080-12gb');
    expect(matchGpuCatalogEntry('NVIDIA GeForce RTX 3080', gpus)).toBeNull();
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Laptop GPU', gpus)?.id,
    ).toBe('nvidia-rtx-4060-laptop');
    expect(matchGpuCatalogEntry('NVIDIA GeForce RTX 4060', gpus)?.id).toBe(
      'nvidia-rtx-4060',
    );
    expect(matchGpuCatalogEntry('AMD Radeon RX 7900 XTX', gpus)?.id).toBe(
      'amd-rx-7900-xtx',
    );
    expect(matchGpuCatalogEntry('Radeon RX 7900 XTX', gpus)?.id).toBe(
      'amd-rx-7900-xtx',
    );
    expect(
      matchGpuCatalogEntry('Intel(R) Arc(TM) B580 Graphics', gpus)?.id,
    ).toBe('intel-arc-b580');
    expect(
      matchGpuCatalogEntry('Intel(R) Arc(TM) A770 Graphics', gpus)?.id,
    ).toBe('intel-arc-a770-16gb');
    expect(matchGpuCatalogEntry('Apple M4 Pro', gpus)?.id).toBe('apple-m4-pro');
    expect(matchGpuCatalogEntry('Apple M3 Max (30-Core GPU)', gpus)?.id).toBe(
      'apple-m3-max-30-core',
    );
    expect(matchGpuCatalogEntry('Apple M3 Max (40-Core GPU)', gpus)?.id).toBe(
      'apple-m3-max-40-core',
    );
    expect(matchGpuCatalogEntry('Apple M4 Max (32-Core GPU)', gpus)?.id).toBe(
      'apple-m4-max-32-core',
    );
    expect(matchGpuCatalogEntry('Apple M4 Max (40-Core GPU)', gpus)?.id).toBe(
      'apple-m4-max-40-core',
    );
  });

  it('GPU 코어 수를 모르는 M3 Max·M4 Max 이름은 어느 항목에도 매칭하지 않는다', () => {
    const gpus = loadGpus();

    // 코어 수마다 대역폭이 다르다(M3 Max 300·400GB/s, M4 Max 410·546GB/s).
    // 이름만으로 40코어 값을 고르면 30·32코어 기기의 대역폭이 크게 잡힌다.
    expect(matchGpuCatalogEntry('Apple M3 Max', gpus)).toBeNull();
    expect(matchGpuCatalogEntry('Apple M4 Max', gpus)).toBeNull();
    for (const gpu of gpus) {
      if (/^apple-m[34]-max-/.test(gpu.id)) {
        expect(gpu.aliases).toEqual([]);
      }
    }
  });

  it('내장 GPU·APU 항목은 드라이버가 알려 주는 이름으로 매칭한다', () => {
    const gpus = loadGpus();

    expect(matchGpuCatalogEntry('AMD Radeon(TM) 780M Graphics', gpus)?.id).toBe(
      'amd-radeon-780m',
    );
    expect(matchGpuCatalogEntry('AMD Radeon 890M Graphics', gpus)?.id).toBe(
      'amd-radeon-890m',
    );
    expect(
      matchGpuCatalogEntry('AMD Radeon(TM) 8060S Graphics', gpus)?.id,
    ).toBe('amd-radeon-8060s');
    expect(
      matchGpuCatalogEntry('Intel(R) Arc(TM) 140V GPU (16GB)', gpus)?.id,
    ).toBe('intel-arc-140v');
    expect(
      matchGpuCatalogEntry('Intel(R) Arc(TM) 130V GPU (16GB)', gpus)?.id,
    ).toBe('intel-arc-130v');
    expect(matchGpuCatalogEntry('Intel(R) Arc(TM) Graphics', gpus)?.id).toBe(
      'intel-arc-graphics-xe-lpg',
    );
    expect(matchGpuCatalogEntry('Intel(R) Iris(R) Xe Graphics', gpus)?.id).toBe(
      'intel-iris-xe',
    );
    // 여러 칩에 걸리는 이름은 별칭으로 넣지 않는다.
    expect(matchGpuCatalogEntry('AMD Radeon Graphics', gpus)).toBeNull();
    expect(matchGpuCatalogEntry('Intel(R) Graphics', gpus)).toBeNull();
    expect(matchGpuCatalogEntry('Intel(R) UHD Graphics', gpus)).toBeNull();
  });
});

describe('SeedGpusSchema', () => {
  it('aliases를 생략하면 빈 배열로 채운다', () => {
    const { aliases: _omit, ...withoutAliases } = validDedicated;
    const parsed = SeedGpusSchema.parse([withoutAliases]);

    expect(parsed[0]?.aliases).toEqual([]);
  });

  it('dedicated와 unified 정상 항목을 모두 통과시킨다', () => {
    const parsed = SeedGpusSchema.parse([validDedicated, validUnified]);

    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.aliases).toEqual([]);
  });

  it.each([
    ['id 중복', [validDedicated, validDedicated]],
    ['slug가 아닌 id', [{ ...validDedicated, id: 'NVIDIA RTX 4090' }]],
    [
      'unified에 숫자 vramBytes',
      [{ ...validUnified, vramBytes: 16 * BYTES_PER_GIB }],
    ],
    ['dedicated에 null vramBytes', [{ ...validDedicated, vramBytes: null }]],
    ['정수가 아닌 vramBytes', [{ ...validDedicated, vramBytes: 1.5 }]],
    [
      '정수가 아닌 bandwidthBytesPerSec',
      [{ ...validDedicated, bandwidthBytesPerSec: 100.5 }],
    ],
    ['0인 vramBytes', [{ ...validDedicated, vramBytes: 0 }]],
    ['음수 vramBytes', [{ ...validDedicated, vramBytes: -1 }]],
    [
      '0인 bandwidthBytesPerSec',
      [{ ...validDedicated, bandwidthBytesPerSec: 0 }],
    ],
    [
      '음수 bandwidthBytesPerSec',
      [{ ...validDedicated, bandwidthBytesPerSec: -1 }],
    ],
    ['빈 alias', [{ ...validDedicated, aliases: [''] }]],
    ['모르는 필드', [{ ...validDedicated, extra: 1 }]],
  ])('%s는 거부한다', (_label, gpus) => {
    expect(SeedGpusSchema.safeParse(gpus).success).toBe(false);
  });
});
