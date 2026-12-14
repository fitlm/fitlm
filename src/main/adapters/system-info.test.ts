import { describe, expect, it, vi } from 'vitest';
import {
  buildHardwareProfile,
  mergeGpuDetections,
  type NativeProbeResult,
} from './hardware-native';
import {
  SystemInfoError,
  UNKNOWN_CPU_MODEL,
  UNKNOWN_GPU_NAME,
  formatCpuModel,
  normalizeGpuVendor,
  readBasicSystemHardware,
  readSystemHardware,
  vramMibToBytes,
  type SystemInfoCpu,
  type SystemInfoDeps,
  type SystemInfoGraphicsController,
} from './system-info';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

type GraphicsFn = SystemInfoDeps['graphics'];
type MemFn = SystemInfoDeps['mem'];
type CpuFn = SystemInfoDeps['cpu'];

function createDeps(
  overrides: {
    controllers?: readonly SystemInfoGraphicsController[];
    total?: number;
    cpu?: SystemInfoCpu;
  } = {},
): SystemInfoDeps {
  return {
    graphics: vi.fn<GraphicsFn>(async () => ({
      controllers: overrides.controllers ?? [],
    })),
    mem: vi.fn<MemFn>(async () => ({ total: overrides.total ?? 16 * GIB })),
    cpu: vi.fn<CpuFn>(async () => ({
      manufacturer: 'Intel',
      brand: 'Core™ i7-12700K',
      cores: 20,
      physicalCores: 12,
      ...overrides.cpu,
    })),
  };
}

function emptyProbe(): NativeProbeResult {
  return {
    nvidiaGpus: [],
    linuxAmdGpus: [],
    wiredLimitBytes: null,
    metalRecommendedBytes: null,
  };
}

describe('system-info 어댑터', () => {
  describe('normalizeGpuVendor', () => {
    it.each([
      ['NVIDIA Corporation', 'nvidia'],
      ['NVIDIA', 'nvidia'],
      ['Advanced Micro Devices, Inc. [AMD/ATI]', 'amd'],
      ['Advanced Micro Devices, Inc.', 'amd'],
      ['ATI Technologies Inc.', 'amd'],
      ['AMD', 'amd'],
      ['Intel Corporation', 'intel'],
      ['Intel(R) Corporation', 'intel'],
      ['Intel', 'intel'],
      ['Apple', 'apple'],
      ['Apple Inc.', 'apple'],
    ])('제조사 "%s"를 "%s"로 바꾼다', (vendor, expected) => {
      expect(normalizeGpuVendor(vendor)).toBe(expected);
    });

    it('대소문자와 앞뒤 공백을 무시한다', () => {
      expect(normalizeGpuVendor('  nvidia corporation \n')).toBe('nvidia');
    });

    it.each([
      'ASPEED Technology, Inc.',
      'VMware, Inc.',
      'Microsoft Corporation',
      'Qualcomm Technologies Inc',
      'Matrox Electronics Systems Ltd.',
    ])('알 수 없는 제조사 "%s"는 원문을 그대로 돌려준다', (vendor) => {
      expect(normalizeGpuVendor(vendor, 'Basic Display Adapter')).toBe(vendor);
    });

    it('알 수 없는 제조사의 앞뒤 공백만 제거한다', () => {
      expect(normalizeGpuVendor('  ASPEED Technology, Inc.  ')).toBe(
        'ASPEED Technology, Inc.',
      );
    });

    it('제조사가 비어 있으면 GPU 이름으로 보조 판정한다', () => {
      expect(normalizeGpuVendor('', 'GeForce RTX 4060 Laptop GPU')).toBe(
        'nvidia',
      );
      expect(normalizeGpuVendor('', 'Radeon RX 7900 XTX')).toBe('amd');
      expect(normalizeGpuVendor(undefined, 'Arc A770')).toBe('intel');
      expect(normalizeGpuVendor(null, 'Apple M2 Pro')).toBe('apple');
    });

    it('제조사 문자열이 있으면 GPU 이름보다 우선한다', () => {
      expect(normalizeGpuVendor('Intel Corporation', 'Radeon Graphics')).toBe(
        'intel',
      );
    });

    it('제조사도 이름도 판정할 수 없으면 빈 문자열을 돌려준다', () => {
      expect(normalizeGpuVendor('', 'Microsoft Basic Display Adapter')).toBe(
        '',
      );
      expect(normalizeGpuVendor(undefined)).toBe('');
    });

    it('단어 일부만 겹치는 이름은 다른 제조사로 보지 않는다', () => {
      // "Nationwide"의 "ati", "Intelligent"의 "intel"처럼 단어 안에 끼어 있어도 오판하면 안 된다.
      expect(normalizeGpuVendor('Nationwide Graphics Inc.')).toBe(
        'Nationwide Graphics Inc.',
      );
      expect(normalizeGpuVendor('Intelligent Display Co.')).toBe(
        'Intelligent Display Co.',
      );
      expect(normalizeGpuVendor('Samsung Electronics', 'Xclipse 940')).toBe(
        'Samsung Electronics',
      );
    });
  });

  describe('vramMibToBytes', () => {
    it('MiB를 정수 바이트로 바꾼다', () => {
      expect(vramMibToBytes(8192)).toBe(8 * GIB);
      expect(vramMibToBytes(1)).toBe(MIB);
    });

    it('Windows AdapterRAM 변환처럼 소수 MiB는 가까운 정수 바이트로 반올림한다', () => {
      // 4294967295 / 1024 / 1024 (uint32 최댓값을 MiB로 나눈 값)
      expect(vramMibToBytes(4294967295 / MIB)).toBe(4294967295);
      expect(Number.isInteger(vramMibToBytes(1234.5678))).toBe(true);
    });

    it.each([0, -1, -4096, Number.NaN, Infinity, -Infinity, null, undefined])(
      '%s는 null이다',
      (value) => {
        expect(vramMibToBytes(value)).toBeNull();
      },
    );

    it('바이트로 바꾸면 0이 되는 값과 안전 정수를 넘는 값은 null이다', () => {
      expect(vramMibToBytes(1e-9)).toBeNull();
      expect(vramMibToBytes(1e300)).toBeNull();
    });
  });

  describe('formatCpuModel', () => {
    it('제조사와 brand를 이어 붙인다', () => {
      expect(formatCpuModel('Intel', 'Core™ i7-12700K')).toBe(
        'Intel Core™ i7-12700K',
      );
      expect(formatCpuModel('AMD', 'Ryzen 7 5800X 8-Core Processor')).toBe(
        'AMD Ryzen 7 5800X 8-Core Processor',
      );
      expect(formatCpuModel('Apple', 'M2 Pro')).toBe('Apple M2 Pro');
    });

    it('brand에 제조사명이 이미 있으면(대소문자 무시) 중복하지 않는다', () => {
      expect(formatCpuModel('AMD', 'AMD Ryzen 5 5600')).toBe(
        'AMD Ryzen 5 5600',
      );
      expect(formatCpuModel('amd', 'AMD Ryzen 5 5600')).toBe(
        'AMD Ryzen 5 5600',
      );
    });

    it('연속 공백을 하나로 줄이고 앞뒤 공백을 제거한다', () => {
      expect(formatCpuModel(' Intel ', '  Xeon®   E5-2680 v4 ')).toBe(
        'Intel Xeon® E5-2680 v4',
      );
    });

    it('systeminformation의 기본값 unknown은 없는 값으로 본다', () => {
      expect(formatCpuModel('AMD', 'unknown')).toBe('AMD');
      expect(formatCpuModel('unknown', 'Ryzen 5 5600')).toBe('Ryzen 5 5600');
      expect(formatCpuModel('unknown', 'unknown')).toBe(UNKNOWN_CPU_MODEL);
      expect(formatCpuModel(null, undefined)).toBe(UNKNOWN_CPU_MODEL);
    });
  });

  describe('readSystemHardware', () => {
    it('GPU·RAM·CPU를 SystemHardwareInput으로 바꾼다', async () => {
      const deps = createDeps({
        total: 32 * GIB,
        controllers: [
          {
            vendor: 'NVIDIA Corporation',
            model: 'NVIDIA GeForce RTX 4070',
            vram: 12288,
            vramDynamic: false,
            busAddress: '01:00.0',
          },
          {
            vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
            model: 'Raphael',
            vram: 512,
            vramDynamic: true,
            busAddress: '0000:0e:00.0',
          },
        ],
      });

      await expect(readSystemHardware(deps)).resolves.toEqual({
        gpus: [
          {
            name: 'NVIDIA GeForce RTX 4070',
            vendor: 'nvidia',
            vramBytes: 12 * GIB,
            vramDynamic: false,
            pciBusId: '0000:01:00.0',
          },
          {
            name: 'Raphael',
            vendor: 'amd',
            vramBytes: 512 * MIB,
            vramDynamic: true,
            pciBusId: '0000:0e:00.0',
          },
        ],
        ramBytes: 32 * GIB,
        cpuCores: 12,
        cpuModel: 'Intel Core™ i7-12700K',
      });
      expect(deps.graphics).toHaveBeenCalledTimes(1);
      expect(deps.mem).toHaveBeenCalledTimes(1);
      expect(deps.cpu).toHaveBeenCalledTimes(1);
    });

    describe('GPU 변환', () => {
      async function readFirstGpu(controller: SystemInfoGraphicsController) {
        const result = await readSystemHardware(
          createDeps({ controllers: [controller] }),
        );
        return result.gpus[0];
      }

      it('nvidia-smi가 채운 name이 있으면 model보다 먼저 쓴다', async () => {
        const gpu = await readFirstGpu({
          vendor: 'NVIDIA Corporation',
          model: 'GA102 [GeForce RTX 3090]',
          name: 'NVIDIA GeForce RTX 3090',
        });
        expect(gpu.name).toBe('NVIDIA GeForce RTX 3090');
      });

      it('name이 없으면 model을, 둘 다 없으면 제조사 원문을, 그것도 없으면 기본 이름을 쓴다', async () => {
        expect(
          (await readFirstGpu({ vendor: 'Intel', model: ' UHD 770 ' })).name,
        ).toBe('UHD 770');
        expect((await readFirstGpu({ vendor: 'ASPEED', model: '' })).name).toBe(
          'ASPEED',
        );
        expect((await readFirstGpu({ vendor: '', model: '' })).name).toBe(
          UNKNOWN_GPU_NAME,
        );
      });

      it('알 수 없는 제조사의 GPU도 버리지 않고 원문 제조사를 유지한다', async () => {
        const result = await readSystemHardware(
          createDeps({
            controllers: [
              {
                vendor: 'Microsoft Corporation',
                model: 'Microsoft Basic Display Adapter',
                vram: 0,
                vramDynamic: false,
              },
              {
                vendor: 'NVIDIA',
                model: 'NVIDIA GeForce RTX 4090',
                vram: 24576,
                vramDynamic: false,
              },
            ],
          }),
        );
        expect(result.gpus).toHaveLength(2);
        expect(result.gpus[0]).toMatchObject({
          name: 'Microsoft Basic Display Adapter',
          vendor: 'Microsoft Corporation',
          vramBytes: null,
        });
        expect(result.gpus[1].vendor).toBe('nvidia');
      });

      it('제조사가 비어 있으면 GPU 이름으로 제조사를 정한다', async () => {
        const gpu = await readFirstGpu({
          vendor: '',
          model: 'AMD Radeon RX 6800 XT',
        });
        expect(gpu.vendor).toBe('amd');
      });

      it('VRAM이 0·음수·없음이면 vramBytes가 null이다', async () => {
        for (const vram of [0, -128, Number.NaN, null, undefined]) {
          const gpu = await readFirstGpu({ vendor: 'AMD', model: 'X', vram });
          expect(gpu.vramBytes).toBeNull();
        }
      });

      it('vramDynamic은 받은 값을 그대로 넘기고 없으면 false로 둔다', async () => {
        expect(
          (await readFirstGpu({ vendor: 'AMD', model: 'X', vramDynamic: true }))
            .vramDynamic,
        ).toBe(true);
        expect(
          (
            await readFirstGpu({
              vendor: 'AMD',
              model: 'X',
              vramDynamic: false,
            })
          ).vramDynamic,
        ).toBe(false);
        expect(
          (await readFirstGpu({ vendor: 'AMD', model: 'X' })).vramDynamic,
        ).toBe(false);
      });

      it('busAddress를 PCI Bus ID 형식으로 맞추고 없거나 잘못되면 null이다', async () => {
        const cases: [string | null | undefined, string | null][] = [
          ['01:00.0', '0000:01:00.0'],
          ['00000000:01:00.0', '0000:01:00.0'],
          ['0000:0E:00.0', '0000:0e:00.0'],
          ['', null],
          ['not-a-bus-id', null],
          [null, null],
          [undefined, null],
        ];
        for (const [busAddress, expected] of cases) {
          const gpu = await readFirstGpu({
            vendor: 'AMD',
            model: 'X',
            busAddress,
          });
          expect(gpu.pciBusId).toBe(expected);
        }
      });

      it('컨트롤러가 없으면 빈 배열이다', async () => {
        const result = await readSystemHardware(createDeps());
        expect(result.gpus).toEqual([]);
      });
    });

    describe('CPU 변환', () => {
      it('cpuCores는 물리 코어 수를 쓴다', async () => {
        const result = await readSystemHardware(
          createDeps({ cpu: { physicalCores: 8, cores: 16 } }),
        );
        expect(result.cpuCores).toBe(8);
      });

      it('물리 코어 수가 0·없음·NaN이면 논리 코어 수로 대체한다', async () => {
        for (const physicalCores of [0, undefined, null, Number.NaN]) {
          const result = await readSystemHardware(
            createDeps({ cpu: { physicalCores, cores: 6 } }),
          );
          expect(result.cpuCores).toBe(6);
        }
      });

      it('소수 코어 수는 내림한다', async () => {
        const result = await readSystemHardware(
          createDeps({ cpu: { physicalCores: 2.5 } }),
        );
        expect(result.cpuCores).toBe(2);
      });

      it('코어 수를 하나도 알 수 없으면 SystemInfoError(cpu)를 던진다', async () => {
        const error = await readSystemHardware(
          createDeps({ cpu: { physicalCores: 0, cores: 0 } }),
        ).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(SystemInfoError);
        expect(error).toMatchObject({ source: 'cpu' });
      });

      it('cpuModel은 제조사와 brand를 합치고 모르면 기본 이름을 쓴다', async () => {
        const known = await readSystemHardware(
          createDeps({
            cpu: {
              manufacturer: 'AMD',
              brand: 'Ryzen 9 7950X 16-Core Processor',
            },
          }),
        );
        expect(known.cpuModel).toBe('AMD Ryzen 9 7950X 16-Core Processor');

        const unknown = await readSystemHardware(
          createDeps({ cpu: { manufacturer: 'unknown', brand: 'unknown' } }),
        );
        expect(unknown.cpuModel).toBe(UNKNOWN_CPU_MODEL);
      });
    });

    describe('실패 처리', () => {
      it('RAM 값이 0·음수·NaN·없음이면 SystemInfoError(mem)를 던진다', async () => {
        for (const total of [0, -1, Number.NaN, Infinity, undefined]) {
          const deps = createDeps();
          deps.mem = vi.fn<MemFn>(async () => ({ total }));
          const error = await readSystemHardware(deps).catch(
            (caught: unknown) => caught,
          );
          expect(error).toBeInstanceOf(SystemInfoError);
          expect(error).toMatchObject({ source: 'mem' });
        }
      });

      it('mem()이 실패하면 원인을 cause에 담아 SystemInfoError(mem)를 던진다', async () => {
        const cause = new Error('/proc/meminfo 읽기 실패');
        const deps = createDeps();
        deps.mem = vi.fn<MemFn>(async () => {
          throw cause;
        });
        const error = await readSystemHardware(deps).catch(
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(SystemInfoError);
        expect(error).toMatchObject({ source: 'mem', cause });
      });

      it('cpu()가 실패하면 원인을 cause에 담아 SystemInfoError(cpu)를 던진다', async () => {
        const cause = new Error('sysctl 실행 실패');
        const deps = createDeps();
        deps.cpu = vi.fn<CpuFn>(async () => {
          throw cause;
        });
        const error = await readSystemHardware(deps).catch(
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(SystemInfoError);
        expect(error).toMatchObject({ source: 'cpu', cause });
      });

      it('mem()과 cpu()가 모두 실패해도 SystemInfoError 하나로 끝난다', async () => {
        const deps = createDeps();
        deps.mem = vi.fn<MemFn>(async () => {
          throw new Error('mem 실패');
        });
        deps.cpu = vi.fn<CpuFn>(async () => {
          throw new Error('cpu 실패');
        });
        await expect(readSystemHardware(deps)).rejects.toBeInstanceOf(
          SystemInfoError,
        );
      });

      it('graphics()가 실패해도 GPU 없이 RAM·CPU는 돌려준다', async () => {
        const deps = createDeps({ total: 8 * GIB });
        deps.graphics = vi.fn<GraphicsFn>(async () => {
          throw new Error('lspci 실행 실패');
        });
        await expect(readSystemHardware(deps)).resolves.toEqual({
          gpus: [],
          ramBytes: 8 * GIB,
          cpuCores: 12,
          cpuModel: 'Intel Core™ i7-12700K',
        });
      });

      it('graphics()가 null(BSD·SunOS)이거나 controllers가 없으면 빈 배열이다', async () => {
        const nullDeps = createDeps();
        nullDeps.graphics = vi.fn<GraphicsFn>(async () => null);
        expect((await readSystemHardware(nullDeps)).gpus).toEqual([]);

        const emptyDeps = createDeps();
        emptyDeps.graphics = vi.fn<GraphicsFn>(async () => ({}));
        expect((await readSystemHardware(emptyDeps)).gpus).toEqual([]);
      });
    });

    describe('hardware-native와의 연결', () => {
      it('Windows 외장 NVIDIA와 AMD 출력이 buildHardwareProfile에서 dedicated로 판정된다', async () => {
        const system = await readSystemHardware(
          createDeps({
            total: 32 * GIB,
            controllers: [
              {
                vendor: 'NVIDIA',
                model: 'NVIDIA GeForce RTX 4080',
                vram: 16384,
                vramDynamic: false,
              },
              {
                vendor: 'Advanced Micro Devices, Inc.',
                model: 'AMD Radeon RX 7600',
                vram: 8192,
                vramDynamic: false,
              },
            ],
          }),
        );

        const profile = buildHardwareProfile({
          system,
          nativeProbe: emptyProbe(),
          catalog: [],
          platform: 'win32',
          arch: 'x64',
        });

        expect(profile.memoryType).toBe('dedicated');
        expect(profile.availableBytes).toBe(16 * GIB);
        expect(profile.confidence).toBe('detected');
        expect(profile.gpus.map((gpu) => gpu.vendor)).toEqual([
          'nvidia',
          'amd',
        ]);
      });

      it('Linux lspci의 busAddress(01:00.0)가 sysfs·nvidia-smi의 도메인 포함 형식과 매칭된다', async () => {
        const system = await readSystemHardware(
          createDeps({
            controllers: [
              {
                vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
                model: 'Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]',
                // lspci BAR 크기라 실제 VRAM이 아니다.
                vram: 256,
                vramDynamic: false,
                busAddress: '03:00.0',
              },
            ],
          }),
        );

        const merged = mergeGpuDetections(
          system.gpus,
          [],
          [
            {
              cardName: 'card1',
              vramBytes: 16 * GIB,
              pciBusId: '0000:03:00.0',
            },
          ],
        );

        expect(merged).toHaveLength(1);
        expect(merged[0].vramBytes).toBe(16 * GIB);
      });
    });
  });
});

describe('readBasicSystemHardware (F3-3 대체 조회)', () => {
  it('node:os 값으로 GPU 없는 입력을 만든다', () => {
    const input = readBasicSystemHardware({
      totalmem: () => 16 * GIB,
      cpus: () => [{ model: ' Test CPU ' }, { model: ' Test CPU ' }],
    });

    expect(input).toEqual({
      gpus: [],
      ramBytes: 16 * GIB,
      cpuCores: 2,
      cpuModel: 'Test CPU',
    });
  });

  it('CPU 모델명이 비어 있으면 표시용 이름을 쓴다', () => {
    const input = readBasicSystemHardware({
      totalmem: () => GIB,
      cpus: () => [{ model: '' }],
    });

    expect(input.cpuModel).toBe(UNKNOWN_CPU_MODEL);
  });

  it('RAM이나 CPU를 읽지 못하면 SystemInfoError를 던진다', () => {
    expect(() =>
      readBasicSystemHardware({
        totalmem: () => 0,
        cpus: () => [{ model: 'x' }],
      }),
    ).toThrow(SystemInfoError);
    expect(() =>
      readBasicSystemHardware({ totalmem: () => GIB, cpus: () => [] }),
    ).toThrow(SystemInfoError);
  });
});
