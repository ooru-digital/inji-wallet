import {Buffer} from 'buffer';

import {expandUnsignedRequestUri} from './expandUnsignedRequestUri';

function b64url(value: object | string): string {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return Buffer.from(json)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function unsignedJwt(payload: object): string {
  return `${b64url({alg: 'none', typ: 'oauth-authz-req+jwt'})}.${b64url(
    payload,
  )}.`;
}

describe('expandUnsignedRequestUri', () => {
  const responseUri = 'https://verifier.example.com/response';
  const outer = `openid4vp://authorize?client_id=redirect_uri%3A${encodeURIComponent(
    responseUri,
  )}&request_uri=https%3A%2F%2Fverifier.example.com%2Frequest`;

  it('fetches an unsigned request_uri and restates it as query parameters', async () => {
    const jwt = unsignedJwt({
      client_id: `redirect_uri:${responseUri}`,
      response_uri: `${responseUri}/bad`,
      response_mode: 'direct_post',
      response_type: 'vp_token',
      nonce: 'n1',
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;

    const expanded = await expandUnsignedRequestUri(outer, fetchImpl);

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://verifier.example.com/request',
      expect.objectContaining({method: 'GET'}),
    );
    expect(expanded).toContain('openid4vp://authorize?');
    expect(expanded).toContain(
      `response_uri=${encodeURIComponent(`${responseUri}/bad`)}`,
    );
    expect(expanded).toContain('response_mode=direct_post');
    expect(expanded).not.toContain('request_uri=');
  });

  describe('request_uri limits', () => {
    afterEach(() => jest.useRealTimers());

    it('fails with invalid_request_uri when the verifier never responds, and aborts the fetch', async () => {
      jest.useFakeTimers();
      let signal: AbortSignal | undefined;
      const fetchImpl = jest.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise(() => {});
      }) as unknown as typeof fetch;

      const expanding = expandUnsignedRequestUri(outer, {
        fetchImpl,
        timeoutMs: 1000,
      });
      jest.advanceTimersByTime(1000);

      await expect(expanding).rejects.toMatchObject({
        code: 'invalid_request_uri',
      });
      expect(signal?.aborted).toBe(true);
    });

    it('fails with invalid_request_uri when the response says it is too large', async () => {
      const text = jest.fn();
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        headers: {get: (name: string) => (name === 'content-length' ? '2048' : null)},
        text,
      })) as unknown as typeof fetch;

      await expect(
        expandUnsignedRequestUri(outer, {fetchImpl, maxBytes: 1024}),
      ).rejects.toMatchObject({code: 'invalid_request_uri'});
      expect(text).not.toHaveBeenCalled();
    });

    it('fails with invalid_request_uri when the body is too large', async () => {
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        text: async () => 'x'.repeat(2048),
      })) as unknown as typeof fetch;

      await expect(
        expandUnsignedRequestUri(outer, {fetchImpl, maxBytes: 1024}),
      ).rejects.toMatchObject({code: 'invalid_request_uri'});
    });
  });

  it('leaves a signed request_uri alone', async () => {
    const jwt = `${b64url({alg: 'ES256', typ: 'oauth-authz-req+jwt'})}.${b64url(
      {client_id: `redirect_uri:${responseUri}`},
    )}.sig`;
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;

    await expect(expandUnsignedRequestUri(outer, fetchImpl)).resolves.toBe(
      outer,
    );
  });

  it('leaves a by-value request alone', async () => {
    const byValue =
      'openid4vp://authorize?client_id=redirect_uri%3Ahttps%3A%2F%2Fv.example%2Fr&response_uri=https%3A%2F%2Fv.example%2Fr';
    await expect(expandUnsignedRequestUri(byValue)).resolves.toBe(byValue);
  });

  it('leaves a non-redirect_uri client_id alone', async () => {
    const did =
      'openid4vp://authorize?client_id=did%3Aexample%3A123&request_uri=https%3A%2F%2Fv.example%2Freq';
    await expect(expandUnsignedRequestUri(did)).resolves.toBe(did);
  });

  it('POSTs wallet_metadata when request_uri_method is post', async () => {
    const jwt = unsignedJwt({
      client_id: `redirect_uri:${responseUri}`,
      response_uri: responseUri,
      response_type: 'vp_token',
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;
    const withPost = `${outer}&request_uri_method=post`;
    const walletMetadata = {vp_formats_supported: {mso_mdoc: {}}};

    await expandUnsignedRequestUri(withPost, {fetchImpl, walletMetadata});

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://verifier.example.com/request',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/x-www-form-urlencoded',
        }),
        body: expect.stringContaining(
          `wallet_metadata=${encodeURIComponent(JSON.stringify(walletMetadata))}`,
        ),
      }),
    );
  });

  it('rejects a Request Object whose client_id differs from the outer client_id', async () => {
    const jwt = unsignedJwt({
      client_id: 'redirect_uri:https://other.example/response',
      response_type: 'vp_token',
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;

    await expect(expandUnsignedRequestUri(outer, fetchImpl)).rejects.toMatchObject({
      code: 'invalid_request_object',
    });
  });

  it('expands an unsigned Request Object that omits typ (OIDF suite)', async () => {
    const jwt = `${b64url({alg: 'none'})}.${b64url({
      client_id: `redirect_uri:${responseUri}`,
      response_type: 'vp_token',
      response_uri: responseUri,
    })}.`;
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;

    const expanded = await expandUnsignedRequestUri(outer, fetchImpl);
    expect(expanded).toContain('response_type=vp_token');
    expect(expanded).not.toContain('request_uri=');
  });

  it.each([['dpop+jwt'], [42], [null]])(
    'rejects an unsigned Request Object with typ %p',
    async typ => {
      const jwt = `${b64url({alg: 'none', typ})}.${b64url({
        client_id: `redirect_uri:${responseUri}`,
        response_type: 'vp_token',
      })}.`;
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        text: async () => jwt,
      })) as unknown as typeof fetch;

      await expect(
        expandUnsignedRequestUri(outer, fetchImpl),
      ).rejects.toMatchObject({code: 'invalid_request_object'});
    },
  );

  it('uses only the Request Object parameters, dropping outer ones like nonce', async () => {
    const jwt = unsignedJwt({
      client_id: `redirect_uri:${responseUri}`,
      response_uri: responseUri,
      response_type: 'vp_token',
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;
    const withOuterNonce = `${outer}&nonce=outer-nonce&state=outer-state`;

    const expanded = await expandUnsignedRequestUri(withOuterNonce, fetchImpl);

    expect(expanded).not.toContain('nonce=');
    expect(expanded).not.toContain('state=');
    expect(expanded.match(/client_id=/g)).toHaveLength(1);
    expect(expanded).toContain(
      `client_id=${encodeURIComponent(`redirect_uri:${responseUri}`)}`,
    );
  });

  it('restates the outer client_id when the Request Object omits it', async () => {
    const jwt = unsignedJwt({
      response_uri: responseUri,
      response_type: 'vp_token',
      nonce: 'n1',
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => jwt,
    })) as unknown as typeof fetch;

    const expanded = await expandUnsignedRequestUri(outer, fetchImpl);

    expect(expanded).toContain(
      `client_id=${encodeURIComponent(`redirect_uri:${responseUri}`)}`,
    );
    expect(expanded).toContain('nonce=n1');
  });
});
