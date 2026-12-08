import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BYTES_PER_MIB,
  DEFAULT_MEMORY_ALLOCATION_RATIOS,
  GPU_VRAM_MATCH_TOLERANCE_RATIO,
  METAL_RECOMMENDED_WORKING_SET_SCRIPT,
  NATIVE_COMMAND_TIMEOUT_MS,
  WINDOWS_NVIDIA_SMI_CANDIDATES,
  buildHardwareProfile,
  calculateAvailableMemoryBytes,
  defaultExecFile,
  isAppleSilicon,
  isIntegratedGpu,
  matchGpuCatalogEntry,
  mergeGpuDetections,
  normalizeGpuName,
  normalizePciBusId,
  parseNvidiaSmiCsv,
  probeNativeHardware,
  queryAppleSiliconMetalRecommendedBytes,
  queryAppleSiliconWiredLimitBytes,
  queryLinuxAmdSysfs,
  queryNvidiaSmi,
  toHardwareOs,
  type ExecFileFn,
  type GpuCatalogEntry,
  type LinuxAmdSysfsGpu,
  type NativeFsPort,
  type NativeHardwareProfile,
  type NvidiaSmiGpu,
  type SystemGpuInput,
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

/** 내장·외장 GPU 조합 테스트용 입력 조립 도우미. */
function buildProfileFromGpus(options: {
  platform: NodeJS.Platform;
  ramBytes: number;
  gpus: SystemGpuInput[];
  nvidiaGpus?: NvidiaSmiGpu[];
  linuxAmdGpus?: LinuxAmdSysfsGpu[];
  catalog?: readonly GpuCatalogEntry<number>[];
}): NativeHardwareProfile<number> {
  return buildHardwareProfile({
    platform: options.platform,
    arch: 'x64',
    catalog: options.catalog ?? SAMPLE_CATALOG,
    system: {
      ramBytes: options.ramBytes,
      cpuCores: 8,
      cpuModel: 'Test CPU',
      gpus: options.gpus,
    },
    nativeProbe: {
      nvidiaGpus: options.nvidiaGpus ?? [],
      linuxAmdGpus: options.linuxAmdGpus ?? [],
      wiredLimitBytes: null,
      metalRecommendedBytes: null,
    },
  });
}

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

describe('macOS Apple Silicon Metal 권장 상한 조회', () => {
  const APPLE_SILICON = { platform: 'darwin', arch: 'arm64' } as const;

  function execReturning(stdout: string) {
    return vi.fn<ExecFileFn>(async () => ({ stdout, stderr: '' }));
  }

  it('osascript JXA로 기본 Metal 장치의 값을 읽고 숫자뿐인 출력을 바이트로 받는다', async () => {
    const execFile = execReturning(`${12 * GIB}\n`);

    await expect(
      queryAppleSiliconMetalRecommendedBytes({ ...APPLE_SILICON, execFile }),
    ).resolves.toBe(12 * GIB);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', METAL_RECOMMENDED_WORKING_SET_SCRIPT],
      { timeout: NATIVE_COMMAND_TIMEOUT_MS },
    );
    expect(METAL_RECOMMENDED_WORKING_SET_SCRIPT).toContain(
      'MTLCreateSystemDefaultDevice().recommendedMaxWorkingSetSize',
    );
  });

  it.each([
    ['빈 출력', ''],
    ['장치가 없을 때의 undefined', 'undefined\n'],
    ['0', '0\n'],
    ['음수', '-1024\n'],
    ['소수', '12884901888.5\n'],
    ['지수 표기', '1.2e10\n'],
    ['안전 정수를 넘는 값', '9007199254740993\n'],
  ])('%s는 null이다', async (_label, stdout) => {
    await expect(
      queryAppleSiliconMetalRecommendedBytes({
        ...APPLE_SILICON,
        execFile: execReturning(stdout),
      }),
    ).resolves.toBeNull();
  });

  it('명령이 실패하면 null이다', async () => {
    const execFile = vi.fn<ExecFileFn>(async () => {
      throw new Error('osascript failed');
    });

    await expect(
      queryAppleSiliconMetalRecommendedBytes({ ...APPLE_SILICON, execFile }),
    ).resolves.toBeNull();
  });

  it('Apple Silicon이 아니면 명령을 띄우지 않는다', async () => {
    const execFile = execReturning(`${12 * GIB}\n`);

    for (const target of [
      { platform: 'darwin', arch: 'x64' },
      { platform: 'linux', arch: 'arm64' },
      { platform: 'win32', arch: 'x64' },
    ] as const) {
      await expect(
        queryAppleSiliconMetalRecommendedBytes({ ...target, execFile }),
      ).resolves.toBeNull();
    }
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('probeNativeHardware 병렬 보조 조회', () => {
  it('네 가지 네이티브 조회 결과를 한 번에 모아 반환한다', async () => {
    const execFile = vi.fn<ExecFileFn>(async (file) => {
      if (file === 'sysctl') {
        return { stdout: '32768\n', stderr: '' };
      }
      if (file === '/usr/bin/osascript') {
        return { stdout: `${24 * GIB}\n`, stderr: '' };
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
      metalRecommendedBytes: 24 * GIB,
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

describe('isIntegratedGpu 내장 GPU 판정', () => {
  // systeminformation이 Windows(Win32_VideoController)와 Linux(lspci)에서 주는 이름 모양을 따른다.
  const integratedCases: ReadonlyArray<readonly [string, string, string]> = [
    ['Linux Intel UHD 620', 'Intel Corporation', 'UHD Graphics 620'],
    ['Linux Intel HD 530', 'Intel Corporation', 'HD Graphics 530'],
    ['Linux Intel Iris Plus', 'Intel Corporation', 'Iris Plus Graphics G7'],
    [
      'Linux Intel Alder Lake Iris Xe',
      'Intel Corporation',
      'Alder Lake-P GT2 [Iris Xe Graphics]',
    ],
    [
      'Linux Intel Meteor Lake Arc',
      'Intel Corporation',
      'Meteor Lake-P [Intel Arc Graphics]',
    ],
    [
      'Linux Intel Lunar Lake Arc 140V',
      'Intel Corporation',
      'Lunar Lake [Intel Arc Graphics 140V]',
    ],
    ['Windows Intel UHD 770', 'Intel Corporation', 'Intel(R) UHD Graphics 770'],
    [
      'Windows Intel Iris Xe',
      'Intel Corporation',
      'Intel(R) Iris(R) Xe Graphics',
    ],
    [
      'Windows Intel Meteor Lake Arc',
      'Intel Corporation',
      'Intel(R) Arc(TM) Graphics',
    ],
    [
      'Windows Intel Lunar Lake Arc 140V',
      'Intel Corporation',
      'Intel(R) Arc(TM) 140V GPU (16GB)',
    ],
    [
      'Windows Intel Panther Lake Arc B390(내장)',
      'Intel Corporation',
      'Intel(R) Arc(TM) B390 GPU',
    ],
    [
      'Windows Intel Panther Lake Arc B370(내장)',
      'Intel Corporation',
      'Intel(R) Arc(TM) B370 GPU',
    ],
    [
      'Windows AMD Radeon Graphics',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) Graphics',
    ],
    [
      'Windows AMD Radeon 780M',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) 780M',
    ],
    [
      'Windows AMD Radeon 890M',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) 890M Graphics',
    ],
    [
      'Windows AMD Radeon 8060S(Strix Halo)',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) 8060S Graphics',
    ],
    [
      'Windows AMD Radeon 610M',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon 610M',
    ],
    [
      'Windows AMD Vega 8',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) Vega 8 Graphics',
    ],
    [
      'Windows AMD RX Vega 11',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) RX Vega 11 Graphics',
    ],
    [
      'Windows AMD Kaveri R7',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) R7 Graphics',
    ],
    ['Windows AMD Ryzen AI Max+ 395', 'AMD', 'AMD Ryzen AI Max+ 395'],
    [
      'Linux AMD Rembrandt',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Rembrandt [Radeon 680M]',
    ],
    ['Linux AMD Phoenix', 'Advanced Micro Devices, Inc. [AMD/ATI]', 'Phoenix1'],
    [
      'Linux AMD Cezanne',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Cezanne [Radeon Vega Series / Radeon Vega Mobile Series]',
    ],
    [
      'Linux AMD Picasso/Raven 2',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Picasso/Raven 2 [Radeon Vega Series / Radeon Vega Mobile Series]',
    ],
    ['Linux AMD Raphael', 'Advanced Micro Devices, Inc. [AMD/ATI]', 'Raphael'],
    [
      'Linux AMD Granite Ridge',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Granite Ridge [Radeon Graphics]',
    ],
    [
      'Linux AMD Strix Point',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Strix Point [Radeon 880M / 890M]',
    ],
    [
      'Linux AMD Strix Halo',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Strix Halo [Radeon Graphics / Radeon 8050S Graphics / Radeon 8060S Graphics]',
    ],
    ['Linux AMD Renoir', 'Advanced Micro Devices, Inc. [AMD/ATI]', 'Renoir'],
    [
      'Linux AMD Lucienne',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Lucienne',
    ],
    ['Linux AMD Barcelo', 'Advanced Micro Devices, Inc. [AMD/ATI]', 'Barcelo'],
    [
      'Linux AMD Van Gogh',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'VanGogh [Radeon Custom GPU 0405]',
    ],
    [
      'Linux AMD Hawk Point',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Hawk Point [Radeon 780M]',
    ],
  ];

  const discreteCases: ReadonlyArray<readonly [string, string, string]> = [
    [
      'Windows Intel Arc A770',
      'Intel Corporation',
      'Intel(R) Arc(TM) A770 Graphics',
    ],
    [
      'Windows Intel Arc A380',
      'Intel Corporation',
      'Intel(R) Arc(TM) A380 Graphics',
    ],
    [
      'Windows Intel Arc B580',
      'Intel Corporation',
      'Intel(R) Arc(TM) B580 Graphics',
    ],
    [
      'Windows Intel Arc B570',
      'Intel Corporation',
      'Intel(R) Arc(TM) B570 Graphics',
    ],
    [
      'Windows Intel Arc A370M(모바일 외장)',
      'Intel Corporation',
      'Intel(R) Arc(TM) A370M Graphics',
    ],
    [
      'Windows Intel Arc Pro A60M',
      'Intel Corporation',
      'Intel(R) Arc(TM) Pro A60M Graphics',
    ],
    [
      'Windows Intel Arc Pro B60',
      'Intel Corporation',
      'Intel(R) Arc(TM) Pro B60 Graphics',
    ],
    ['Linux Intel DG2 Arc A770', 'Intel Corporation', 'DG2 [Arc A770]'],
    [
      'Linux Intel Battlemage Arc B580',
      'Intel Corporation',
      'Battlemage G21 [Arc B580]',
    ],
    [
      'Windows Intel Iris Xe MAX',
      'Intel Corporation',
      'Intel(R) Iris(R) Xe MAX Graphics',
    ],
    ['Linux Intel DG1', 'Intel Corporation', 'DG1 [Iris Xe MAX Graphics]'],
    [
      'Intel Data Center GPU Flex 170',
      'Intel Corporation',
      'Intel(R) Data Center GPU Flex 170',
    ],
    [
      'Windows AMD RX 7900 XTX',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon RX 7900 XTX',
    ],
    [
      '보드 상표 Strix가 붙은 AMD 외장',
      'Advanced Micro Devices, Inc.',
      'ASUS ROG Strix Radeon RX 7900 XTX',
    ],
    [
      'Windows AMD RX 6600M(모바일 외장)',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) RX 6600M',
    ],
    [
      'Windows AMD RX Vega 56',
      'Advanced Micro Devices, Inc.',
      'Radeon RX Vega 56',
    ],
    ['Windows AMD Radeon VII', 'AMD', 'AMD Radeon VII'],
    [
      'Windows AMD Radeon Pro W7800',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon PRO W7800',
    ],
    [
      'Windows AMD Radeon 540X(Polaris 외장)',
      'Advanced Micro Devices, Inc.',
      'AMD Radeon(TM) 540X Graphics',
    ],
    ['macOS AMD Radeon Pro 5500M', 'AMD', 'AMD Radeon Pro 5500M'],
    [
      'Linux AMD Navi 31',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Navi 31 [Radeon RX 7900 XT/7900 XTX/7900M]',
    ],
    [
      'Linux AMD Navi 33 모바일',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Navi 33 [Radeon RX 7600/7600 XT/7600M XT/7600S/7700S / PRO W7600]',
    ],
    [
      'Linux AMD Vega 20',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Vega 20 [Radeon VII]',
    ],
    [
      'Linux AMD Polaris 10',
      'Advanced Micro Devices, Inc. [AMD/ATI]',
      'Ellesmere [Radeon RX 470/480/570/570X/580/580X/590]',
    ],
    [
      'Windows NVIDIA RTX 4060 Laptop',
      'NVIDIA',
      'NVIDIA GeForce RTX 4060 Laptop GPU',
    ],
    [
      'Linux NVIDIA lspci',
      'NVIDIA Corporation',
      'AD107M [GeForce RTX 4060 Max-Q / Mobile]',
    ],
    ['제조사 미상 GPU', 'Unknown', 'Custom Discrete GPU'],
  ];

  it.each(integratedCases)(
    '%s는 내장 GPU로 판정한다',
    (_label, vendor, name) => {
      expect(isIntegratedGpu({ vendor, name })).toBe(true);
    },
  );

  it.each(discreteCases)('%s는 외장 GPU로 판정한다', (_label, vendor, name) => {
    expect(isIntegratedGpu({ vendor, name })).toBe(false);
  });

  it('제조사 칸이 비어 있어도 이름에 Intel이나 Radeon이 있으면 같은 규칙으로 판정한다', () => {
    expect(isIntegratedGpu({ vendor: '', name: 'Intel(R) UHD Graphics' })).toBe(
      true,
    );
    expect(isIntegratedGpu({ vendor: '', name: 'AMD Radeon(TM) 780M' })).toBe(
      true,
    );
    expect(isIntegratedGpu({ vendor: '', name: 'Intel(R) Arc(TM) A750' })).toBe(
      false,
    );
    expect(isIntegratedGpu({ vendor: '', name: 'Radeon RX 7800 XT' })).toBe(
      false,
    );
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

  it('Linux에서 vramDynamic이 false인 AMD APU는 sysfs 폴백 후보에서 빠져 외장 AMD GPU만 보강된다', () => {
    const merged = mergeGpuDetections(
      [
        {
          name: 'Phoenix1',
          vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
          vramBytes: 512 * BYTES_PER_MIB,
          vramDynamic: false,
        },
        {
          name: 'Navi 31 [Radeon RX 7900 XT/7900 XTX/7900M]',
          vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
          vramBytes: null,
          vramDynamic: false,
        },
      ],
      [],
      [
        {
          cardName: 'card1',
          vramBytes: 20 * GIB,
          pciBusId: '0000:03:00.0',
        },
      ],
    );

    expect(merged[0]?.vramBytes).toBe(512 * BYTES_PER_MIB);
    expect(merged[0]?.pciBusId).toBeUndefined();
    expect(merged[1]?.vramBytes).toBe(20 * GIB);
    expect(merged[1]?.pciBusId).toBe('0000:03:00.0');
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

  it('unified는 Metal 권장 상한 → wired limit → RAM 비율 순서로 정하고 RAM을 넘지 않는다(명세 F3-1)', () => {
    // Metal 값이 있으면 wired limit보다 먼저 쓴다. useWiredLimit 옵션과 관계없다.
    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 64 * GIB,
        metalRecommendedBytes: 46 * GIB,
        wiredLimitBytes: 52 * GIB,
        useWiredLimit: true,
      }),
    ).toBe(46 * GIB);
    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 64 * GIB,
        metalRecommendedBytes: 46 * GIB,
      }),
    ).toBe(46 * GIB);

    // RAM보다 큰 Metal 값은 RAM으로 자른다.
    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 16 * GIB,
        metalRecommendedBytes: 20 * GIB,
      }),
    ).toBe(16 * GIB);

    // Metal 값이 없으면 wired limit, 둘 다 없으면 3/4다.
    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 64 * GIB,
        metalRecommendedBytes: null,
        wiredLimitBytes: 52 * GIB,
        useWiredLimit: true,
      }),
    ).toBe(52 * GIB);
    expect(
      calculateAvailableMemoryBytes('unified', {
        ramBytes: 64 * GIB,
        metalRecommendedBytes: null,
        wiredLimitBytes: null,
        useWiredLimit: true,
      }),
    ).toBe(48 * GIB);

    // 0·음수·비안전 정수인 Metal 값은 없는 것으로 보고 다음 단계로 간다.
    for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
      expect(
        calculateAvailableMemoryBytes('unified', {
          ramBytes: 64 * GIB,
          metalRecommendedBytes: invalid,
        }),
      ).toBe(48 * GIB);
    }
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
      },
    });

    expect(emptyGpuProfile.memoryType).toBe('cpu_only');
    expect(emptyGpuProfile.confidence).toBe('detected');
    expect(emptyGpuProfile.bandwidthBytesPerSec).toBeNull();
    expect(emptyGpuProfile.gpus).toEqual([]);
  });

  const integratedOnlyCases: ReadonlyArray<
    readonly [string, NodeJS.Platform, SystemGpuInput, LinuxAmdSysfsGpu[]]
  > = [
    [
      'Linux Intel UHD 620(BAR 256MiB)',
      'linux',
      {
        name: 'UHD Graphics 620',
        vendor: 'Intel Corporation',
        vramBytes: 256 * BYTES_PER_MIB,
        vramDynamic: false,
        pciBusId: '00:02.0',
      },
      [],
    ],
    [
      'Linux Intel Iris Xe',
      'linux',
      {
        name: 'Alder Lake-P GT2 [Iris Xe Graphics]',
        vendor: 'Intel Corporation',
        vramBytes: 256 * BYTES_PER_MIB,
        vramDynamic: false,
        pciBusId: '00:02.0',
      },
      [],
    ],
    [
      'Linux Intel Meteor Lake Arc Graphics',
      'linux',
      {
        name: 'Meteor Lake-P [Intel Arc Graphics]',
        vendor: 'Intel Corporation',
        vramBytes: 256 * BYTES_PER_MIB,
        vramDynamic: false,
        pciBusId: '00:02.0',
      },
      [],
    ],
    [
      'Windows Intel UHD 770(VideoMemoryType이 내장으로 표시되지 않은 경우)',
      'win32',
      {
        name: 'Intel(R) UHD Graphics 770',
        vendor: 'Intel Corporation',
        vramBytes: 128 * BYTES_PER_MIB,
        vramDynamic: false,
      },
      [],
    ],
    [
      'Windows Intel Panther Lake Arc B390',
      'win32',
      {
        name: 'Intel(R) Arc(TM) B390 GPU',
        vendor: 'Intel Corporation',
        vramBytes: 128 * BYTES_PER_MIB,
        vramDynamic: false,
      },
      [],
    ],
    [
      'Windows AMD Radeon Graphics',
      'win32',
      {
        name: 'AMD Radeon(TM) Graphics',
        vendor: 'Advanced Micro Devices, Inc.',
        vramBytes: 512 * BYTES_PER_MIB,
        vramDynamic: false,
      },
      [],
    ],
    [
      'Linux AMD Rembrandt(sysfs UMA 512MiB)',
      'linux',
      {
        name: 'Rembrandt [Radeon 680M]',
        vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
        vramBytes: 256 * BYTES_PER_MIB,
        vramDynamic: false,
        pciBusId: '05:00.0',
      },
      [
        {
          cardName: 'card0',
          vramBytes: 512 * BYTES_PER_MIB,
          pciBusId: '0000:05:00.0',
        },
      ],
    ],
    [
      'Linux AMD Phoenix(sysfs UMA 512MiB, PCI 주소 없음)',
      'linux',
      {
        name: 'Phoenix1',
        vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
        vramBytes: 256 * BYTES_PER_MIB,
        vramDynamic: false,
      },
      [
        {
          cardName: 'card0',
          vramBytes: 512 * BYTES_PER_MIB,
          pciBusId: null,
        },
      ],
    ],
  ];

  it.each(integratedOnlyCases)(
    '%s 단독이면 cpu_only와 detected로 판정하고 가용 메모리는 RAM의 70%다',
    (_label, platform, gpu, linuxAmdGpus) => {
      const profile = buildProfileFromGpus({
        platform,
        ramBytes: 16 * GIB,
        gpus: [gpu],
        linuxAmdGpus,
      });

      expect(profile.memoryType).toBe('cpu_only');
      expect(profile.confidence).toBe('detected');
      expect(profile.availableBytes).toBe(12_025_908_428);
      expect(profile.bandwidthBytesPerSec).toBeNull();
      expect(profile.gpus).toHaveLength(1);
      expect(profile.gpus[0]?.vramBytes).toBeNull();
      expect(profile.gpus[0]?.memoryType).toBe('unified');
    },
  );

  it('Intel Arc A770 16GB, Arc B580, Radeon RX 7900 XTX는 이름 규칙의 영향 없이 dedicated로 판정한다', () => {
    const arcA770 = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 32 * GIB,
      gpus: [
        {
          name: 'Intel(R) Arc(TM) A770 Graphics',
          vendor: 'Intel Corporation',
          vramBytes: 16 * GIB,
          vramDynamic: false,
        },
      ],
    });
    expect(arcA770.memoryType).toBe('dedicated');
    expect(arcA770.confidence).toBe('detected');
    expect(arcA770.availableBytes).toBe(16 * GIB);
    expect(arcA770.gpus[0]?.memoryType).toBe('dedicated');

    const arcB580 = buildProfileFromGpus({
      platform: 'linux',
      ramBytes: 32 * GIB,
      gpus: [
        {
          name: 'Battlemage G21 [Arc B580]',
          vendor: 'Intel Corporation',
          vramBytes: 12 * GIB,
          vramDynamic: false,
          pciBusId: '03:00.0',
        },
      ],
    });
    expect(arcB580.memoryType).toBe('dedicated');
    expect(arcB580.availableBytes).toBe(12 * GIB);

    const radeonXtx = buildProfileFromGpus({
      platform: 'linux',
      ramBytes: 64 * GIB,
      gpus: [
        {
          name: 'Navi 31 [Radeon RX 7900 XT/7900 XTX/7900M]',
          vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
          vramBytes: 256 * BYTES_PER_MIB,
          vramDynamic: false,
          pciBusId: '03:00.0',
        },
      ],
      linuxAmdGpus: [
        { cardName: 'card0', vramBytes: 24 * GIB, pciBusId: '0000:03:00.0' },
      ],
    });
    expect(radeonXtx.memoryType).toBe('dedicated');
    expect(radeonXtx.confidence).toBe('detected');
    expect(radeonXtx.availableBytes).toBe(24 * GIB);
  });

  it('내장 GPU와 외장 GPU가 함께 있는 노트북은 외장 GPU의 VRAM 기준 dedicated로 판정한다', () => {
    const intelAndNvidia = buildProfileFromGpus({
      platform: 'linux',
      ramBytes: 16 * GIB,
      gpus: [
        {
          name: 'UHD Graphics 620',
          vendor: 'Intel Corporation',
          vramBytes: 256 * BYTES_PER_MIB,
          vramDynamic: false,
          pciBusId: '00:02.0',
        },
        {
          name: 'NVIDIA GeForce RTX 4060 Laptop GPU',
          vendor: 'NVIDIA Corporation',
          vramBytes: 256 * BYTES_PER_MIB,
          vramDynamic: false,
          pciBusId: '01:00.0',
        },
      ],
      nvidiaGpus: [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4060 Laptop GPU',
          vramBytes: 8 * GIB,
          pciBusId: '00000000:01:00.0',
        },
      ],
    });
    expect(intelAndNvidia.memoryType).toBe('dedicated');
    expect(intelAndNvidia.confidence).toBe('detected');
    expect(intelAndNvidia.availableBytes).toBe(8 * GIB);
    expect(intelAndNvidia.bandwidthBytesPerSec).toBe(256_000_000_000);
    expect(intelAndNvidia.gpus).toHaveLength(2);
    expect(intelAndNvidia.gpus[0]?.vramBytes).toBeNull();
    expect(intelAndNvidia.gpus[0]?.memoryType).toBe('unified');
    expect(intelAndNvidia.gpus[1]?.id).toBe(3);
    expect(intelAndNvidia.gpus[1]?.vramBytes).toBe(8 * GIB);

    const amdApuAndNvidia = buildProfileFromGpus({
      platform: 'linux',
      ramBytes: 32 * GIB,
      gpus: [
        {
          name: 'Phoenix1',
          vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
          vramBytes: 512 * BYTES_PER_MIB,
          vramDynamic: false,
          pciBusId: '65:00.0',
        },
        {
          name: 'NVIDIA GeForce RTX 4070 Laptop GPU',
          vendor: 'NVIDIA Corporation',
          vramBytes: 256 * BYTES_PER_MIB,
          vramDynamic: false,
          pciBusId: '01:00.0',
        },
      ],
      nvidiaGpus: [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4070 Laptop GPU',
          vramBytes: 8 * GIB,
          pciBusId: '00000000:01:00.0',
        },
      ],
      linuxAmdGpus: [
        {
          cardName: 'card1',
          vramBytes: 512 * BYTES_PER_MIB,
          pciBusId: '0000:65:00.0',
        },
      ],
    });
    expect(amdApuAndNvidia.memoryType).toBe('dedicated');
    expect(amdApuAndNvidia.confidence).toBe('detected');
    expect(amdApuAndNvidia.availableBytes).toBe(8 * GIB);
    expect(amdApuAndNvidia.gpus[0]?.vramBytes).toBeNull();
    expect(amdApuAndNvidia.gpus[0]?.memoryType).toBe('unified');
    expect(amdApuAndNvidia.gpus[1]?.vramBytes).toBe(8 * GIB);

    const windowsApuAndRadeon = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 32 * GIB,
      gpus: [
        {
          name: 'AMD Radeon(TM) 780M',
          vendor: 'Advanced Micro Devices, Inc.',
          vramBytes: 512 * BYTES_PER_MIB,
          vramDynamic: false,
        },
        {
          name: 'AMD Radeon RX 7900 XTX',
          vendor: 'Advanced Micro Devices, Inc.',
          vramBytes: 24 * GIB,
          vramDynamic: false,
        },
      ],
    });
    expect(windowsApuAndRadeon.memoryType).toBe('dedicated');
    expect(windowsApuAndRadeon.availableBytes).toBe(24 * GIB);
    expect(windowsApuAndRadeon.bandwidthBytesPerSec).toBe(960_000_000_000);
  });

  it('내장 GPU가 있어도 외장 GPU의 VRAM을 확인하지 못하면 cpu_only와 partial로 판정한다', () => {
    const profile = buildProfileFromGpus({
      platform: 'linux',
      ramBytes: 16 * GIB,
      gpus: [
        {
          name: 'UHD Graphics 620',
          vendor: 'Intel Corporation',
          vramBytes: 256 * BYTES_PER_MIB,
          vramDynamic: false,
        },
        {
          name: 'Custom Discrete GPU',
          vendor: 'Unknown',
          vramBytes: null,
          vramDynamic: false,
        },
      ],
    });

    expect(profile.memoryType).toBe('cpu_only');
    expect(profile.confidence).toBe('partial');
    expect(profile.availableBytes).toBe(12_025_908_428);
  });

  it('기준 데이터가 외장(dedicated)으로 확정한 GPU는 내장 이름 규칙으로 뒤집지 않는다', () => {
    const catalog: readonly GpuCatalogEntry<number>[] = [
      {
        id: 100,
        name: 'AMD Radeon 780M',
        vendor: 'AMD',
        bandwidthBytesPerSec: 90_000_000_000,
        memoryType: 'dedicated',
      },
    ];

    const profile = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 32 * GIB,
      catalog,
      gpus: [
        {
          name: 'AMD Radeon(TM) 780M',
          vendor: 'Advanced Micro Devices, Inc.',
          vramBytes: 4 * GIB,
          vramDynamic: false,
        },
      ],
    });

    expect(profile.memoryType).toBe('dedicated');
    expect(profile.availableBytes).toBe(4 * GIB);
    expect(profile.gpus[0]?.id).toBe(100);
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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

    const metalProfile = buildHardwareProfile({
      ...baseInput,
      nativeProbe: {
        ...baseInput.nativeProbe,
        metalRecommendedBytes: 38 * GIB,
      },
      useWiredLimit: true,
    });
    expect(metalProfile.availableBytes).toBe(38 * GIB);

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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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
        metalRecommendedBytes: null,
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

describe('외부 명령 타임아웃 (감지 전체가 멈추지 않게 5초에 끊는다)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // execFile 콜백이 영영 오지 않는 상태(SIGTERM을 무시하는 nvidia-smi 등)를 흉내 낸다.
  const hangingExecFile: ExecFileFn = () => new Promise(() => undefined);

  async function settlesAfter<T>(
    promise: Promise<T>,
    ms: number,
  ): Promise<{ settled: boolean; value: T | undefined }> {
    let settled = false;
    let value: T | undefined;
    void promise.then((v) => {
      settled = true;
      value = v;
    });
    await vi.advanceTimersByTimeAsync(ms);
    return { settled, value };
  }

  it('nvidia-smi가 끝나지 않아도 5초 뒤 빈 배열을 돌려준다', async () => {
    vi.useFakeTimers();
    const promise = queryNvidiaSmi({
      platform: 'linux',
      arch: 'x64',
      execFile: hangingExecFile,
    });

    const before = await settlesAfter(promise, NATIVE_COMMAND_TIMEOUT_MS - 1);
    expect(before.settled).toBe(false);

    const after = await settlesAfter(promise, 1);
    expect(after.settled).toBe(true);
    expect(after.value).toEqual([]);
  });

  it('Windows 후보 경로가 여러 개여도 첫 명령이 멈추면 5초 안에 포기한다', async () => {
    vi.useFakeTimers();
    const execFile = vi.fn<ExecFileFn>(hangingExecFile);
    const promise = queryNvidiaSmi({
      platform: 'win32',
      arch: 'x64',
      execFile,
    });

    const result = await settlesAfter(promise, NATIVE_COMMAND_TIMEOUT_MS);
    expect(result.settled).toBe(true);
    expect(result.value).toEqual([]);
    // 멈춘 것은 ENOENT가 아니므로 다음 후보로 넘어가지 않는다(후보마다 5초씩 기다리면 15초가 된다).
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('sysctl이 멈추면 wired limit은 5초 뒤 null이다', async () => {
    vi.useFakeTimers();
    const promise = queryAppleSiliconWiredLimitBytes({
      platform: 'darwin',
      arch: 'arm64',
      execFile: hangingExecFile,
    });

    const result = await settlesAfter(promise, NATIVE_COMMAND_TIMEOUT_MS);
    expect(result.settled).toBe(true);
    expect(result.value).toBeNull();
  });

  it('osascript가 멈추면 Metal 권장 상한은 5초 뒤 null이다', async () => {
    vi.useFakeTimers();
    const promise = queryAppleSiliconMetalRecommendedBytes({
      platform: 'darwin',
      arch: 'arm64',
      execFile: hangingExecFile,
    });

    const before = await settlesAfter(promise, NATIVE_COMMAND_TIMEOUT_MS - 1);
    expect(before.settled).toBe(false);

    const after = await settlesAfter(promise, 1);
    expect(after.settled).toBe(true);
    expect(after.value).toBeNull();
  });

  it('보조 조회 4종이 병렬이라 한 명령이 멈춰도 전체가 5초 안에 끝난다', async () => {
    vi.useFakeTimers();
    const promise = probeNativeHardware({
      platform: 'linux',
      arch: 'x64',
      execFile: hangingExecFile,
      fs: createMemoryFs({}),
    });

    const result = await settlesAfter(promise, NATIVE_COMMAND_TIMEOUT_MS);
    expect(result.settled).toBe(true);
    expect(result.value).toEqual({
      nvidiaGpus: [],
      linuxAmdGpus: [],
      wiredLimitBytes: null,
      metalRecommendedBytes: null,
    });
  });

  it('명령이 제때 끝나면 타이머를 남기지 않는다', async () => {
    vi.useFakeTimers();
    await queryNvidiaSmi({
      platform: 'linux',
      arch: 'x64',
      execFile: async () => ({
        stdout: '0, NVIDIA GeForce RTX 4090, 24564, 00000000:01:00.0\n',
        stderr: '',
      }),
    });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('실제 프로세스가 SIGTERM을 무시해도 기본 execFile이 타임아웃 시점에 끝난다', async () => {
    // 재현: SIGTERM만 보내던 시절에는 자식이 스스로 끝날 때까지(여기서는 6초) 콜백이 오지 않았다.
    const script =
      "process.on('SIGTERM', () => {}); setTimeout(() => {}, 6000);";
    const startedAt = Date.now();

    await expect(
      defaultExecFile(process.execPath, ['-e', script], { timeout: 300 }),
    ).rejects.toThrow();

    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});

describe('nvidia-smi로만 잡힌 GPU의 vendor', () => {
  it('gpus.json enum 값(소문자 nvidia)으로 채운다', () => {
    const merged = mergeGpuDetections(
      [],
      [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24 * GIB,
          pciBusId: '0000:01:00.0',
        },
      ],
      [],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]?.vendor).toBe('nvidia');
  });

  it('프로필의 GpuInfo에도 소문자 vendor가 들어간다', () => {
    const profile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: SAMPLE_CATALOG,
      system: { ramBytes: 32 * GIB, cpuCores: 8, cpuModel: 'CPU', gpus: [] },
      nativeProbe: {
        nvidiaGpus: [
          {
            index: 0,
            name: 'NVIDIA GeForce RTX 4090',
            vramBytes: 24 * GIB,
            pciBusId: null,
          },
        ],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
        metalRecommendedBytes: null,
      },
    });

    expect(profile.gpus[0]?.vendor).toBe('nvidia');
  });
});

describe('같은 이름 변형 GPU를 VRAM으로 고른다', () => {
  const MIB = BYTES_PER_MIB;
  // gpus.json처럼 이름에 용량이 붙은 변형이 함께 있는 카탈로그.
  const VARIANT_CATALOG: readonly GpuCatalogEntry<string>[] = [
    {
      id: 'nvidia-rtx-4060-ti-8gb',
      name: 'NVIDIA GeForce RTX 4060 Ti 8GB',
      vendor: 'nvidia',
      vramBytes: 8 * GIB,
      bandwidthBytesPerSec: 288_000_000_000,
      memoryType: 'dedicated',
      aliases: ['GeForce RTX 4060 Ti 8GB', 'RTX 4060 Ti 8G'],
    },
    {
      id: 'nvidia-rtx-4060-ti-16gb',
      name: 'NVIDIA GeForce RTX 4060 Ti 16GB',
      vendor: 'nvidia',
      vramBytes: 16 * GIB,
      bandwidthBytesPerSec: 288_000_000_000,
      memoryType: 'dedicated',
      aliases: ['GeForce RTX 4060 Ti 16GB', 'RTX 4060 Ti 16G'],
    },
    {
      id: 'nvidia-rtx-3080-10gb',
      name: 'NVIDIA GeForce RTX 3080 10GB',
      vendor: 'nvidia',
      vramBytes: 10 * GIB,
      bandwidthBytesPerSec: 760_000_000_000,
      memoryType: 'dedicated',
      aliases: ['GeForce RTX 3080 10GB', 'RTX 3080 10G'],
    },
    {
      id: 'nvidia-rtx-3080-12gb',
      name: 'NVIDIA GeForce RTX 3080 12GB',
      vendor: 'nvidia',
      vramBytes: 12 * GIB,
      bandwidthBytesPerSec: 912_000_000_000,
      memoryType: 'dedicated',
      aliases: ['GeForce RTX 3080 12GB', 'RTX 3080 12G'],
    },
    {
      id: 'nvidia-rtx-3080-ti',
      name: 'NVIDIA GeForce RTX 3080 Ti',
      vendor: 'nvidia',
      vramBytes: 12 * GIB,
      bandwidthBytesPerSec: 912_000_000_000,
      memoryType: 'dedicated',
      aliases: ['GeForce RTX 3080 Ti'],
    },
  ];

  it('nvidia-smi가 주는 MiB 값(8188, 16380, 10240, 12288)으로 변형을 고른다', () => {
    const idOf = (name: string, vramMib: number) =>
      matchGpuCatalogEntry(name, VARIANT_CATALOG, vramMib * MIB)?.id;

    expect(idOf('NVIDIA GeForce RTX 4060 Ti', 8188)).toBe(
      'nvidia-rtx-4060-ti-8gb',
    );
    expect(idOf('NVIDIA GeForce RTX 4060 Ti', 16380)).toBe(
      'nvidia-rtx-4060-ti-16gb',
    );
    expect(idOf('NVIDIA GeForce RTX 3080', 10240)).toBe('nvidia-rtx-3080-10gb');
    expect(idOf('NVIDIA GeForce RTX 3080', 12288)).toBe('nvidia-rtx-3080-12gb');
  });

  it('VRAM을 모르면 지금처럼 null이다', () => {
    expect(matchGpuCatalogEntry('GeForce RTX 4060 Ti', VARIANT_CATALOG)).toBe(
      null,
    );
    expect(
      matchGpuCatalogEntry('GeForce RTX 4060 Ti', VARIANT_CATALOG, null),
    ).toBe(null);
    expect(
      matchGpuCatalogEntry('GeForce RTX 3080', VARIANT_CATALOG, undefined),
    ).toBe(null);
  });

  it('허용 오차 밖이면 가까운 쪽으로 억지로 붙이지 않는다', () => {
    // Windows WMI AdapterRAM은 4GiB에서 잘리므로 어느 변형과도 맞지 않는다.
    expect(
      matchGpuCatalogEntry('GeForce RTX 4060 Ti', VARIANT_CATALOG, 4 * GIB),
    ).toBe(null);
    // 10GB와 12GB 사이(11GiB)는 어느 쪽도 허용 오차 안이 아니다.
    expect(
      matchGpuCatalogEntry('GeForce RTX 3080', VARIANT_CATALOG, 11 * GIB),
    ).toBe(null);
    expect(GPU_VRAM_MATCH_TOLERANCE_RATIO).toBeGreaterThan(0);
    expect(GPU_VRAM_MATCH_TOLERANCE_RATIO).toBeLessThan(0.2);
  });

  it('이름이 하나로 정해지면 VRAM을 따지지 않고 기존처럼 매칭한다', () => {
    expect(
      matchGpuCatalogEntry('GeForce RTX 3080 Ti', VARIANT_CATALOG, 12 * GIB)
        ?.id,
    ).toBe('nvidia-rtx-3080-ti');
    expect(
      matchGpuCatalogEntry('GeForce RTX 3080 Ti', VARIANT_CATALOG)?.id,
    ).toBe('nvidia-rtx-3080-ti');
    // 용량이 이름에 있으면 VRAM이 어긋나도 이름을 따른다.
    expect(
      matchGpuCatalogEntry('GeForce RTX 4060 Ti 16GB', VARIANT_CATALOG, 8 * GIB)
        ?.id,
    ).toBe('nvidia-rtx-4060-ti-16gb');
  });

  it('프로필 생성 때 감지한 VRAM으로 변형을 골라 id와 대역폭이 채워진다', () => {
    const profile = buildHardwareProfile({
      platform: 'linux',
      arch: 'x64',
      catalog: VARIANT_CATALOG,
      system: {
        ramBytes: 32 * GIB,
        cpuCores: 8,
        cpuModel: 'CPU',
        gpus: [
          {
            name: 'NVIDIA GeForce RTX 3080',
            vendor: 'nvidia',
            vramBytes: 12288 * MIB,
            vramDynamic: false,
          },
        ],
      },
      nativeProbe: {
        nvidiaGpus: [],
        linuxAmdGpus: [],
        wiredLimitBytes: null,
        metalRecommendedBytes: null,
      },
    });

    expect(profile.gpus[0]?.id).toBe('nvidia-rtx-3080-12gb');
    expect(profile.bandwidthBytesPerSec).toBe(912_000_000_000);
    expect(profile.availableBytes).toBe(12288 * MIB);
  });
});

describe('Windows WMI vramDynamic(VideoMemoryType 2 = Unknown) 처리', () => {
  const INTEL_IGPU: SystemGpuInput = {
    name: 'Intel(R) UHD Graphics 770',
    vendor: 'intel',
    vramBytes: 128 * BYTES_PER_MIB,
    vramDynamic: true,
  };

  it.each<[string, string]>([
    ['Intel(R) Iris(R) Xe Graphics', 'intel'],
    ['Intel(R) Arc(TM) Graphics', 'intel'],
    ['Intel(R) Arc(TM) 140V GPU', 'intel'],
    ['AMD Radeon(TM) Graphics', 'amd'],
    ['AMD Radeon(TM) 780M Graphics', 'amd'],
  ])(
    '내장 GPU "%s"는 vramDynamic 없이도 이름 규칙으로 통합 처리한다',
    (name, vendor) => {
      const profile = buildProfileFromGpus({
        platform: 'win32',
        ramBytes: 16 * GIB,
        gpus: [{ name, vendor, vramBytes: 2 * GIB, vramDynamic: true }],
      });

      expect(profile.memoryType).toBe('cpu_only');
      expect(profile.confidence).toBe('detected');
      expect(profile.gpus[0]?.memoryType).toBe('unified');
    },
  );

  it('WMI가 vramDynamic으로 표시한 AMD 외장 GPU를 외장으로 고르고 내장 GPU는 이름으로 통합 처리한다', () => {
    const profile = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 32 * GIB,
      gpus: [
        INTEL_IGPU,
        {
          name: 'AMD Radeon RX 7900 XT',
          vendor: 'amd',
          vramBytes: 20 * GIB,
          vramDynamic: true,
        },
      ],
    });

    expect(profile.memoryType).toBe('dedicated');
    expect(profile.confidence).toBe('detected');
    expect(profile.availableBytes).toBe(20 * GIB);
    expect(profile.bandwidthBytesPerSec).toBe(800_000_000_000);
    expect(profile.gpus.map((gpu) => gpu.memoryType)).toEqual([
      'unified',
      'dedicated',
    ]);
    expect(profile.gpus[0]?.vramBytes).toBeNull();
    expect(profile.gpus[1]?.id).toBe(7);
  });

  it('기준 데이터에 없는 Intel Arc 외장 GPU도 이름 규칙으로 외장으로 고른다(제조사 대소문자 무시)', () => {
    const profile = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 32 * GIB,
      gpus: [
        { ...INTEL_IGPU, vendor: 'Intel' },
        {
          name: 'Intel(R) Arc(TM) A770 Graphics',
          vendor: 'Intel',
          vramBytes: 16 * GIB,
          vramDynamic: true,
        },
      ],
    });

    expect(profile.memoryType).toBe('dedicated');
    expect(profile.confidence).toBe('detected');
    expect(profile.availableBytes).toBe(16 * GIB);
    expect(profile.bandwidthBytesPerSec).toBeNull();
    expect(profile.gpus[0]?.memoryType).toBe('unified');
    expect(profile.gpus[1]?.memoryType).toBe('dedicated');
  });

  it('systeminformation의 nvidia-smi 병합이 빠진 NVIDIA GPU도 이름으로 합쳐 두 번 나오지 않는다', () => {
    const profile = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 64 * GIB,
      gpus: [
        {
          // AdapterRAM uint32 상한에 걸린 값
          name: 'NVIDIA GeForce RTX 4090',
          vendor: 'nvidia',
          vramBytes: 4 * GIB,
          vramDynamic: true,
        },
      ],
      nvidiaGpus: [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090',
          vramBytes: 24 * GIB,
          pciBusId: '00000000:01:00.0',
        },
      ],
    });

    expect(profile.gpus).toHaveLength(1);
    expect(profile.gpus[0]?.vramBytes).toBe(24 * GIB);
    expect(profile.memoryType).toBe('dedicated');
    expect(profile.availableBytes).toBe(24 * GIB);
  });

  it('VRAM을 알 수 없는 가상 GPU(호스트 GPU 이름만 보임)는 외장 후보로 남아 partial로 보정을 유도한다', () => {
    const profile = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 8 * GIB,
      gpus: [
        {
          // 제조사가 "Microsoft"여도 system-info가 GPU 이름으로 nvidia로 정규화해 넘긴다.
          name: 'NVIDIA GeForce RTX 4060',
          vendor: 'nvidia',
          vramBytes: null,
          vramDynamic: true,
        },
      ],
    });

    expect(profile.memoryType).toBe('cpu_only');
    expect(profile.confidence).toBe('partial');
    expect(profile.gpus[0]?.memoryType).toBe('dedicated');
    expect(profile.gpus[0]?.vramBytes).toBeNull();
  });

  it.each<[string, SystemGpuInput]>([
    [
      '원격 디스플레이',
      {
        name: 'Microsoft Remote Display Adapter',
        vendor: 'Microsoft Corporation',
        vramBytes: null,
        vramDynamic: true,
      },
    ],
    [
      'Hyper-V',
      {
        name: 'Microsoft Hyper-V Video',
        vendor: 'Microsoft Corporation',
        vramBytes: 8 * BYTES_PER_MIB,
        vramDynamic: true,
      },
    ],
    [
      'VMware',
      {
        name: 'VMware SVGA 3D',
        vendor: 'VMware, Inc.',
        vramBytes: 128 * BYTES_PER_MIB,
        vramDynamic: true,
      },
    ],
    [
      '서버 관리용',
      {
        name: 'ASPEED Graphics Family(WDDM)',
        vendor: 'ASPEED Technology, Inc.',
        vramBytes: 64 * BYTES_PER_MIB,
        vramDynamic: true,
      },
    ],
    [
      'Adreno',
      {
        name: 'Qualcomm(R) Adreno(TM) X1-85 GPU',
        vendor: 'Qualcomm Technologies Inc',
        vramBytes: 2 * GIB,
        vramDynamic: true,
      },
    ],
  ])(
    '%s 어댑터는 WMI 값대로 외장 후보에서 빠져 작은 VRAM의 dedicated가 되지 않는다',
    (_label, adapter) => {
      const profile = buildProfileFromGpus({
        platform: 'win32',
        ramBytes: 16 * GIB,
        gpus: [adapter],
      });

      expect(profile.memoryType).toBe('cpu_only');
      expect(profile.confidence).toBe('detected');
      expect(profile.gpus[0]?.memoryType).toBe('unified');
      expect(profile.gpus[0]?.vramBytes).toBeNull();
    },
  );

  it('내장 GPU만 있는 PC에 원격 접속해도 partial이 되지 않는다', () => {
    const profile = buildProfileFromGpus({
      platform: 'win32',
      ramBytes: 16 * GIB,
      gpus: [
        INTEL_IGPU,
        {
          name: 'Microsoft Remote Display Adapter',
          vendor: 'Microsoft Corporation',
          vramBytes: null,
          vramDynamic: true,
        },
      ],
    });

    expect(profile.memoryType).toBe('cpu_only');
    expect(profile.confidence).toBe('detected');
  });

  it.each<NodeJS.Platform>(['darwin', 'linux'])(
    '%s에서는 vramDynamic을 바꾸지 않는다',
    (platform) => {
      const profile = buildProfileFromGpus({
        platform,
        ramBytes: 32 * GIB,
        gpus: [
          {
            name: 'AMD Radeon RX 7900 XT',
            vendor: 'amd',
            vramBytes: 20 * GIB,
            vramDynamic: true,
          },
        ],
      });

      expect(profile.memoryType).toBe('cpu_only');
      expect(profile.gpus[0]?.memoryType).toBe('unified');
    },
  );
});
