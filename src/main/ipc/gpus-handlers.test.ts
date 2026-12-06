import { describe, expect, it } from 'vitest';
import { loadGpus, type SeedGpu } from '../seed/gpus';
import { createGpusHandlers, GPU_QUERY_MAX_LENGTH } from './gpus-handlers';

const BYTES_PER_GIB = 1_073_741_824;

const RTX_4090: SeedGpu = {
  id: 'nvidia-rtx-4090',
  name: 'NVIDIA GeForce RTX 4090',
  vendor: 'nvidia',
  vramBytes: 24 * BYTES_PER_GIB,
  bandwidthBytesPerSec: 1_008_000_000_000,
  memoryType: 'dedicated',
  aliases: ['GeForce RTX 4090', 'RTX 4090 Founders Edition'],
};

const RX_7900_XTX: SeedGpu = {
  id: 'amd-rx-7900-xtx',
  name: 'AMD Radeon RX 7900 XTX',
  vendor: 'amd',
  vramBytes: 24 * BYTES_PER_GIB,
  bandwidthBytesPerSec: 960_000_000_000,
  memoryType: 'dedicated',
  aliases: ['Radeon RX 7900 XTX'],
};

const M4_PRO: SeedGpu = {
  id: 'apple-m4-pro',
  name: 'Apple M4 Pro',
  vendor: 'apple',
  vramBytes: null,
  bandwidthBytesPerSec: 273_000_000_000,
  memoryType: 'unified',
  aliases: [],
};

const IRIS_XE: SeedGpu = {
  id: 'intel-iris-xe',
  name: 'Intel Iris Xe Graphics',
  vendor: 'intel',
  vramBytes: null,
  bandwidthBytesPerSec: null,
  memoryType: 'unified',
  aliases: ['Intel(R) Iris(R) Xe Graphics'],
};

const CATALOG = [RTX_4090, RX_7900_XTX, M4_PRO, IRIS_XE];

function idsOf(
  result: Awaited<ReturnType<ReturnType<typeof createGpusHandlers>['list']>>,
) {
  if (!result.ok) {
    throw new Error(`성공 응답이어야 합니다: ${result.code}`);
  }
  return result.data.items.map((item) => item.id);
}

describe('gpus:list', () => {
  const handlers = createGpusHandlers(() => CATALOG);

  it.each([[undefined], [{}], [{ q: undefined }], [{ q: '' }], [{ q: '   ' }]])(
    '입력 %j는 기준 데이터 순서 그대로 전체 목록을 돌려준다',
    async (raw) => {
      expect(idsOf(await handlers.list(raw))).toEqual([
        'nvidia-rtx-4090',
        'amd-rx-7900-xtx',
        'apple-m4-pro',
        'intel-iris-xe',
      ]);
    },
  );

  it('이름 일부로 찾는다', async () => {
    expect(idsOf(await handlers.list({ q: '7900' }))).toEqual([
      'amd-rx-7900-xtx',
    ]);
    expect(idsOf(await handlers.list({ q: 'radeon' }))).toEqual([
      'amd-rx-7900-xtx',
    ]);
  });

  it('대소문자를 구분하지 않는다', async () => {
    expect(idsOf(await handlers.list({ q: 'GEFORCE rtx' }))).toEqual([
      'nvidia-rtx-4090',
    ]);
    expect(idsOf(await handlers.list({ q: 'apple m4 PRO' }))).toEqual([
      'apple-m4-pro',
    ]);
  });

  it('검색어 앞뒤 공백은 무시한다', async () => {
    expect(idsOf(await handlers.list({ q: '  m4 pro  ' }))).toEqual([
      'apple-m4-pro',
    ]);
  });

  it('대표 이름에 없고 별칭에만 있는 문구로도 찾는다', async () => {
    expect(idsOf(await handlers.list({ q: 'founders' }))).toEqual([
      'nvidia-rtx-4090',
    ]);
    expect(idsOf(await handlers.list({ q: 'Intel(R) Iris(R)' }))).toEqual([
      'intel-iris-xe',
    ]);
  });

  it('여러 항목이 걸리면 기준 데이터 순서를 유지한다', async () => {
    expect(idsOf(await handlers.list({ q: 'a' }))).toEqual([
      'nvidia-rtx-4090',
      'amd-rx-7900-xtx',
      'apple-m4-pro',
      'intel-iris-xe',
    ]);
    expect(idsOf(await handlers.list({ q: 'xt' }))).toEqual([
      'amd-rx-7900-xtx',
    ]);
  });

  it('일치하는 GPU가 없으면 빈 목록을 돌려준다', async () => {
    await expect(handlers.list({ q: 'voodoo' })).resolves.toEqual({
      ok: true,
      data: { items: [] },
    });
  });

  it('응답에는 GpuInfo 필드만 있고 별칭은 없다', async () => {
    const result = await handlers.list({ q: '4090' });

    expect(result).toEqual({
      ok: true,
      data: {
        items: [
          {
            id: 'nvidia-rtx-4090',
            name: 'NVIDIA GeForce RTX 4090',
            vendor: 'nvidia',
            vramBytes: 24 * BYTES_PER_GIB,
            bandwidthBytesPerSec: 1_008_000_000_000,
            memoryType: 'dedicated',
          },
        ],
      },
    });
  });

  it('통합 메모리 GPU는 vramBytes가, 대역폭을 모르면 bandwidthBytesPerSec가 null이다', async () => {
    const result = await handlers.list({ q: 'iris' });

    expect(result).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            id: 'intel-iris-xe',
            vramBytes: null,
            bandwidthBytesPerSec: null,
            memoryType: 'unified',
          },
        ],
      },
    });
  });

  it(`검색어는 ${GPU_QUERY_MAX_LENGTH}자까지 받는다`, async () => {
    const result = await handlers.list({ q: 'a'.repeat(GPU_QUERY_MAX_LENGTH) });

    expect(result).toEqual({ ok: true, data: { items: [] } });
  });

  it.each([
    [null],
    [[]],
    ['rtx'],
    [{ q: 1 }],
    [{ q: null }],
    [{ q: 'a'.repeat(GPU_QUERY_MAX_LENGTH + 1) }],
    [{ q: 'rtx', extra: true }],
  ])('잘못된 입력 %j는 VALIDATION_ERROR', async (raw) => {
    await expect(handlers.list(raw)).resolves.toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });

  it('기준 데이터를 읽지 못하면 INTERNAL_ERROR', async () => {
    const broken = createGpusHandlers(() => {
      throw new Error('gpus.json 검증 실패');
    });

    await expect(broken.list({})).resolves.toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('gpus:list 번들 데이터', () => {
  const handlers = createGpusHandlers(loadGpus);

  it('검색어 없이 번들 GPU 전체를 돌려준다', async () => {
    const result = await handlers.list(undefined);

    expect(idsOf(result)).toEqual(loadGpus().map((gpu) => gpu.id));
  });

  it('직접 선택 화면에서 내장 GPU도 찾을 수 있다', async () => {
    expect(idsOf(await handlers.list({ q: '780M' }))).toEqual([
      'amd-radeon-780m',
    ]);
    expect(idsOf(await handlers.list({ q: 'iris xe' }))).toEqual([
      'intel-iris-xe',
    ]);
    expect(idsOf(await handlers.list({ q: 'Arc(TM) Graphics' }))).toEqual([
      'intel-arc-graphics-xe-lpg',
    ]);
  });
});
