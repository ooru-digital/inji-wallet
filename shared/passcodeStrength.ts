/**
 * Whether a passcode is too easy to guess to be accepted at setup or when changing it:
 * - fewer than three different digits (111111, 000000, 121212, 100001),
 * - digits that go straight up or down (123456, 654321),
 * - the same three digits twice (123123),
 * - pairs that go up or down (112233, 332211),
 * - a run that wraps past 9 (890123, 901234) or has one digit doubled (112345),
 * - the same read backwards (123321, 135531),
 * - a few PINs people pick most (keypad lines and the like).
 */
export function isWeakPasscode(passcode: string): boolean {
  // Digits only: Number(' ') is 0, so a space would otherwise pass as a digit.
  if (!/^\d+$/.test(passcode)) {
    return true;
  }
  if (COMMON_PASSCODES.has(passcode)) {
    return true;
  }
  const digits = passcode.split('').map(Number);
  if (digits.join('') === [...digits].reverse().join('')) {
    return true;
  }
  if (new Set(digits).size < 3) {
    return true;
  }
  if (goesStraightUpOrDown(digits)) {
    return true;
  }
  // A run with one digit doubled (112345, 123345) is still a run.
  const withoutRepeats = digits.filter(
    (d, i) => i === 0 || d !== digits[i - 1],
  );
  if (
    withoutRepeats.length >= digits.length - 1 &&
    withoutRepeats.length >= 3 &&
    goesStraightUpOrDown(withoutRepeats)
  ) {
    return true;
  }
  if (
    digits.length % 3 === 0 &&
    digits.every((digit, i) => digit === digits[i % 3])
  ) {
    return true;
  }
  if (digits.length % 2 === 0) {
    const pairs = digits.filter((_, i) => i % 2 === 0);
    const isPairs = pairs.every((digit, i) => digits[2 * i + 1] === digit);
    if (isPairs && goesStraightUpOrDown(pairs)) {
      return true;
    }
  }
  return false;
}

/** Up or down by one each time, wrapping past 9 (890123) and 0 (210987). */
function goesStraightUpOrDown(digits: number[]): boolean {
  const stepOf = (a: number, b: number) => (((b - a) % 10) + 10) % 10;
  const step = stepOf(digits[0], digits[1]);
  return (
    (step === 1 || step === 9) &&
    digits.every((digit, i) => i === 0 || stepOf(digits[i - 1], digit) === step)
  );
}

// Keypad lines, columns and shapes, which none of the rules above catch.
const COMMON_PASSCODES = new Set([
  '147258',
  '258369',
  '369258',
  '159753',
  '357159',
  '852456',
  '456852',
  '789456',
  '741852',
  '963852',
]);
