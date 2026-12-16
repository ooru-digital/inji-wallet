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

  // Review on #103: guessable PINs the first rules missed, and input that isn't digits.
  it('rejects wrap-around runs, mirrors, a doubled digit before a run and keypad lines', () => {
    for (const pin of [
      '890123',
      '901234',
      '210987',
      '123321',
      '135531',
      '112345',
      '123345',
      '147258',
      '159753',
    ]) {
      expect(isWeakPasscode(pin)).toBe(true);
    }
  });

  it('rejects a value with a space or any non-digit', () => {
    expect(isWeakPasscode('1 3456')).toBe(true);
    expect(isWeakPasscode(' ')).toBe(true);
    expect(isWeakPasscode('48291a')).toBe(true);
  });

  it('still accepts a passcode with no pattern', () => {
    for (const pin of ['482916', '305718', '927463']) {
      expect(isWeakPasscode(pin)).toBe(false);
    }
  });
});
