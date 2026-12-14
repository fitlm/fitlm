import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { log } from '../logger';
import {
  HardwareConsentError,
  HardwareDetectError,
  HardwareOverrideError,
  type HardwareDetector,
} from '../services/hardware-detect';
import type { HardwareProfile } from '../../shared/ipc';
import { createHardwareHandlers } from './hardware-handlers';

const GIB = 1024 ** 3;

const PROFILE: HardwareProfile = {
  gpus: [
    {
      id: 'nvidia-rtx-4090',
      name: 'NVIDIA GeForce RTX 4090',
      vendor: 'nvidia',
      vramBytes: 24 * GIB,
      bandwidthBytesPerSec: 1_008_000_000_000,
      memoryType: 'dedicated',
    },
  ],
  memoryType: 'dedicated',
  availableBytes: 24 * GIB,
  bandwidthBytesPerSec: 1_008_000_000_000,
  ramBytes: 64 * GIB,
  cpuCores: 16,
  cpuModel: 'AMD Ryzen 9 7950X',
  os: 'win32',
  confidence: 'detected',
};

const MANUAL_PROFILE: HardwareProfile = {
  ...PROFILE,
  availableBytes: 12 * GIB,
  confidence: 'manual',
};

function createDetector(
  impl: HardwareDetector['detect'] = async () => PROFILE,
) {
  return {
    detect: vi.fn<HardwareDetector['detect']>(impl),
    saveOverride: vi.fn<HardwareDetector['saveOverride']>(
      async () => MANUAL_PROFILE,
    ),
    refreshInBackground: vi.fn<HardwareDetector['refreshInBackground']>(
      async () => undefined,
    ),
    getConsent: vi.fn<HardwareDetector['getConsent']>(() => true),
    setConsent: vi.fn<HardwareDetector['setConsent']>(),
  };
}

describe('hardware:detect', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorLog = vi.spyOn(log, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('입력 검증', () => {
    it.each([
      ['문자열 force', { force: 'yes' }],
      ['숫자 force', { force: 1 }],
      ['null', null],
      ['문자열', 'force'],
      ['배열', [true]],
      ['알 수 없는 키', { force: true, extra: 1 }],
    ])('%s는 VALIDATION_ERROR이고 감지하지 않는다', async (_label, raw) => {
      const detector = createDetector();
      const handlers = createHardwareHandlers(detector);

      const result = await handlers.detect(raw);

      expect(result).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(detector.detect).not.toHaveBeenCalled();
    });

    it('DB가 없어도 잘못된 입력은 먼저 VALIDATION_ERROR다', async () => {
      const handlers = createHardwareHandlers(null);

      const result = await handlers.detect({ force: 'yes' });

      expect(result).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    });
  });

  describe('성공', () => {
    it.each([
      ['undefined', undefined, {}],
      ['빈 객체', {}, {}],
      ['force: false', { force: false }, { force: false }],
      ['force: true', { force: true }, { force: true }],
    ])(
      '%s 입력을 서비스에 넘기고 프로필을 돌려준다',
      async (_label, raw, expected) => {
        const detector = createDetector();
        const handlers = createHardwareHandlers(detector);

        const result = await handlers.detect(raw);

        expect(result).toEqual({ ok: true, data: PROFILE });
        expect(detector.detect).toHaveBeenCalledExactlyOnceWith(expected);
      },
    );
  });

  describe('실패', () => {
    it('감지 실패는 HARDWARE_DETECT_FAILED이고 예외를 던지지 않는다', async () => {
      const handlers = createHardwareHandlers(
        createDetector(async () => {
          throw new HardwareDetectError(
            'PC 사양을 조회하지 못했습니다 (RAM 용량을 조회하지 못했습니다.)',
          );
        }),
      );

      const result = await handlers.detect({ force: true });

      expect(result).toEqual({
        ok: false,
        code: 'HARDWARE_DETECT_FAILED',
        message:
          'PC 사양을 조회하지 못했습니다 (RAM 용량을 조회하지 못했습니다.)',
      });
      expect(errorLog).toHaveBeenCalled();
    });

    it('감지 밖의 오류(저장 실패 등)는 INTERNAL_ERROR이고 원인 문구를 돌려주지 않는다', async () => {
      const handlers = createHardwareHandlers(
        createDetector(async () => {
          throw new Error('SQLITE_FULL: /home/someone/user.db');
        }),
      );

      const result = await handlers.detect(undefined);

      expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
      expect(JSON.stringify(result)).not.toContain('someone');
    });

    it('user.db를 열지 못했으면 INTERNAL_ERROR다', async () => {
      const handlers = createHardwareHandlers(null);

      const result = await handlers.detect(undefined);

      expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    });
  });

  describe('앱 시작 때 백그라운드 감지', () => {
    it('서비스의 시작 재감지를 한 번 부르고 감지 IPC 경로는 쓰지 않는다', async () => {
      const detector = createDetector();
      const handlers = createHardwareHandlers(detector);

      handlers.detectInBackground();

      await vi.waitFor(() => {
        expect(detector.refreshInBackground).toHaveBeenCalledTimes(1);
      });
      expect(detector.detect).not.toHaveBeenCalled();
    });

    it('재감지가 끝나기를 기다리지 않고 바로 돌아온다', () => {
      const detector = createDetector();
      detector.refreshInBackground.mockImplementation(
        () => new Promise(() => undefined),
      );
      const handlers = createHardwareHandlers(detector);

      const returned: unknown = handlers.detectInBackground();

      expect(returned).toBeUndefined();
      expect(detector.refreshInBackground).toHaveBeenCalledTimes(1);
    });

    it('서비스가 뜻밖에 던져도 처리되지 않은 거부 없이 로그만 남긴다', async () => {
      const detector = createDetector();
      detector.refreshInBackground.mockRejectedValue(
        new HardwareDetectError('PC 사양을 조회하지 못했습니다'),
      );
      const handlers = createHardwareHandlers(detector);

      handlers.detectInBackground();

      await vi.waitFor(() => {
        expect(errorLog).toHaveBeenCalledTimes(1);
      });
    });

    it('user.db를 열지 못했으면 아무것도 하지 않는다', () => {
      const handlers = createHardwareHandlers(null);

      expect(() => handlers.detectInBackground()).not.toThrow();
      expect(errorLog).not.toHaveBeenCalled();
    });
  });
});

describe('hardware:saveOverride', () => {
  beforeEach(() => {
    vi.spyOn(log, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['빈 객체', {}],
    ['undefined', undefined],
    ['문자열', 'rtx'],
    ['빈 gpuId', { gpuId: '' }],
    ['0 바이트', { availableBytes: 0 }],
    ['음수 바이트', { availableBytes: -1 }],
    ['소수 바이트', { availableBytes: 1.5 }],
    ['문자열 바이트', { availableBytes: '12' }],
    ['알 수 없는 키', { gpuId: 'nvidia-rtx-4090', extra: 1 }],
  ])(
    '%s는 VALIDATION_ERROR이고 서비스를 부르지 않는다',
    async (_label, raw) => {
      const detector = createDetector();
      const handlers = createHardwareHandlers(detector);

      const result = await handlers.saveOverride(raw);

      expect(result).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(detector.saveOverride).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ gpuId: 'nvidia-rtx-4090' }],
    [{ availableBytes: 12 * GIB }],
    [{ gpuId: 'nvidia-rtx-4090', availableBytes: 12 * GIB }],
    [null],
  ])('%j 입력을 서비스에 넘기고 프로필을 돌려준다', async (raw) => {
    const detector = createDetector();
    const handlers = createHardwareHandlers(detector);

    const result = await handlers.saveOverride(raw);

    expect(result).toEqual({ ok: true, data: MANUAL_PROFILE });
    expect(detector.saveOverride).toHaveBeenCalledExactlyOnceWith(raw);
  });

  it('서비스의 보정 오류 코드(GPU_NOT_FOUND, VALIDATION_ERROR)를 그대로 돌려준다', async () => {
    const detector = createDetector();
    const handlers = createHardwareHandlers(detector);
    detector.saveOverride.mockRejectedValueOnce(
      new HardwareOverrideError('GPU_NOT_FOUND', 'gpuId=x'),
    );
    detector.saveOverride.mockRejectedValueOnce(
      new HardwareOverrideError('VALIDATION_ERROR', 'availableBytes 필요'),
    );

    const notFound = await handlers.saveOverride({ gpuId: 'x' });
    const invalid = await handlers.saveOverride({ gpuId: 'apple-m4-pro' });

    expect(notFound).toMatchObject({ ok: false, code: 'GPU_NOT_FOUND' });
    expect(invalid).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });

  it('기본 조회까지 실패하면 HARDWARE_DETECT_FAILED다', async () => {
    const detector = createDetector();
    detector.saveOverride.mockRejectedValueOnce(
      new HardwareDetectError('PC 사양을 조회하지 못했습니다'),
    );
    const handlers = createHardwareHandlers(detector);

    const result = await handlers.saveOverride(null);

    expect(result).toMatchObject({
      ok: false,
      code: 'HARDWARE_DETECT_FAILED',
    });
  });

  it('저장 오류는 INTERNAL_ERROR이고 원인 문구를 돌려주지 않는다', async () => {
    const detector = createDetector();
    detector.saveOverride.mockRejectedValueOnce(
      new Error('SQLITE_FULL: /home/someone/user.db'),
    );
    const handlers = createHardwareHandlers(detector);

    const result = await handlers.saveOverride({ gpuId: 'nvidia-rtx-4090' });

    expect(result).toMatchObject({ ok: false, code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(result)).not.toContain('someone');
  });

  it('user.db를 열지 못했으면 INTERNAL_ERROR이고, 잘못된 입력은 먼저 VALIDATION_ERROR다', async () => {
    const handlers = createHardwareHandlers(null);

    expect(await handlers.saveOverride(null)).toMatchObject({
      ok: false,
      code: 'INTERNAL_ERROR',
    });
    expect(await handlers.saveOverride({})).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('hardware 수집 동의', () => {
  it('동의하지 않아 감지할 수 없으면 HARDWARE_CONSENT_REQUIRED', async () => {
    const handlers = createHardwareHandlers(
      createDetector(async () => {
        throw new HardwareConsentError();
      }),
    );

    const result = await handlers.detect({ force: true });

    expect(result).toMatchObject({
      ok: false,
      code: 'HARDWARE_CONSENT_REQUIRED',
    });
  });

  it('getConsent는 저장된 동의 여부를 돌려준다', async () => {
    const detector = createDetector();
    detector.getConsent.mockReturnValue(null);

    const result = await createHardwareHandlers(detector).getConsent();

    expect(result).toEqual({ ok: true, data: { granted: null } });
  });

  it('setConsent는 granted를 넘기고, 형식이 틀리면 VALIDATION_ERROR', async () => {
    const detector = createDetector();
    const handlers = createHardwareHandlers(detector);

    expect(await handlers.setConsent({ granted: false })).toEqual({
      ok: true,
      data: null,
    });
    expect(detector.setConsent).toHaveBeenCalledWith(false);
    expect(await handlers.setConsent({ granted: 'yes' })).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    });
  });
});
