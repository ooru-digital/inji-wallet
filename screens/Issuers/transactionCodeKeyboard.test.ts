import {shouldDismissKeyboard} from './transactionCodeKeyboard';

describe('shouldDismissKeyboard', () => {
  it('closes the keyboard when the code becomes complete', () => {
    expect(shouldDismissKeyboard('12345', '123456', 6)).toBe(true);
  });

  it('keeps it open while the code is incomplete', () => {
    expect(shouldDismissKeyboard('1234', '12345', 6)).toBe(false);
  });

  it('keeps it open when an earlier digit of a complete code is corrected', () => {
    expect(shouldDismissKeyboard('123456', '193456', 6)).toBe(false);
  });

  it('closes it when the last digit of a complete code is corrected, as focus stays there', () => {
    expect(shouldDismissKeyboard('123456', '123459', 6)).toBe(true);
  });

  it('keeps it open when the screen has no fixed code length', () => {
    expect(shouldDismissKeyboard('12345', '123456', undefined)).toBe(false);
  });
});
