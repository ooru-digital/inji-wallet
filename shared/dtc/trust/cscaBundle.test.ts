import {createHash} from 'crypto';
import {TRUSTED_CSCAS, trustedCscaCertificates} from './cscaBundle';

describe('trusted CSCA bundle', () => {
  it('has the recorded fingerprint for every certificate', () => {
    for (const csca of TRUSTED_CSCAS) {
      const der = Buffer.from(csca.der, 'base64');
      expect(createHash('sha256').update(der).digest('hex')).toBe(csca.sha256);
    }
  });

  it('includes India and hands the certificates over as base64', () => {
    expect(TRUSTED_CSCAS.map(c => c.country)).toContain('IN');
    expect(trustedCscaCertificates()).toHaveLength(TRUSTED_CSCAS.length);
  });
});
