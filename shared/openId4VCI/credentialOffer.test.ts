/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  credentialIssuerOfInlineOffer,
  getCredentialConfigurationNames,
  getOfferedCredentialConfigurationIds,
  isCredentialOffer,
  isCredentialOfferAlreadyUsed,
  withOfferInline,
} from './credentialOffer';

jest.mock('./Utils', () => ({
  getDisplayObjectForCurrentLanguage: (display: {locale: string}[]) =>
    display.find(d => d.locale === 'en') ?? display[0],
}));

const offer = {
  credential_issuer: 'https://issuer.example.com',
  credential_configuration_ids: ['NationalID', 'DrivingLicence'],
};

describe('getOfferedCredentialConfigurationIds', () => {
  afterEach(() => {
    (global as any).fetch = undefined;
    jest.useRealTimers();
  });

  it('reads the ids from an inline offer', async () => {
    const qr = `openid-credential-offer://?credential_offer=${encodeURIComponent(
      JSON.stringify(offer),
    )}`;
    await expect(getOfferedCredentialConfigurationIds(qr)).resolves.toEqual([
      'NationalID',
      'DrivingLicence',
    ]);
  });

  it('fetches an offer passed by reference', async () => {
    const fetchMock = jest.fn().mockResolvedValue({json: async () => offer});
    (global as any).fetch = fetchMock;
    const uri = 'https://issuer.example.com/offers/123';
    const qr = `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(
      uri,
    )}`;

    await expect(getOfferedCredentialConfigurationIds(qr)).resolves.toEqual([
      'NationalID',
      'DrivingLicence',
    ]);
    expect(fetchMock).toHaveBeenCalledWith(uri, {
      headers: {Accept: 'application/json'},
      signal: expect.any(AbortSignal),
    });
  });

  it('does not fetch an offer link that is not https', async () => {
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    const qr = `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(
      'http://issuer.example.com/offers/123',
    )}`;

    await expect(getOfferedCredentialConfigurationIds(qr)).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives up on an offer link that does not answer within 5 seconds', async () => {
    jest.useFakeTimers();
    (global as any).fetch = jest.fn(
      (_uri: string, {signal}: {signal: AbortSignal}) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const qr = `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(
      'https://issuer.example.com/offers/slow',
    )}`;

    const result = getOfferedCredentialConfigurationIds(qr);
    jest.advanceTimersByTime(5000);
    await expect(result).rejects.toThrow('aborted');
  });

  it('returns nothing for a QR that is not a credential offer', async () => {
    await expect(
      getOfferedCredentialConfigurationIds('https://example.com'),
    ).resolves.toEqual([]);
  });
});

describe('withOfferInline', () => {
  const uri = 'https://issuer.example.com/offers/123';
  const byReference = `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(
    uri,
  )}`;
  const inline = `openid-credential-offer://?credential_offer=${encodeURIComponent(
    JSON.stringify(offer),
  )}`;

  afterEach(() => {
    (global as any).fetch = undefined;
  });

  it('replaces an offer link with the offer it points to', async () => {
    (global as any).fetch = jest
      .fn()
      .mockResolvedValue({json: async () => offer});

    await expect(withOfferInline(byReference)).resolves.toBe(inline);
  });

  it('lets the consent screen reuse the fetch', async () => {
    const fetchMock = jest.fn().mockResolvedValue({json: async () => offer});
    (global as any).fetch = fetchMock;

    await withOfferInline(byReference);
    await expect(
      getOfferedCredentialConfigurationIds(byReference),
    ).resolves.toEqual(['NationalID', 'DrivingLicence']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks the issuer again for each download', async () => {
    const fetchMock = jest.fn().mockResolvedValue({json: async () => offer});
    (global as any).fetch = fetchMock;

    await withOfferInline(byReference);
    await withOfferInline(byReference);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the link when the issuer cannot be reached', async () => {
    (global as any).fetch = jest.fn().mockRejectedValue(new Error('offline'));

    await expect(withOfferInline(byReference)).resolves.toBe(byReference);
  });

  it('keeps the link when the issuer does not return an offer', async () => {
    (global as any).fetch = jest
      .fn()
      .mockResolvedValue({json: async () => ({error: 'invalid_offer'})});

    await expect(withOfferInline(byReference)).resolves.toBe(byReference);
  });

  it('does not keep an answer that is not an offer for the consent screen', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({error: 'temporarily_unavailable'}),
      })
      .mockResolvedValueOnce({json: async () => offer});
    (global as any).fetch = fetchMock;

    await withOfferInline(byReference);
    await expect(
      getOfferedCredentialConfigurationIds(byReference),
    ).resolves.toEqual(['NationalID', 'DrivingLicence']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a newer download's offer when an older fetch answers with an error", async () => {
    let answerOlder: (value: unknown) => void = () => undefined;
    const fetchMock = jest
      .fn()
      .mockImplementationOnce(
        () => new Promise(resolve => (answerOlder = resolve)),
      )
      .mockResolvedValue({json: async () => offer});
    (global as any).fetch = fetchMock;

    const older = withOfferInline(byReference);
    await withOfferInline(byReference);
    answerOlder({json: async () => ({error: 'temporarily_unavailable'})});
    await older;
    await getOfferedCredentialConfigurationIds(byReference);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('leaves an inline offer as it is', async () => {
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;

    await expect(withOfferInline(inline)).resolves.toBe(inline);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('isCredentialOfferAlreadyUsed', () => {
  const qr = `openid-credential-offer://?credential_offer_uri=${encodeURIComponent(
    'https://issuer.example.com/offers/123',
  )}`;
  const respond = (status: number, body: unknown) => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
  };

  afterEach(() => {
    (global as any).fetch = undefined;
    jest.useRealTimers();
  });

  it('is true when the issuer answers 409', async () => {
    respond(409, {
      error: 'invalid_offer',
      message: 'Credential offer has already been used.',
    });
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(true);
  });

  it('is true for invalid_offer under another status, even 200', async () => {
    respond(400, {error: 'invalid_offer'});
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(true);
    respond(200, {
      error: 'invalid_offer',
      message: 'Credential offer has already been used.',
    });
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(true);
  });

  it('is false when the offer is still available or the failure is something else', async () => {
    respond(200, offer);
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(false);
    respond(404, {error: 'not_found'});
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(false);
  });

  it('is false when the issuer cannot be reached', async () => {
    (global as any).fetch = jest
      .fn()
      .mockRejectedValue(new Error('Network request failed'));
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(false);
  });

  it('is false when the issuer does not answer within 5 seconds', async () => {
    jest.useFakeTimers();
    (global as any).fetch = jest.fn(
      (_uri: string, {signal}: {signal: AbortSignal}) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );

    const result = isCredentialOfferAlreadyUsed(qr);
    jest.advanceTimersByTime(5000);
    await expect(result).resolves.toBe(false);
  });

  it('is false when the body is not JSON', async () => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });
    await expect(isCredentialOfferAlreadyUsed(qr)).resolves.toBe(false);
  });

  it('does not ask about an inline offer', async () => {
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    const inline = `openid-credential-offer://?credential_offer=${encodeURIComponent(
      JSON.stringify(offer),
    )}`;
    await expect(isCredentialOfferAlreadyUsed(inline)).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('getCredentialConfigurationNames', () => {
  const metadata = {
    credential_configurations_supported: {
      NationalID: {
        display: [
          {name: 'Carte d’identité', locale: 'fr'},
          {name: 'National ID Card', locale: 'en'},
        ],
      },
      DrivingLicence: {
        credential_metadata: {
          display: [{name: 'Driving Licence', locale: 'en'}],
        },
      },
      Unnamed: {},
    },
  };

  it('uses each configuration’s display name', () => {
    expect(
      getCredentialConfigurationNames(metadata, [
        'NationalID',
        'DrivingLicence',
      ]),
    ).toEqual(['National ID Card', 'Driving Licence']);
  });

  it('uses the configuration ID when it has no display name', () => {
    expect(
      getCredentialConfigurationNames(metadata, ['NationalID', 'Unnamed']),
    ).toEqual(['National ID Card', 'Unnamed']);
  });

  it('leaves out configurations not in the metadata', () => {
    expect(getCredentialConfigurationNames(metadata, ['Missing'])).toEqual([]);
  });
});

describe('isCredentialOffer', () => {
  it('accepts the credential offer scheme', () => {
    expect(
      isCredentialOffer(
        'openid-credential-offer://?credential_offer_uri=https%3A%2F%2Fissuer.example.com%2Foffer',
      ),
    ).toBe(true);
  });

  it('accepts a link carrying the offer inline or by reference', () => {
    expect(
      isCredentialOffer(
        `https://issuer.example.com/offer?credential_offer=${encodeURIComponent(
          JSON.stringify(offer),
        )}`,
      ),
    ).toBe(true);
    expect(
      isCredentialOffer(
        'https://wallet.example.com/?credential_offer_uri=https%3A%2F%2Fissuer.example.com%2Foffer',
      ),
    ).toBe(true);
  });

  it('rejects verifier and login codes', () => {
    expect(
      isCredentialOffer(
        'openid4vp://authorize?client_id=verifier&request_uri=x',
      ),
    ).toBe(false);
    expect(
      isCredentialOffer('OPENID4VP://connect:?name=OVPMOSIP&key=abc'),
    ).toBe(false);
    expect(
      isCredentialOffer('inji://landing-page-name?linkCode=sTjp0XVH3t3dGCU'),
    ).toBe(false);
  });

  it('rejects text that is not a link', () => {
    expect(isCredentialOffer('hello')).toBe(false);
    expect(isCredentialOffer('100%?credential_offer=%E0%A4%A')).toBe(false);
  });

  // Review on #118: the issuer comes from the offer when the download doesn't return it.
  it('reads the issuer of an inline offer', () => {
    const offer = `openid-credential-offer://?credential_offer=${encodeURIComponent(
      JSON.stringify({credential_issuer: 'https://issuer.example'}),
    )}`;
    expect(credentialIssuerOfInlineOffer(offer)).toBe('https://issuer.example');
    expect(
      credentialIssuerOfInlineOffer('openid-credential-offer://?x=1'),
    ).toBe('');
    expect(credentialIssuerOfInlineOffer('not an offer')).toBe('');
  });
});
