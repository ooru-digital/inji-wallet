import {createSign, createVerify, generateKeyPairSync} from 'crypto';
import {Buffer} from 'buffer';
import {
  DtcRequestError,
  isDtcPresentationRequest,
  parseDtcPresentationRequest,
  verifierHost,
} from './dtcPresentationRequest';
import {
  buildDtcPresentation,
  declinedResponseBody,
  derToJoseSignature,
  presentationResponseBody,
} from './dtcPresentation';

const RESPONSE = 'http://localhost:8099/response';
const request = (overrides: Record<string, string> = {}) =>
  'openid4vp://authorize?' +
  new URLSearchParams({
    response_type: 'vp_token',
    client_id: `redirect_uri:${RESPONSE}`,
    response_mode: 'direct_post',
    response_uri: RESPONSE,
    nonce: 'n0nce-n0nce-n0nce-123',
    state: 'st',
    dcql_query: JSON.stringify({
      credentials: [{id: 'passport', format: 'icao_dtc_vc'}],
    }),
    client_metadata: JSON.stringify({
      client_name: 'Demo Airport',
      purpose: 'Check-in',
    }),
    ...overrides,
  }).toString();

describe('DTC presentation request', () => {
  it('recognises a passport request and reads it', () => {
    expect(isDtcPresentationRequest(request())).toBe(true);
    const parsed = parseDtcPresentationRequest(request());
    expect(parsed).toMatchObject({
      clientId: `redirect_uri:${RESPONSE}`,
      responseUri: RESPONSE,
      nonce: 'n0nce-n0nce-n0nce-123',
      state: 'st',
      credentialId: 'passport',
      clientName: 'Demo Airport',
      purpose: 'Check-in',
    });
    expect(verifierHost(parsed)).toBe('localhost:8099');
  });

  it('leaves other OpenID4VP requests to the existing flow', () => {
    const other = request({
      dcql_query: JSON.stringify({credentials: [{id: 'x', format: 'ldp_vc'}]}),
    });
    expect(isDtcPresentationRequest(other)).toBe(false);
    expect(isDtcPresentationRequest('https://example.com')).toBe(false);
  });

  it('refuses requests it cannot answer safely', () => {
    const bad = (o: Record<string, string>) => () =>
      parseDtcPresentationRequest(request(o));
    expect(
      bad({
        response_uri: 'http://evil.example/r',
        client_id: 'redirect_uri:http://evil.example/r',
      }),
    ).toThrow(DtcRequestError);
    expect(
      bad({client_id: 'redirect_uri:https://someone-else.example/r'}),
    ).toThrow('identified');
    expect(bad({response_mode: 'fragment'})).toThrow('response_mode');
    expect(bad({nonce: 'short'})).toThrow('nonce');
  });
});

describe('DTC presentation', () => {
  const {privateKey, publicKey} = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwk = publicKey.export({format: 'jwk'}) as any;
  const signer = {
    publicJwk: async () => ({kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y}),
    signDer: async (input: string) =>
      createSign('SHA256').update(input).sign(privateKey).toString('base64'),
  };
  const dtcVc = Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]).toString('base64');

  it('signs the DTC-VC with the nonce and verifier as an ES256 JWS', async () => {
    const parsed = parseDtcPresentationRequest(request());
    const jws = await buildDtcPresentation(
      dtcVc,
      parsed,
      signer,
      () => 1_700_000_000_000,
    );
    const [h, p, s] = jws.split('.');
    const header = JSON.parse(Buffer.from(h, 'base64').toString());
    const payload = JSON.parse(Buffer.from(p, 'base64').toString());
    expect(header).toMatchObject({
      alg: 'ES256',
      typ: 'dtc-presentation+jwt',
      jwk: {crv: 'P-256'},
    });
    expect(payload).toEqual({
      aud: parsed.clientId,
      nonce: parsed.nonce,
      iat: 1_700_000_000,
      dtc_vc: 'MAMCAQE',
    });
    const raw = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    expect(raw).toHaveLength(64);
    const ok = createVerify('SHA256')
      .update(`${h}.${p}`)
      .verify({key: publicKey, dsaEncoding: 'ieee-p1363'}, raw);
    expect(ok).toBe(true);
  });

  it('carries the face check result, never the capture, when one ran', async () => {
    const parsed = parseDtcPresentationRequest(request());
    const holder = {
      method: 'biochq' as const,
      liveness: true,
      face_match: true,
      checked_at: '2026-12-09T14:00:00Z',
    };
    const jws = await buildDtcPresentation(
      dtcVc,
      parsed,
      signer,
      Date.now,
      holder,
    );
    const payload = JSON.parse(
      Buffer.from(jws.split('.')[1], 'base64').toString(),
    );
    expect(payload.holder_check).toEqual(holder);
    const without = await buildDtcPresentation(dtcVc, parsed, signer);
    expect(
      JSON.parse(Buffer.from(without.split('.')[1], 'base64').toString()),
    ).not.toHaveProperty('holder_check');
  });

  it('answers with the OpenID4VP form, keyed by the DCQL credential id', () => {
    const parsed = parseDtcPresentationRequest(request());
    const body = new URLSearchParams(presentationResponseBody(parsed, 'a.b.c'));
    expect(JSON.parse(body.get('vp_token')!)).toEqual({passport: ['a.b.c']});
    expect(body.get('state')).toBe('st');
    const declined = new URLSearchParams(declinedResponseBody(parsed));
    expect(declined.get('error')).toBe('access_denied');
  });

  it('turns any DER signature into 64 bytes', () => {
    for (let i = 0; i < 20; i++) {
      const der = createSign('SHA256')
        .update(`m${i}`)
        .sign(privateKey)
        .toString('base64');
      expect(derToJoseSignature(der)).toHaveLength(64);
    }
  });
});
