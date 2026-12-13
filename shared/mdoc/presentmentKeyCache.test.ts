jest.mock('../cryptoutil/cryptoUtil', () => ({fetchKeyPair: jest.fn()}));

import {fetchKeyPair} from '../cryptoutil/cryptoUtil';
import {
  forgetPresentmentKey,
  getPresentmentKeyPair,
  KEY_REUSE_MS,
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
});
