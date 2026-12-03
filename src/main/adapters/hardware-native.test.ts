import { describe, expect, it, vi } from 'vitest';
import {
  BYTES_PER_MIB,
  DEFAULT_MEMORY_ALLOCATION_RATIOS,
  NATIVE_COMMAND_TIMEOUT_MS,
  WINDOWS_NVIDIA_SMI_CANDIDATES,
  buildHardwareProfile,
  calculateAvailableMemoryBytes,
  isAppleSilicon,
  matchGpuCatalogEntry,
  mergeGpuDetections,
  normalizeGpuName,
  normalizePciBusId,
  parseNvidiaSmiCsv,
  probeNativeHardware,
  queryAppleSiliconWiredLimitBytes,
  queryLinuxAmdSysfs,
  queryNvidiaSmi,
  toHardwareOs,
  type ExecFileFn,
  type GpuCatalogEntry,
  type NativeFsPort,
  type NativeHardwareProfile,
} from './hardware-native';

const GIB = 1024 * 1024 * 1024;

function createErrorWithCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function createMemoryFs(files: Record<string, string | Error>): NativeFsPort {
  return {
    readdir: async (dirPath: string) => {
      const value = files[dirPath];
      if (value instanceof Error) {
        throw value;
      }
      if (typeof value === 'string') {
        return value.split('\n').filter((line) => line.length > 0);
      }
      throw createErrorWithCode(`ENOENT: ${dirPath}`, 'ENOENT');
    },
    readFile: async (filePath: string) => {
      const value = files[filePath];
      if (value instanceof Error) {
        throw value;
      }
      if (typeof value === 'string') {
        return value;
      }
      throw createErrorWithCode(`ENOENT: ${filePath}`, 'ENOENT');
    },
  };
}

const SAMPLE_CATALOG: readonly GpuCatalogEntry<number>[] = [
  {
    id: 1,
    name: 'NVIDIA GeForce RTX 4090',
    vendor: 'NVIDIA',
    bandwidthBytesPerSec: 1_008_000_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 2,
    name: 'NVIDIA GeForce RTX 4060',
    vendor: 'NVIDIA',
    bandwidthBytesPerSec: 272_000_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 3,
    name: 'NVIDIA GeForce RTX 4060 Laptop GPU',
    vendor: 'NVIDIA',
    bandwidthBytesPerSec: 256_000_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 4,
    name: 'NVIDIA GeForce RTX 4060 Ti 8GB',
    vendor: 'NVIDIA',
    bandwidthBytesPerSec: 288_000_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 5,
    name: 'NVIDIA GeForce RTX 4060 Ti 16GB',
    vendor: 'NVIDIA',
    bandwidthBytesPerSec: 288_100_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 6,
    name: 'AMD Radeon RX 7900 XTX',
    vendor: 'AMD',
    bandwidthBytesPerSec: 960_000_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 7,
    name: 'AMD Radeon RX 7900 XT',
    vendor: 'AMD',
    bandwidthBytesPerSec: 800_000_000_000,
    memoryType: 'dedicated',
  },
  {
    id: 8,
    name: 'Apple M4 Pro',
    vendor: 'Apple',
    bandwidthBytesPerSec: 273_000_000_000,
    memoryType: 'unified',
  },
  {
    id: 9,
    name: 'Apple M4 Max (30-Core GPU)',
    vendor: 'Apple',
    bandwidthBytesPerSec: 410_000_000_000,
    memoryType: 'unified',
  },
  {
    id: 10,
    name: 'Apple M4 Max (40-Core GPU)',
    vendor: 'Apple',
    bandwidthBytesPerSec: 546_000_000_000,
    memoryType: 'unified',
  },
  {
    id: 11,
    name: 'AMD Ryzen AI Max+ 395',
    vendor: 'AMD',
    bandwidthBytesPerSec: 256_000_000_000,
    memoryType: 'unified',
  },
];

describe('상수 및 플랫폼 판별 유틸리티', () => {
  it('Windows nvidia-smi 후보 경로를 path.win32.join 규격으로 구성한다', () => {
    expect(WINDOWS_NVIDIA_SMI_CANDIDATES).toEqual([
      'nvidia-smi',
      'C:\\Windows\\System32\\nvidia-smi.exe',
      'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
    ]);
  });

  it('darwin과 arm64 조합일 때만 Apple Silicon으로 판별한다', () => {
    expect(isAppleSilicon('darwin', 'arm64')).toBe(true);
    expect(isAppleSilicon('darwin', 'x64')).toBe(false);
    expect(isAppleSilicon('linux', 'arm64')).toBe(false);
    expect(isAppleSilicon('win32', 'x64')).toBe(false);
  });

  it('지원 OS만 반환하고 지원하지 않는 플랫폼은 RangeError를 던진다', () => {
    expect(toHardwareOs('win32')).toBe('win32');
    expect(toHardwareOs('darwin')).toBe('darwin');
    expect(toHardwareOs('linux')).toBe('linux');
    expect(() => toHardwareOs('freebsd')).toThrow(RangeError);
  });
});

describe('PCI Bus ID 정규화', () => {
  it('8자리 0000 접두 도메인, 비영 상위 도메인, 도메인 생략 BDF를 정규화한다', () => {
    expect(normalizePciBusId(' 00000000:01:00.0 ')).toBe('0000:01:00.0');
    expect(normalizePciBusId('0000000A:65:00.0')).toBe('000a:65:00.0');
    expect(normalizePciBusId('0000:0A:00.0')).toBe('0000:0a:00.0');
    expect(normalizePciBusId('00010000:01:00.0')).toBe('00010000:01:00.0');
    expect(normalizePciBusId('01:00.0')).toBe('0000:01:00.0');
    expect(normalizePciBusId('0A:00.1')).toBe('0000:0a:00.1');
  });

  it('유효한 PCI Bus ID 패턴이 아닌 값이나 미지원 표기는 모두 null을 반환한다', () => {
    expect(normalizePciBusId(null)).toBeNull();
    expect(normalizePciBusId(undefined)).toBeNull();
    expect(normalizePciBusId('   ')).toBeNull();
    expect(normalizePciBusId('[N/A]')).toBeNull();
    expect(normalizePciBusId('N/A')).toBeNull();
    expect(normalizePciBusId(' [Not Supported] ')).toBeNull();
    expect(normalizePciBusId('[Unknown Error]')).toBeNull();
    expect(normalizePciBusId('unknown')).toBeNull();
    expect(normalizePciBusId('01:00')).toBeNull();
    expect(normalizePciBusId('000:01:00.0')).toBeNull();
  });
});

describe('nvidia-smi CSV 파싱 및 조회', () => {
  it('다중 GPU, 8자리 PCI Bus ID, [N/A]/[Not Supported], 이름 내 콤마, 빈 줄을 안전하게 파싱한다', () => {
    const csv = [
      '',
      '0, NVIDIA GeForce RTX 4090, 24564, 00000000:01:00.0',
      '1, NVIDIA A100, SXM4, [N/A], [Not Supported]\r',
      '2, NVIDIA Virtual GPU, [Not Supported], 00000000:03:00.0',
      '3, NVIDIA Zero GPU, 0, 00000000:04:00.0',
      '   ',
    ].join('\n');

    const parsed = parseNvidiaSmiCsv(csv);

    expect(parsed).toEqual([
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 4090',
        vramBytes: 24564 * BYTES_PER_MIB,
        pciBusId: '0000:01:00.0',
      },
      {
        index: 1,
        name: 'NVIDIA A100, SXM4',
        vramBytes: null,
        pciBusId: null,
      },
      {
        index: 2,
        name: 'NVIDIA Virtual GPU',
        vramBytes: null,
        pciBusId: '0000:03:00.0',
      },
      {
        index: 3,
        name: 'NVIDIA Zero GPU',
        vramBytes: null,
        pciBusId: '0000:04:00.0',
      },
    ]);
  });

  it('음수·소수·안전정수 초과 행은 해당 행만 vramBytes null로 처리하고 정상 GPU 행을 보존한다', () => {
    const csv = [
      '0, Negative GPU, -1024, 00000000:01:00.0',
      '1, Decimal GPU, 8192.5, 00000000:02:00.0',
      '2, Overflow GPU, 9007199254740991, 00000000:03:00.0',
      '3, NVIDIA GeForce RTX 4090, 24564, 00000000:04:00.0',
    ].join('\n');

    expect(parseNvidiaSmiCsv(csv)).toEqual([
      {
        index: 0,
        name: 'Negative GPU',
        vramBytes: null,
        pciBusId: '0000:01:00.0',
      },
      {
        index: 1,
        name: 'Decimal GPU',
        vramBytes: null,
        pciBusId: '0000:02:00.0',
      },
      {
        index: 2,
        name: 'Overflow GPU',
        vramBytes: null,
        pciBusId: '0000:03:00.0',
      },
      {
        index: 3,
        name: 'NVIDIA GeForce RTX 4090',
        vramBytes: 24564 * BYTES_PER_MIB,
        pciBusId: '0000:04:00.0',
      },
    ]);
  });

  it('Windows에서는 후보 경로를 순차 탐색해 성공한 경로의 결과를 반환한다', async () => {
    const execFile = vi.fn<ExecFileFn>(async (file) => {
      if (
        file === WINDOWS_NVIDIA_SMI_CANDIDATES[0] ||
        file === WINDOWS_NVIDIA_SMI_CANDIDATES[1]
      ) {
        throw createErrorWithCode('ENOENT', 'ENOENT');
      }
      return {
        stdout: '0, NVIDIA GeForce RTX 4090, 24564, 00000000:01:00.0\n',
        stderr: '',
      };
    });

    const result = await queryNvidiaSmi({
      platform: 'win32',
      arch: 'x64',
      execFile,
    });

    expect(execFile).toHaveBeenCalledTimes(3);
    expect(execFile).toHaveBeenNthCalledWith(
      1,
      WINDOWS_NVIDIA_SMI_CANDIDATES[0],
      [
        '--query-gpu=index,name,memory.total,pci.bus_id',
        '--format=csv,noheader,nounits',
      ],
      { timeout: NATIVE_COMMAND_TIMEOUT_MS },
    );
    expect(execFile).toHaveBeenNthCalledWith(
      3,
      WINDOWS_NVIDIA_SMI_CANDIDATES[2],
      [
        '--query-gpu=index,name,memory.total,pci.bus_id',
        '--format=csv,noheader,nounits',
      ],
      { timeout: NATIVE_COMMAND_TIMEOUT_MS },
    );
    expect(result).toEqual([
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 4090',
        vramBytes: 24564 * BYTES_PER_MIB,
        pciBusId: '0000:01:00.0',
      },
    ]);
  });

  it('SIGTERM 타임아웃, EACCES, 미설치 오류 시 예외를 던지지 않고 빈 배열을 반환한다', async () => {
    const sigtermExec = vi.fn<ExecFileFn>(async () => {
      throw Object.assign(new Error('Command failed: killed'), {
        killed: true,
        signal: 'SIGTERM',
      });
    });
    const eaccesExec = vi.fn<ExecFileFn>(async () => {
      throw createErrorWithCode('permission denied', 'EACCES');
    });
    const enoentExec = vi.fn<ExecFileFn>(async () => {
      throw createErrorWithCode('not found', 'ENOENT');
    });

    await expect(
      queryNvidiaSmi({ platform: 'win32', arch: 'x64', execFile: sigtermExec }),
    ).resolves.toEqual([]);
    expect(sigtermExec).toHaveBeenCalledTimes(1);

    await expect(
      queryNvidiaSmi({ platform: 'win32', arch: 'x64', execFile: eaccesExec }),
    ).resolves.toEqual([]);
    expect(eaccesExec).toHaveBeenCalledTimes(1);

    await expect(
      queryNvidiaSmi({ platform: 'linux', arch: 'x64', execFile: enoentExec }),
    ).resolves.toEqual([]);
    expect(enoentExec).toHaveBeenCalledTimes(1);
  });

  it('macOS에서는 nvidia-smi를 실행하지 않고 즉시 빈 배열을 반환한다', async () => {
    const execFile = vi.fn<ExecFileFn>(async () => ({
      stdout: '',
      stderr: '',
    }));

    const result = await queryNvidiaSmi({
      platform: 'darwin',
      arch: 'arm64',
      execFile,
    });

    expect(result).toEqual([]);
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('Linux AMD sysfs 조회', () => {
  it('0x1002 카드의 VRAM과 PCI_SLOT_NAME을 읽고 비-AMD와 커넥터 엔트리는 건너뛴다', async () => {
    const fs = createMemoryFs({
      '/sys/class/drm': 'card0\ncard0-DP-1\ncard1\nrenderD128\ncard2\n',
      '/sys/class/drm/card0/device/vendor': '0X1002\n',
      '/sys/class/drm/card0/device/mem_info_vram_total': '25769803776\n',
      '/sys/class/drm/card0/device/uevent':
        'DRIVER=amdgpu\nPCI_SLOT_NAME=0000:03:00.0\n',
      '/sys/class/drm/card1/device/vendor': '0x8086\n',
      '/sys/class/drm/card1/device/mem_info_vram_total': '134217728\n',
      '/sys/class/drm/card2/device/vendor': '0x1002\n',
      '/sys/class/drm/card2/device/mem_info_vram_total': '17179869184\n',
      '/sys/class/drm/card0-DP-1/device/vendor': '0x1002\n',
    });

    const result = await queryLinuxAmdSysfs({
      platform: 'linux',
      arch: 'x64',
      fs,
    });

    expect(result).toEqual([
      {
        cardName: 'card0',
        vramBytes: 25_769_803_776,
        pciBusId: '0000:03:00.0',
      },
      {
        cardName: 'card2',
        vramBytes: 17_179_869_184,
        pciBusId: null,
      },
    ]);
  });

  it('비-Linux 환경에서는 sysfs를 조회하지 않고 빈 배열을 반환한다', async () => {
    const readdir = vi.fn<NativeFsPort['readdir']>(async () => ['card0']);
    const readFile = vi.fn<NativeFsPort['readFile']>(async () => '0x1002');

    const result = await queryLinuxAmdSysfs({
      platform: 'win32',
      arch: 'x64',
      fs: { readdir, readFile },
    });

    expect(result).toEqual([]);
    expect(readdir).not.toHaveBeenCalled();
  });

  it('디렉터리 조회 실패나 잘못된 VRAM 값은 안전하게 무시한다', async () => {
    const failFs = createMemoryFs({
      '/sys/class/drm': createErrorWithCode('ENOENT', 'ENOENT'),
    });
    await expect(
      queryLinuxAmdSysfs({ platform: 'linux', arch: 'x64', fs: failFs }),
    ).resolves.toEqual([]);

    const invalidVramFs = createMemoryFs({
      '/sys/class/drm': 'card0\ncard1\n',
      '/sys/class/drm/card0/device/vendor': '0x1002',
      '/sys/class/drm/card0/device/mem_info_vram_total': '0\n',
      '/sys/class/drm/card1/device/vendor': '0x1002',
      '/sys/class/drm/card1/device/mem_info_vram_total': 'not-a-number',
    });
    await expect(
      queryLinuxAmdSysfs({ platform: 'linux', arch: 'x64', fs: invalidVramFs }),
    ).resolves.toEqual([]);
  });
});

describe('macOS Apple Silicon wired limit 조회', () => {
  it('0이나 음수·소수·오버플로·오류 시 null을 반환하고 양의 정수는 바이트로 변환한다', async () => {
    const zeroExec = vi.fn<ExecFileFn>(async () => ({
      stdout: '0\n',
      stderr: '',
    }));
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'arm64',
        execFile: zeroExec,
      }),
    ).resolves.toBeNull();
    expect(zeroExec).toHaveBeenCalledWith(
      'sysctl',
      ['-n', 'iogpu.wired_limit_mb'],
      { timeout: NATIVE_COMMAND_TIMEOUT_MS },
    );

    const negativeExec = vi.fn<ExecFileFn>(async () => ({
      stdout: '-1024\n',
      stderr: '',
    }));
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'arm64',
        execFile: negativeExec,
      }),
    ).resolves.toBeNull();

    const decimalExec = vi.fn<ExecFileFn>(async () => ({
      stdout: '16384.5\n',
      stderr: '',
    }));
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'arm64',
        execFile: decimalExec,
      }),
    ).resolves.toBeNull();

    const overflowExec = vi.fn<ExecFileFn>(async () => ({
      stdout: '9007199254740991\n',
      stderr: '',
    }));
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'arm64',
        execFile: overflowExec,
      }),
    ).resolves.toBeNull();

    const positiveExec = vi.fn<ExecFileFn>(async () => ({
      stdout: '49152\n',
      stderr: '',
    }));
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'arm64',
        execFile: positiveExec,
      }),
    ).resolves.toBe(49152 * BYTES_PER_MIB);

    const errorExec = vi.fn<ExecFileFn>(async () => {
      throw new Error('sysctl failed');
    });
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'arm64',
        execFile: errorExec,
      }),
    ).resolves.toBeNull();
  });

  it('arm64가 아닌 macOS나 비-macOS 환경에서는 sysctl을 호출하지 않는다', async () => {
    const execFile = vi.fn<ExecFileFn>(async () => ({
      stdout: '16384',
      stderr: '',
    }));

    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'darwin',
        arch: 'x64',
        execFile,
      }),
    ).resolves.toBeNull();
    await expect(
      queryAppleSiliconWiredLimitBytes({
        platform: 'linux',
        arch: 'arm64',
        execFile,
      }),
    ).resolves.toBeNull();
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('probeNativeHardware 병렬 보조 조회', () => {
  it('세 가지 네이티브 조회 결과를 한 번에 모아 반환한다', async () => {
    const execFile = vi.fn<ExecFileFn>(async (file) => {
      if (file === 'sysctl') {
        return { stdout: '32768\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });

    const probe = await probeNativeHardware({
      platform: 'darwin',
      arch: 'arm64',
      execFile,
      fs: createMemoryFs({}),
    });

    expect(probe).toEqual({
      nvidiaGpus: [],
      linuxAmdGpus: [],
      wiredLimitBytes: 32768 * BYTES_PER_MIB,
    });
  });
});

describe('GPU 이름 정규화 및 카탈로그 매칭', () => {
  it('제조사 접두사·상표 기호·일반어는 제거하되 제품 등급과 코어 수 구분은 보존한다', () => {
    expect(normalizeGpuName('NVIDIA® GeForce™ RTX 4060 Laptop GPU')).toBe(
      'rtx 4060 laptop',
    );
    expect(normalizeGpuName('NVIDIA GeForce RTX 4060')).toBe('rtx 4060');
    expect(normalizeGpuName('NVIDIA GeForce RTX 4070 Ti SUPER')).toBe(
      'rtx 4070 ti super',
    );
    expect(normalizeGpuName('AMD Radeon(TM) RX 7900 XTX Graphics')).toBe(
      'rx 7900 xtx',
    );
    expect(normalizeGpuName('Apple M4 Max (40-Core GPU)')).toBe(
      'm4 max 40 core',
    );
    expect(normalizeGpuName('Apple M4 Max (30-Core GPU)')).toBe(
      'm4 max 30 core',
    );
  });

  it('Laptop과 데스크탑, Apple 40-Core와 30-Core를 정확히 구분해 매칭한다', () => {
    expect(
      matchGpuCatalogEntry('GeForce RTX 4060 Laptop', SAMPLE_CATALOG)?.id,
    ).toBe(3);
    expect(matchGpuCatalogEntry('GeForce RTX 4060', SAMPLE_CATALOG)?.id).toBe(
      2,
    );
    expect(
      matchGpuCatalogEntry('Apple M4 Max 40-Core', SAMPLE_CATALOG)?.id,
    ).toBe(10);
    expect(
      matchGpuCatalogEntry('Apple M4 Max 30-Core', SAMPLE_CATALOG)?.id,
    ).toBe(9);
  });

  it('GB 접미사 폴백 시 후미 GPU 일반어를 정리하고 용량 충돌·모호한 복수 후보는 null을 반환한다', () => {
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti 16GB', SAMPLE_CATALOG)
        ?.id,
    ).toBe(5);
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti 8GB', SAMPLE_CATALOG)
        ?.id,
    ).toBe(4);
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4090 24GB', SAMPLE_CATALOG)?.id,
    ).toBe(1);
    expect(
      matchGpuCatalogEntry(
        'NVIDIA GeForce RTX 4060 Laptop GPU 8GB',
        SAMPLE_CATALOG,
      )?.id,
    ).toBe(3);
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti', SAMPLE_CATALOG),
    ).toBeNull();
    expect(
      matchGpuCatalogEntry('NVIDIA GeForce RTX 4060 Ti 16GB', [
        {
          id: 4,
          name: 'NVIDIA GeForce RTX 4060 Ti 8GB',
          vendor: 'NVIDIA',
          bandwidthBytesPerSec: 288_000_000_000,
        },
      ]),
    ).toBeNull();
    expect(
      matchGpuCatalogEntry('Unknown Custom Accelerator', SAMPLE_CATALOG),
    ).toBeNull();
  });

  it('기본 string slug ID 카탈로그와 aliases 3단계 매칭(대표 이름 우선·별칭·모호 배제·GB 폴백)을 지원한다', () => {
    const slugCatalog: readonly GpuCatalogEntry[] = [
      {
        id: 'nvidia-rtx-4090',
        name: 'NVIDIA GeForce RTX 4090',
        vendor: 'nvidia',
        bandwidthBytesPerSec: 1_008_000_000_000,
        memoryType: 'dedicated',
        aliases: ['RTX 4090 Founders Edition', 'RTX 4090 FE'],
      },
      {
        id: 'nvidia-rtx-4080-super',
        name: 'NVIDIA GeForce RTX 4080 SUPER',
        vendor: 'nvidia',
        bandwidthBytesPerSec: 736_000_000_000,
        memoryType: 'dedicated',
        aliases: ['RTX 4080S', 'Shared Alias'],
      },
      {
        id: 'nvidia-rtx-4070-ti-super',
        name: 'NVIDIA GeForce RTX 4070 Ti SUPER',
        vendor: 'nvidia',
        bandwidthBytesPerSec: 672_000_000_000,
        memoryType: 'dedicated',
        aliases: ['RTX 4090 Founders Edition', 'Shared Alias'],
      },
    ];

    // aliases가 다른 항목과 겹치더라도 1순위 대표 이름(name) 정확 일치가 우선한다.
    const primaryMatch: GpuCatalogEntry | null = matchGpuCatalogEntry(
      'NVIDIA GeForce RTX 4090',
      slugCatalog,
    );
    expect(primaryMatch?.id).toBe('nvidia-rtx-4090');

    // 2순위 별칭(aliases) 정확 매칭
    expect(matchGpuCatalogEntry('RTX 4080S', slugCatalog)?.id).toBe(
      'nvidia-rtx-4080-super',
    );

    // 복수 항목이 같은 별칭을 공유하면 모호하므로 null 반환
    expect(matchGpuCatalogEntry('Shared Alias', slugCatalog)).toBeNull();

    // 3순위: 별칭을 통한 GB 접미사 폴백 및 단일 항목 내 중복 후보(name + alias) 허용
    expect(matchGpuCatalogEntry('RTX 4080S 16GB', slugCatalog)?.id).toBe(
      'nvidia-rtx-4080-super',
    );
    expect(
      matchGpuCatalogEntry('RTX 4090 Founders Edition 24GB', [slugCatalog[0]])
        ?.id,
    ).toBe('nvidia-rtx-4090');

    const singleEntryDuplicateBase: readonly GpuCatalogEntry[] = [
      {
        id: 'nvidia-rtx-4090',
        name: 'NVIDIA GeForce RTX 4090',
        vendor: 'nvidia',
        bandwidthBytesPerSec: 1_008_000_000_000,
        aliases: ['GeForce RTX 4090 24GB'],
      },
    ];
    // '24 GB'(공백 포함)는 1·2순위 정확 일치를 지나 3순위 폴백으로 진입하며 name·alias 둘 다 매칭돼도 단일 항목으로 결정된다.
    expect(
      matchGpuCatalogEntry('RTX 4090 24 GB', singleEntryDuplicateBase)?.id,
    ).toBe('nvidia-rtx-4090');
  });
});

describe('mergeGpuDetections GPU 감지 결과 병합', () => {
  it('8자리와 4자리 PCI Bus ID를 매칭해 WMI 4GB 한계를 보정하고 중복 추가를 막는다', () => {
    const merged = mergeGpuDetections(
      [
        {
          name: 'NVIDIA GeForce RTX 4090',
          vendor: 'NVIDIA',
          vramBytes: 4 * GIB,
          vramDynamic: false,
          pciBusId: '0000:01:00.0',
        },
      ],
      [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24 * GIB,
          pciBusId: '00000000:01:00.0',
        },
      ],
      [],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]?.vramBytes).toBe(24 * GIB);
  });

  it('서로 다른 유효 PCI Bus ID를 가진 동일 모델 GPU 2대를 이름만으로 오병합하지 않는다', () => {
    const merged = mergeGpuDetections(
      [
        {
          name: 'NVIDIA GeForce RTX 4090',
          vendor: 'NVIDIA',
          vramBytes: 4 * GIB,
          vramDynamic: false,
          pciBusId: '0000:01:00.0',
        },
        {
          name: 'NVIDIA GeForce RTX 4090',
          vendor: 'NVIDIA',
          vramBytes: 4 * GIB,
          vramDynamic: false,
          pciBusId: '0000:02:00.0',
        },
      ],
      [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24 * GIB,
          pciBusId: '0000:02:00.0',
        },
        {
          index: 1,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24 * GIB,
          pciBusId: '0000:03:00.0',
        },
      ],
      [],
    );

    expect(merged).toHaveLength(3);
    expect(merged[0]?.vramBytes).toBe(4 * GIB);
    expect(merged[0]?.pciBusId).toBe('0000:01:00.0');
    expect(merged[1]?.vramBytes).toBe(24 * GIB);
    expect(merged[1]?.pciBusId).toBe('0000:02:00.0');
    expect(merged[2]?.vramBytes).toBe(24 * GIB);
    expect(merged[2]?.pciBusId).toBe('0000:03:00.0');
  });

  it('[N/A] pciBusId 보강, 이름 순서 매칭, 누락 GPU 추가, null VRAM 미덮어쓰기를 처리한다', () => {
    const merged = mergeGpuDetections(
      [
        {
          name: 'GeForce RTX 4090',
          vendor: 'NVIDIA',
          vramBytes: 24 * GIB,
          pciBusId: '[N/A]',
        },
        {
          name: 'GeForce RTX 4090',
          vendor: 'NVIDIA',
          vramBytes: 4 * GIB,
          pciBusId: '',
        },
      ],
      [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: null,
          pciBusId: '0000:01:00.0',
        },
        {
          index: 1,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24 * GIB,
          pciBusId: '0000:02:00.0',
        },
        {
          index: 2,
          name: 'NVIDIA GeForce RTX 4060',
          vramBytes: 8 * GIB,
          pciBusId: '0000:03:00.0',
        },
      ],
      [],
    );

    expect(merged).toHaveLength(3);
    expect(merged[0]?.vramBytes).toBe(24 * GIB);
    expect(merged[0]?.pciBusId).toBe('0000:01:00.0');
    expect(merged[1]?.vramBytes).toBe(24 * GIB);
    expect(merged[1]?.pciBusId).toBe('0000:02:00.0');
    expect(merged[2]?.name).toBe('NVIDIA GeForce RTX 4060');
    expect(merged[2]?.vramBytes).toBe(8 * GIB);
  });

  it('Linux AMD sysfs 결과를 PCI Bus ID 매칭과 pciBusId 누락 1:1 폴백으로 보강한다', () => {
    const busMatched = mergeGpuDetections(
      [
        {
          name: 'AMD Radeon RX 7900 XTX',
          vendor: 'AMD',
          vramBytes: null,
          vramDynamic: false,
          pciBusId: '0000:03:00.0',
        },
      ],
      [],
      [
        {
          cardName: 'card0',
          vramBytes: 24 * GIB,
          pciBusId: '0000:03:00.0',
        },
      ],
    );
    expect(busMatched[0]?.vramBytes).toBe(24 * GIB);

    const fallbackMatched = mergeGpuDetections(
      [
        {
          name: 'AMD Radeon(TM) Graphics',
          vendor: 'AMD',
          vramBytes: 512 * BYTES_PER_MIB,
          vramDynamic: true,
        },
        {
          name: 'AMD Radeon RX 7900 XT',
          vendor: 'AMD',
          vramBytes: null,
          vramDynamic: false,
        },
      ],
      [],
      [
        {
          cardName: 'card1',
          vramBytes: 20 * GIB,
          pciBusId: '0000:04:00.0',
        },
      ],
    );
    expect(fallbackMatched[0]?.vramBytes).toBe(512 * BYTES_PER_MIB);
    expect(fallbackMatched[1]?.vramBytes).toBe(20 * GIB);
    expect(fallbackMatched[1]?.pciBusId).toBe('0000:04:00.0');
  });
});

describe('calculateAvailableMemoryBytes 가용 메모리 계산', () => {
  it('BigInt 정수 내림 계산과 기본·커스텀 비율을 정확히 적용한다', () => {
    expect(
      calculateAvailableMemoryBytes('dedicated', {
        ramBytes: 64 * GIB,
        maxDedicatedVramBytes: 24 * GIB,
      }),
    ).toBe(24 * GIB);

    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 1001,
      }),
    ).toBe(750);

    expect(
      calculateAvailableMemoryBytes('cpu_only', {
        ramBytes: 1009,
      }),
    ).toBe(706);

    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 24 * GIB,
        ratios: {
          ...DEFAULT_MEMORY_ALLOCATION_RATIOS,
          unifiedNumerator: 2,
          unifiedDenominator: 3,
        },
      }),
    ).toBe(16 * GIB);
  });

  it('useWiredLimit 옵션 시 wiredLimitBytes와 ramBytes 중 작은 값을 사용한다', () => {
    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 64 * GIB,
        wiredLimitBytes: 52 * GIB,
        useWiredLimit: true,
      }),
    ).toBe(52 * GIB);

    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 36 * GIB,
        wiredLimitBytes: 48 * GIB,
        useWiredLimit: true,
      }),
    ).toBe(36 * GIB);

    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 64 * GIB,
        wiredLimitBytes: null,
        useWiredLimit: true,
      }),
    ).toBe(48 * GIB);
  });

  it('분자가 분모보다 크거나 필수 값 누락·비양수·비안전 정수는 RangeError를 던진다', () => {
    expect(() =>
      calculateAvailableMemoryBytes('dedicated', {
        ramBytes: 32 * GIB,
        maxDedicatedVramBytes: null,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateAvailableMemoryBytes('cpu_only', {
        ramBytes: 1,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 32 * GIB,
        ratios: {
          ...DEFAULT_MEMORY_ALLOCATION_RATIOS,
          unifiedNumerator: 5,
          unifiedDenominator: 4,
        },
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateAvailableMemoryBytes('cpu_only', {
        ramBytes: 32 * GIB,
        ratios: {
          ...DEFAULT_MEMORY_ALLOCATION_RATIOS,
          cpuOnlyNumerator: 11,
          cpuOnlyDenominator: 10,
        },
      }),
    ).toThrow(RangeError);
  });
});

describe('buildHardwareProfile OS별 프로필 판정', () => {
  it('Windows에서 WMI 4GB 한계를 24GB로 보정하고 통합 GPU vramBytes는 null로 만든다', () => {
    const profile = buildHardwareProfile({
      platform: 'win32',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 64 * GIB,
        cpuCores: 16,
        cpuModel: 'AMD Ryzen 9 7950X',
        gpus: [
          {
            name: 'AMD Radeon(TM) Graphics',
            vendor: 'AMD',
            vramBytes: 512 * BYTES_PER_MIB,
            vramDynamic: true,
          },
          {
            name: 'NVIDIA GeForce RTX 4090',
            vendor: 'NVIDIA',
            vramBytes: 4 * GIB,
            vramDynamic: false,
            pciBusId: '0000:01:00.0',
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [
          {
            index: 0,
            name: 'NVIDIA GeForce RTX 4090',
            vramBytes: 24 * GIB,
            pciBusId: '0000:01:00.0',
          },
        ],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });

    expect(profile.os).toBe('win32');
    expect(profile.memoryType).toBe('dedicated');
    expect(profile.confidence).toBe('detected');
    expect(profile.availableBytes).toBe(24 * GIB);
    expect(profile.bandwidthBytesPerSec).toBe(1_008_000_000_000);
    expect(profile.gpus[0]?.vramBytes).toBeNull();
    expect(profile.gpus[0]?.memoryType).toBe('unified');
    expect(profile.gpus[1]?.id).toBe(1);
    expect(profile.gpus[1]?.vramBytes).toBe(24 * GIB);
  });

  it('다중 외장 GPU에서 최대 VRAM 기준을 선택하고 동률 시 대역폭 기준 tie-breaker를 적용한다', () => {
    const mixedVramProfile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 64 * GIB,
        cpuCores: 16,
        cpuModel: 'AMD Ryzen 9 7950X',
        gpus: [
          {
            name: 'NVIDIA GeForce RTX 4060',
            vendor: 'NVIDIA',
            vramBytes: 8 * GIB,
            vramDynamic: false,
            pciBusId: '0000:01:00.0',
          },
          {
            name: 'NVIDIA GeForce RTX 4090',
            vendor: 'NVIDIA',
            vramBytes: 24 * GIB,
            vramDynamic: false,
            pciBusId: '0000:02:00.0',
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });
    expect(mixedVramProfile.availableBytes).toBe(24 * GIB);
    expect(mixedVramProfile.bandwidthBytesPerSec).toBe(1_008_000_000_000);

    const tiedVramProfile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 64 * GIB,
        cpuCores: 16,
        cpuModel: 'AMD Ryzen 9 7950X',
        gpus: [
          {
            name: 'Unlisted 24GB GPU',
            vendor: 'Custom',
            vramBytes: 24 * GIB,
            vramDynamic: false,
          },
          {
            name: 'AMD Radeon RX 7900 XTX',
            vendor: 'AMD',
            vramBytes: 24 * GIB,
            vramDynamic: false,
          },
          {
            name: 'NVIDIA GeForce RTX 4090',
            vendor: 'NVIDIA',
            vramBytes: 24 * GIB,
            vramDynamic: false,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });
    expect(tiedVramProfile.availableBytes).toBe(24 * GIB);
    expect(tiedVramProfile.bandwidthBytesPerSec).toBe(1_008_000_000_000);
  });

  it('외장 GPU가 감지되었지만 VRAM을 확인하지 못하면 cpu_only와 partial로 판정한다', () => {
    const profile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 32 * GIB,
        cpuCores: 8,
        cpuModel: 'Intel Core i7-13700',
        gpus: [
          {
            name: 'Custom Discrete GPU',
            vendor: 'Unknown',
            vramBytes: null,
            vramDynamic: false,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });

    expect(profile.memoryType).toBe('cpu_only');
    expect(profile.confidence).toBe('partial');
    expect(profile.bandwidthBytesPerSec).toBeNull();
    expect(profile.availableBytes).toBe(24_051_816_857);
    expect(profile.gpus[0]?.id).toBeNull();
  });

  it('내장 GPU·카탈로그 unified APU만 있거나 GPU가 없으면 cpu_only와 detected로 판정한다', () => {
    const igpuProfile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 16 * GIB,
        cpuCores: 8,
        cpuModel: 'Intel Core i5-1340P',
        gpus: [
          {
            name: 'Intel Iris Xe Graphics',
            vendor: 'Intel',
            vramBytes: 128 * BYTES_PER_MIB,
            vramDynamic: true,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });

    expect(igpuProfile.memoryType).toBe('cpu_only');
    expect(igpuProfile.confidence).toBe('detected');
    expect(igpuProfile.bandwidthBytesPerSec).toBeNull();
    expect(igpuProfile.availableBytes).toBe(12_025_908_428);
    expect(igpuProfile.gpus[0]?.vramBytes).toBeNull();
    expect(igpuProfile.gpus[0]?.memoryType).toBe('unified');

    const apuProfile = buildHardwareProfile({
      platform: 'win32',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 64 * GIB,
        cpuCores: 16,
        cpuModel: 'AMD Ryzen AI Max+ 395',
        gpus: [
          {
            name: 'AMD Ryzen AI Max+ 395',
            vendor: 'AMD',
            vramBytes: 2 * GIB,
            vramDynamic: false,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });

    expect(apuProfile.memoryType).toBe('cpu_only');
    expect(apuProfile.confidence).toBe('detected');
    expect(apuProfile.gpus[0]?.id).toBe(11);
    expect(apuProfile.gpus[0]?.memoryType).toBe('unified');
    expect(apuProfile.gpus[0]?.vramBytes).toBeNull();

    const emptyGpuProfile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 16 * GIB,
        cpuCores: 8,
        cpuModel: 'Intel Xeon',
        gpus: [],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });

    expect(emptyGpuProfile.memoryType).toBe('cpu_only');
    expect(emptyGpuProfile.confidence).toBe('detected');
    expect(emptyGpuProfile.bandwidthBytesPerSec).toBeNull();
    expect(emptyGpuProfile.gpus).toEqual([]);
  });

  it('Linux AMD sysfs 보강 시 dedicated와 detected로 판정한다', () => {
    const profile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 64 * GIB,
        cpuCores: 12,
        cpuModel: 'AMD Ryzen 9 7900X',
        gpus: [
          {
            name: 'AMD Radeon RX 7900 XTX',
            vendor: 'AMD',
            vramBytes: null,
            vramDynamic: false,
            pciBusId: '0000:03:00.0',
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [
          {
            cardName: 'card0',
            vramBytes: 24 * GIB,
            pciBusId: '0000:03:00.0',
          },
        ],
        wiredLimitBytes: null,
      },
    });

    expect(profile.memoryType).toBe('dedicated');
    expect(profile.confidence).toBe('detected');
    expect(profile.availableBytes).toBe(24 * GIB);
    expect(profile.bandwidthBytesPerSec).toBe(960_000_000_000);
    expect(profile.gpus[0]?.id).toBe(6);
  });

  it('macOS Apple Silicon M4 Pro와 미매칭·빈 GPU 목록을 unified/detected로 판정한다', () => {
    const darwinPlatform: NodeJS.Platform = 'darwin';
    const baseInput = {
      platform: darwinPlatform,
      arch: 'arm64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 48 * GIB,
        cpuCores: 14,
        cpuModel: 'Apple M4 Pro',
        gpus: [
          {
            name: 'Apple M4 Pro',
            vendor: 'Apple',
            vramBytes: 48 * GIB,
            vramDynamic: true,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: 40 * GIB,
      },
    };

    const defaultProfile = buildHardwareProfile(baseInput);
    expect(defaultProfile.os).toBe('darwin');
    expect(defaultProfile.memoryType).toBe('unified');
    expect(defaultProfile.confidence).toBe('detected');
    expect(defaultProfile.availableBytes).toBe(36 * GIB);
    expect(defaultProfile.bandwidthBytesPerSec).toBe(273_000_000_000);
    expect(defaultProfile.gpus[0]).toEqual({
      id: 8,
      name: 'Apple M4 Pro',
      vendor: 'Apple',
      vramBytes: null,
      bandwidthBytesPerSec: 273_000_000_000,
      memoryType: 'unified',
    });

    const wiredProfile = buildHardwareProfile({
      ...baseInput,
      useWiredLimit: true,
    });
    expect(wiredProfile.availableBytes).toBe(40 * GIB);

    const unmatchedApple = buildHardwareProfile({
      platform: darwinPlatform,
      arch: 'arm64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 32 * GIB,
        cpuCores: 10,
        cpuModel: 'Apple M99',
        gpus: [
          {
            name: 'Apple M99',
            vendor: 'Apple',
            vramBytes: 32 * GIB,
            vramDynamic: true,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });
    expect(unmatchedApple.memoryType).toBe('unified');
    expect(unmatchedApple.confidence).toBe('detected');
    expect(unmatchedApple.bandwidthBytesPerSec).toBeNull();
    expect(unmatchedApple.gpus[0]).toEqual({
      id: null,
      name: 'Apple M99',
      vendor: 'Apple',
      vramBytes: null,
      bandwidthBytesPerSec: null,
      memoryType: 'unified',
    });

    const emptyApple = buildHardwareProfile({
      platform: darwinPlatform,
      arch: 'arm64',
      catalog: SAMPLE_CATALOG,
      system: {
        ramBytes: 32 * GIB,
        cpuCores: 10,
        cpuModel: 'Apple M4',
        gpus: [],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });
    expect(emptyApple.memoryType).toBe('unified');
    expect(emptyApple.confidence).toBe('detected');
    expect(emptyApple.bandwidthBytesPerSec).toBeNull();
    expect(emptyApple.gpus).toEqual([]);
  });

  it('제네릭 생략 시 기본 string slug ID와 aliases 카탈로그로 프로필을 생성한다', () => {
    const catalog: readonly GpuCatalogEntry[] = [
      {
        id: 'nvidia-rtx-4090',
        name: 'NVIDIA GeForce RTX 4090',
        vendor: 'nvidia',
        bandwidthBytesPerSec: 1_008_000_000_000,
        memoryType: 'dedicated',
        aliases: ['RTX 4090 FE'],
      },
    ];

    const profile: NativeHardwareProfile = buildHardwareProfile({
      platform: 'win32',
      arch: 'x64',
      catalog,
      system: {
        ramBytes: 64 * GIB,
        cpuCores: 16,
        cpuModel: 'AMD Ryzen 9 7950X',
        gpus: [
          {
            name: 'RTX 4090 FE',
            vendor: 'NVIDIA',
            vramBytes: 24 * GIB,
            vramDynamic: false,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
      },
    });

    expect(profile.memoryType).toBe('dedicated');
    expect(profile.availableBytes).toBe(24 * GIB);
    expect(profile.bandwidthBytesPerSec).toBe(1_008_000_000_000);
    expect(profile.gpus[0]).toEqual({
      id: 'nvidia-rtx-4090',
      name: 'RTX 4090 FE',
      vendor: 'NVIDIA',
      vramBytes: 24 * GIB,
      bandwidthBytesPerSec: 1_008_000_000_000,
      memoryType: 'dedicated',
    });
  });
});
