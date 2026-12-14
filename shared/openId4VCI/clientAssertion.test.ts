import {p256} from '@noble/curves/p256';
import {sha256} from '@noble/hashes/sha256';
import base64url from 'base64url';
import {Buffer} from 'buffer';
import {
  createClientAssertion,
  getClientAssertionConfig,
  resolveWalletClientId,
} from './clientAssertion';

function newPrivateJwk(kid?: string) {
  const privateKey = p256.utils.randomPrivateKey();
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    d: base64url(Buffer.from(privateKey)),
    ...(kid ? {kid} : {}),
  };
  return {privateKey, privateJwk: JSON.stringify(jwk)};
}

function decodeSegment(segment: string) {
  return JSON.parse(base64url.decode(segment));
}

describe('createClientAssertion', () => {
  const audience = 'https://www.certification.openid.net/test/a/wallet/';

  it('signs an ES256 assertion the client public key verifies', () => {
    const {privateKey, privateJwk} = newPrivateJwk('client-key');

    const assertion = createClientAssertion({
      clientId: 'wallet-client',
      privateJwk,
      audience,
    });

    const [header, payload, signature] = assertion.split('.');
    expect(decodeSegment(header)).toEqual({
      alg: 'ES256',
      typ: 'JWT',
      kid: 'client-key',
    });
    const verified = p256.verify(
      Uint8Array.from(base64url.toBuffer(signature)),
      sha256(`${header}.${payload}`),
      p256.getPublicKey(privateKey),
    );
    expect(verified).toBe(true);
  });

  it('carries the claims RFC 7523 requires, with aud as a single string', () => {
    const {privateJwk} = newPrivateJwk();

    const claims = decodeSegment(
      createClientAssertion({
        clientId: 'wallet-client',
        privateJwk,
        audience,
      }).split('.')[1],
    );

    expect(claims.iss).toBe('wallet-client');
    expect(claims.sub).toBe('wallet-client');
    expect(claims.aud).toBe(audience);
    expect(typeof claims.jti).toBe('string');
    expect(claims.exp - claims.iat).toBe(60);
  });

  it('uses a new jti for every assertion', () => {
    const {privateJwk} = newPrivateJwk();
    const jti = () =>
      decodeSegment(
        createClientAssertion({clientId: 'c', privateJwk, audience}).split(
          '.',
        )[1],
      ).jti;

    expect(jti()).not.toBe(jti());
  });

  it('rejects a key that is not an EC P-256 private JWK', () => {
    expect(() =>
      createClientAssertion({
        clientId: 'c',
        privateJwk: JSON.stringify({kty: 'EC', crv: 'P-256', x: 'a', y: 'b'}),
        audience,
      }),
    ).toThrow('EC P-256 private JWK');
    expect(() =>
      createClientAssertion({clientId: 'c', privateJwk: 'not json', audience}),
    ).toThrow('not valid JSON');
  });
});

describe('resolveWalletClientId', () => {
  it('preserves the fallback when assertion config is absent', () => {
    if (getClientAssertionConfig()) {
      expect(resolveWalletClientId('issuer-client')).toBe(
        getClientAssertionConfig()!.clientId,
      );
      return;
    }
    expect(resolveWalletClientId('issuer-client')).toBe('issuer-client');
    expect(resolveWalletClientId()).toBe('wallet');
  });
});
