jest.mock('../cryptoutil/cryptoUtil', () => ({fetchKeyPair: jest.fn()}));

import {fetchKeyPair} from '../cryptoutil/cryptoUtil';
import {
  AWAY_ALLOWED_MS,
  forgetPresentmentKey,
  getPresentmentKeyPair,
  KEY_REUSE_MS,
  noteAppState,
} from './presentmentKeyCache';

const KEY = {privateKey: 'priv', publicKey: 'pub'};

// Each read of the ES256 key asks for Face ID on iOS, and it was read every time an mdoc card's QR
// opened (credflow-api#5496).
describe('presentment key cache', () => {
  beforeEach(() => {
    forgetPresentmentKey();
    (fetchKeyPair as jest.Mock).mockReset().mockResolvedValue(KEY);
  });

  it('reads the key once, then reuses it for five minutes', async () => {
    let t = 1_000_000;
    const now = () => t;
    expect(await getPresentmentKeyPair(now)).toBe(KEY);
    t += KEY_REUSE_MS - 1;
    expect(await getPresentmentKeyPair(now)).toBe(KEY);
    expect(fetchKeyPair).toHaveBeenCalledTimes(1);
  });

  it('reads (and asks) again after five minutes', async () => {
    let t = 1_000_000;
    const now = () => t;
    await getPresentmentKeyPair(now);
    t += KEY_REUSE_MS;
    await getPresentmentKeyPair(now);
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });

  it('reads again after the wallet locks', async () => {
    await getPresentmentKeyPair();
    forgetPresentmentKey();
    await getPresentmentKeyPair();
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });

  it("doesn't keep a read that failed or was cancelled", async () => {
    (fetchKeyPair as jest.Mock)
      .mockRejectedValueOnce(new Error('cancelled'))
      .mockResolvedValueOnce(KEY);
    await expect(getPresentmentKeyPair()).rejects.toThrow('cancelled');
    expect(await getPresentmentKeyPair()).toBe(KEY);
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });

  it('reads again if the clock was moved back', async () => {
    let t = 1_000_000;
    const now = () => t;
    await getPresentmentKeyPair(now);
    t -= 60_000;
    await getPresentmentKeyPair(now);
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });

  // CodeRabbit on #117: a read still under way when the wallet locked put the key back.
  it("doesn't keep a read that was under way when the key was forgotten", async () => {
    let resolve: (value: unknown) => void = () => {};
    (fetchKeyPair as jest.Mock).mockImplementationOnce(
      () => new Promise(r => (resolve = r)),
    );
    const pending = getPresentmentKeyPair();
    forgetPresentmentKey();
    resolve(KEY);
    expect(await pending).toBe(KEY);
    await getPresentmentKeyPair();
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });

  // Review on #117: two presentments asking at once both read the key, so Face ID asked twice.
  it('shares one read between callers that ask at the same time', async () => {
    let resolve: (value: unknown) => void = () => {};
    (fetchKeyPair as jest.Mock).mockImplementationOnce(
      () => new Promise(r => (resolve = r)),
    );
    const first = getPresentmentKeyPair();
    const second = getPresentmentKeyPair();
    resolve(KEY);
    expect(await first).toBe(KEY);
    expect(await second).toBe(KEY);
    expect(fetchKeyPair).toHaveBeenCalledTimes(1);
  });

  // Review on #117: being away must drop the key, as auto-lock is off by default.
  it('drops the key after more than a minute away from the app', async () => {
    let t = 1_000_000;
    const now = () => t;
    await getPresentmentKeyPair(now);
    noteAppState('background', t);
    t += AWAY_ALLOWED_MS + 1;
    noteAppState('active', t);
    await getPresentmentKeyPair(now);
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });

  it('keeps the key over a short trip out of the app', async () => {
    let t = 1_000_000;
    const now = () => t;
    await getPresentmentKeyPair(now);
    noteAppState('background', t);
    t += AWAY_ALLOWED_MS - 1;
    noteAppState('active', t);
    await getPresentmentKeyPair(now);
    expect(fetchKeyPair).toHaveBeenCalledTimes(1);
  });

  it('drops the key when asked from the background after a minute away', async () => {
    let t = 1_000_000;
    const now = () => t;
    await getPresentmentKeyPair(now);
    noteAppState('background', t);
    t += AWAY_ALLOWED_MS + 1;
    await getPresentmentKeyPair(now);
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
    noteAppState('active', t);
  });

  // Review on #117: iOS reports 'inactive' while its Face ID sheet is up.
  it('keeps the key read during a Face ID prompt', async () => {
    let resolve: (value: unknown) => void = () => {};
    (fetchKeyPair as jest.Mock).mockImplementationOnce(
      () => new Promise(r => (resolve = r)),
    );
    const first = getPresentmentKeyPair();
    noteAppState('inactive');
    resolve(KEY);
    expect(await first).toBe(KEY);
    await getPresentmentKeyPair();
    expect(fetchKeyPair).toHaveBeenCalledTimes(1);
  });

  // CodeRabbit on #117: a clock moved back while away made the trip look short.
  it('drops the key when the clock went back while away', async () => {
    let t = 1_000_000;
    const now = () => t;
    await getPresentmentKeyPair(now);
    noteAppState('background', t);
    t -= 5_000;
    noteAppState('active', t);
    await getPresentmentKeyPair(now);
    expect(fetchKeyPair).toHaveBeenCalledTimes(2);
  });
});
