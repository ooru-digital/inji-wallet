import {Buffer} from 'buffer';
import {
  HolderCheckDeps,
  holderCheckAllowsSave,
  verifyPassportHolder,
} from './verifyHolder';

jest.mock('../../snapKyc/SnapKycLiveness', () => ({
  closeSdkFaceMatch: jest.fn(),
  hasSdkFaceMatch: jest.fn(),
  matchFaceWithSdk: jest.fn(),
  startSnapKycLiveness: jest.fn(),
}));

// A minimal JPEG header, enough to count as image bytes.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString('base64');
const NOW = new Date('2026-12-09T12:00:00Z');

const deps = (overrides: Partial<HolderCheckDeps> = {}): HolderCheckDeps => ({
  hasMatcher: () => true,
  startLiveness: jest.fn().mockResolvedValue({
    verdict: 'GENUINE',
    isGenuine: true,
    hasProbeImage: true,
    probeImageBase64: JPEG,
    timedOut: false,
  }),
  match: jest.fn().mockResolvedValue({
    isMatch: true,
    cosine: 0.82,
    l2: 0.6,
    cosineThreshold: 0.5,
    l2Threshold: 1,
    durationMs: 40,
  }),
  close: jest.fn(),
  ...overrides,
});

describe('verifyPassportHolder', () => {
  it('passes a live capture that matches the chip portrait, keeping only the result', async () => {
    const d = deps();
    const check = await verifyPassportHolder(JPEG, d, () => NOW);
    expect(check).toEqual({
      outcome: 'match',
      liveness: true,
      cosine: 0.82,
      method: 'biochq',
      checkedAt: NOW.toISOString(),
    });
    expect(JSON.stringify(check)).not.toContain(JPEG);
    expect(d.startLiveness).toHaveBeenCalledWith('CredIssuer Wallet', {
      skipFaceImage: true,
    });
    expect(d.close).toHaveBeenCalled();
    expect(holderCheckAllowsSave(check)).toBe(true);
  });

  it('fails a different person', async () => {
    const check = await verifyPassportHolder(
      JPEG,
      deps({
        match: jest.fn().mockResolvedValue({isMatch: false, cosine: 0.1}),
      }),
      () => NOW,
    );
    expect(check.outcome).toBe('mismatch');
    expect(holderCheckAllowsSave(check)).toBe(false);
  });

  it('fails a capture that is not live, without matching it', async () => {
    const d = deps({
      startLiveness: jest.fn().mockResolvedValue({
        verdict: 'SPOOF',
        isGenuine: false,
        hasProbeImage: true,
        probeImageBase64: JPEG,
        timedOut: false,
      }),
    });
    const check = await verifyPassportHolder(JPEG, d, () => NOW);
    expect(check).toMatchObject({outcome: 'notLive', liveness: false});
    expect(d.match).not.toHaveBeenCalled();
    expect(holderCheckAllowsSave(check)).toBe(false);
  });

  it('treats a closed or timed-out capture as cancelled', async () => {
    const closed = await verifyPassportHolder(
      JPEG,
      deps({startLiveness: jest.fn().mockRejectedValue(new Error('closed'))}),
    );
    expect(closed.outcome).toBe('cancelled');
    const timedOut = await verifyPassportHolder(
      JPEG,
      deps({
        startLiveness: jest.fn().mockResolvedValue({
          verdict: '',
          isGenuine: false,
          hasProbeImage: false,
          timedOut: true,
        }),
      }),
    );
    expect(timedOut.outcome).toBe('cancelled');
  });

  it('reports a build without the SDK as unavailable, not cancelled', async () => {
    const stubbed = await verifyPassportHolder(
      JPEG,
      deps({
        startLiveness: jest.fn().mockRejectedValue(
          Object.assign(new Error('not in this build'), {
            code: 'UNAVAILABLE',
          }),
        ),
      }),
    );
    expect(stubbed.outcome).toBe('unavailable');
    expect(holderCheckAllowsSave(stubbed)).toBe(true);
  });

  it('cannot check without a portrait or without the SDK', async () => {
    expect((await verifyPassportHolder(undefined, deps())).outcome).toBe(
      'unusable',
    );
    const noSdk = await verifyPassportHolder(
      JPEG,
      deps({hasMatcher: () => false}),
    );
    expect(noSdk.outcome).toBe('unavailable');
    expect(holderCheckAllowsSave(noSdk)).toBe(true);
  });

  it('does not pass when the SDK finds no face to compare', async () => {
    const check = await verifyPassportHolder(
      JPEG,
      deps({match: jest.fn().mockRejectedValue(new Error('NO_FACE'))}),
    );
    expect(check.outcome).toBe('unusable');
    expect(holderCheckAllowsSave(check)).toBe(false);
  });
});
