import {isWeakPasscode} from './passcodeStrength';

describe('isWeakPasscode', () => {
  it.each([
    ['111111', 'repeated digit'],
    ['000000', 'repeated digit'],
    ['100001', 'two different digits'],
    ['121212', 'two digits alternating'],
    ['123456', 'going up'],
    ['654321', 'going down'],
    ['345678', 'going up'],
    ['123123', 'three digits twice'],
    ['112233', 'pairs going up'],
    ['332211', 'pairs going down'],
  ])('rejects %s (%s)', passcode => {
    expect(isWeakPasscode(passcode)).toBe(true);
  });

  it.each(['482915', '730264', '159357', '246813', '908172'])(
    'accepts %s',
    passcode => {
      expect(isWeakPasscode(passcode)).toBe(false);
    },
  );

  it('rejects an empty or non-numeric value', () => {
    expect(isWeakPasscode('')).toBe(true);
    expect(isWeakPasscode('12a456')).toBe(true);
  });
});
