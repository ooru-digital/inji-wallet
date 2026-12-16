import {assertSupportedClientIdPrefix} from './clientIdPrefix';

describe('assertSupportedClientIdPrefix', () => {
  it.each([
    'redirect_uri%3Ahttps%3A%2F%2Fverifier.example.com%2Fcb',
    'decentralized_identifier%3Adid%3Aexample%3A123',
    'did%3Aexample%3A123',
    'pre-registered%3Averifier-1',
    'verifier-1',
    'https%3A%2F%2Fverifier.example.com',
    'http%3A%2F%2Fverifier.example.com',
  ])('accepts a supported client_id (%s)', clientId => {
    expect(() =>
      assertSupportedClientIdPrefix(
        `openid4vp://authorize?client_id=${clientId}&response_type=vp_token`,
      ),
    ).not.toThrow();
  });

  it('rejects an unrecognized Client Identifier Prefix', () => {
    expect(() =>
      assertSupportedClientIdPrefix(
        'openid4vp://authorize?client_id=invalid_scheme%3Ahttps%3A%2F%2Fverifier.example.com%2Fcb&response_type=vp_token',
      ),
    ).toThrow(
      expect.objectContaining({
        message: expect.stringContaining('invalid_scheme'),
        code: 'invalid_client',
      }),
    );
  });

  it('leaves a pre-registered verifier id that contains a colon to the library', () => {
    expect(() =>
      assertSupportedClientIdPrefix(
        'openid4vp://authorize?client_id=acme%3Awallet-verifier&response_type=vp_token',
        new Set(['acme:wallet-verifier']),
      ),
    ).not.toThrow();
  });

  it('still rejects an unrecognized prefix that is not a pre-registered verifier', () => {
    expect(() =>
      assertSupportedClientIdPrefix(
        'openid4vp://authorize?client_id=acme%3Aother-verifier&response_type=vp_token',
        new Set(['acme:wallet-verifier']),
      ),
    ).toThrow(expect.objectContaining({code: 'invalid_client'}));
  });

  it('rejects an unrecognized prefix even when request_uri is also present', () => {
    expect(() =>
      assertSupportedClientIdPrefix(
        'openid4vp://authorize?client_id=invalid_scheme%3Ax&request_uri=https%3A%2F%2Fv.example%2Freq',
      ),
    ).toThrow(
      expect.objectContaining({
        message: expect.stringContaining('invalid_scheme'),
        code: 'invalid_client',
      }),
    );
  });

  it('leaves a request_uri with no outer client_id to the library', () => {
    expect(() =>
      assertSupportedClientIdPrefix(
        'openid4vp://authorize?request_uri=https%3A%2F%2Fv.example%2Freq',
      ),
    ).not.toThrow();
  });

  it('does nothing when client_id is absent', () => {
    expect(() =>
      assertSupportedClientIdPrefix('openid4vp://authorize?response_type=vp_token'),
    ).not.toThrow();
  });
});
