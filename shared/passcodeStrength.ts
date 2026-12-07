/**
 * Whether a passcode is too easy to guess to be accepted at setup or when changing it:
 * - fewer than three different digits (111111, 000000, 121212, 100001),
 * - digits that go straight up or down (123456, 654321),
 * - the same three digits twice (123123),
 * - pairs that go up or down (112233, 332211).
 */
export function isWeakPasscode(passcode: string): boolean {
  const digits = passcode.split('').map(Number);
  if (digits.length === 0 || digits.some(isNaN)) {
    return true;
  }
  if (new Set(digits).size < 3) {
    return true;
  }
  if (goesStraightUpOrDown(digits)) {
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

function goesStraightUpOrDown(digits: number[]): boolean {
  const step = digits[1] - digits[0];
  return (
    (step === 1 || step === -1) &&
    digits.every((digit, i) => i === 0 || digit - digits[i - 1] === step)
  );
}
