import {
  classifyTokenRequestFailure,
  IssuanceError,
  IssuanceFailure,
  TokenRequestError,
  credentialFailureSummary,
  isCredentialRequestRejected,
} from './issuanceFailure';

describe('classifyTokenRequestFailure', () => {
  it('treats a wrong code with attempts left as retryable', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_grant',
        error_description: 'Invalid transaction code.',
        tx_code_attempts_remaining: 3,
      }),
    ).toEqual({
      failure: IssuanceFailure.INCORRECT_TX_CODE,
      attemptsRemaining: 3,
    });
  });

  it('locks the code once no attempts are left', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_grant',
        tx_code_attempts_remaining: 0,
      }).failure,
    ).toBe(IssuanceFailure.TX_CODE_ATTEMPTS_EXHAUSTED);
  });

  it('treats tx_code_mismatch with attempts left as retryable', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'tx_code_mismatch',
        tx_code_attempts_remaining: 2,
      }),
    ).toEqual({
      failure: IssuanceFailure.INCORRECT_TX_CODE,
      attemptsRemaining: 2,
    });
  });

  it('locks the code when tx_code_mismatch reports no attempts left', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'tx_code_mismatch',
        tx_code_attempts_remaining: 0,
      }),
    ).toEqual({
      failure: IssuanceFailure.TX_CODE_ATTEMPTS_EXHAUSTED,
      attemptsRemaining: 0,
    });
  });

  it('keeps tx_code_mismatch retryable when the attempts count is unknown', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'tx_code_mismatch',
      }),
    ).toEqual({
      failure: IssuanceFailure.INCORRECT_TX_CODE,
      attemptsRemaining: null,
    });
  });

  it('reads the attempts count when it comes as a string', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_grant',
        tx_code_attempts_remaining: '2',
      }),
    ).toEqual({
      failure: IssuanceFailure.INCORRECT_TX_CODE,
      attemptsRemaining: 2,
    });
  });

  it.each(['', '   ', 'abc', -1])(
    'ignores an unusable attempts count (%p) instead of locking the code',
    count => {
      expect(
        classifyTokenRequestFailure(400, {
          error: 'invalid_grant',
          error_description: 'Invalid or expired transaction code.',
          tx_code_attempts_remaining: count,
        }),
      ).toEqual({
        failure: IssuanceFailure.TX_CODE_EXPIRED,
        attemptsRemaining: null,
      });
    },
  );

  it('treats an invalid or expired code without a count as expired', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_grant',
        error_description: 'Invalid or expired transaction code.',
      }).failure,
    ).toBe(IssuanceFailure.TX_CODE_EXPIRED);
  });

  it('treats any other invalid_grant as a spent offer', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_grant',
        error_description: 'Pre-authorized code is expired, used or invalid.',
      }).failure,
    ).toBe(IssuanceFailure.PRE_AUTHORIZED_CODE_INVALID);
  });

  it('spots a missing and an unexpected tx_code', () => {
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_request',
        error_description: 'tx_code is required for this offer.',
      }).failure,
    ).toBe(IssuanceFailure.TX_CODE_REQUIRED);
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_request',
        error_description: 'tx_code is not expected for this offer.',
      }).failure,
    ).toBe(IssuanceFailure.TX_CODE_NOT_EXPECTED);
  });

  it('recognises rate limiting by status or error code', () => {
    expect(classifyTokenRequestFailure(429, null).failure).toBe(
      IssuanceFailure.RATE_LIMITED,
    );
    expect(
      classifyTokenRequestFailure(400, {error: 'rate_limit_exceeded'}).failure,
    ).toBe(IssuanceFailure.RATE_LIMITED);
  });

  it('recognises an offer that has already been used', () => {
    expect(
      classifyTokenRequestFailure(409, {
        error: 'invalid_offer',
        message: 'Credential offer has already been used.',
        claimed_at: '2026-11-05T10:00:00Z',
      }).failure,
    ).toBe(IssuanceFailure.OFFER_ALREADY_USED);
  });

  it('leaves anything else to the generic error handling', () => {
    expect(classifyTokenRequestFailure(500, null).failure).toBe(
      IssuanceFailure.OTHER,
    );
    expect(
      classifyTokenRequestFailure(400, {
        error: 'invalid_request',
        error_description: 'grant_type is missing',
      }).failure,
    ).toBe(IssuanceFailure.OTHER);
  });
});

describe('a 409 from the token endpoint', () => {
  it('counts as an already-used offer whatever the body says', () => {
    expect(classifyTokenRequestFailure(409, {error: 'conflict'}).failure).toBe(
      IssuanceFailure.OFFER_ALREADY_USED,
    );
    expect(classifyTokenRequestFailure(409, null).failure).toBe(
      IssuanceFailure.OFFER_ALREADY_USED,
    );
  });
});

describe('TokenRequestError', () => {
  it('keeps the old message and classifies the body', () => {
    const body = JSON.stringify({
      error: 'invalid_grant',
      tx_code_attempts_remaining: 1,
    });
    const error = new TokenRequestError(400, body);

    expect(error).toBeInstanceOf(IssuanceError);
    expect(error.message).toBe(`Token request failed: 400 ${body}`);
    expect(error.failure).toBe(IssuanceFailure.INCORRECT_TX_CODE);
    expect(error.attemptsRemaining).toBe(1);
  });

  it('copes with a body that is not JSON', () => {
    const error = new TokenRequestError(502, '<html>Bad gateway</html>');

    expect(error.failure).toBe(IssuanceFailure.OTHER);
    expect(error.attemptsRemaining).toBeNull();
  });
});

// Review on #107: only a clear refusal from the issuer is final. A timeout, the issuer being down,
// a rate limit, a token or nonce to renew or a wrong transaction code must still allow a retry.
describe('isCredentialRequestRejected', () => {
  const step = (detail: string) =>
    new Error(`Failed to download Credential: ${detail}`);

  it('counts a refusal the issuer explains', () => {
    expect(
      isCredentialRequestRejected(
        step('{"error":"credential_binding_failed","message":"Missing claim"}'),
      ),
    ).toBe(true);
    expect(
      isCredentialRequestRejected(
        'Downloading credential failed with response code 400 Bad Request',
      ),
    ).toBe(true);
  });

  // CodeRabbit on #107: a word like "network" in the issuer's message isn't a transport failure.
  it('counts a refusal whose message mentions the network', () => {
    expect(
      isCredentialRequestRejected(
        step(
          '{"error":"credential_binding_failed","message":"Missing required claim: network"}',
        ),
      ),
    ).toBe(true);
  });

  it('leaves out what can be retried', () => {
    for (const error of [
      'Downloading credential failed with response code 503',
      'Downloading credential failed with response code 429',
      'Downloading credential failed with response code 401',
      step('{"error":"invalid_grant"}'),
      step('{"error":"invalid_proof","c_nonce":"x"}'),
      step('{"error":"invalid_token"}'),
      step('timeout'),
      step('Unable to resolve host issuer.example'),
      step(''),
    ]) {
      expect(isCredentialRequestRejected(error)).toBe(false);
    }
  });

  it('is never true outside the credential request', () => {
    expect(
      isCredentialRequestRejected(new Error('Key user not authenticated')),
    ).toBe(false);
  });

  it('summarises a failure without the issuer message', () => {
    expect(
      credentialFailureSummary(
        'Downloading credential failed with response code 400 {"error":"credential_binding_failed","message":"Missing claim name"}',
      ),
    ).toEqual({status: 400, code: 'credential_binding_failed'});
  });
});
