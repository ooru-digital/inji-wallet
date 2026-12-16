/**
 * Whether entering `next` (after `previous`) should close the keyboard. The number pad has no
 * return key on iOS, so a complete code would otherwise leave the keyboard up over Continue.
 *
 * It closes when the code becomes complete, and when a digit of a complete code is corrected in
 * the last box, where focus stays and the keyboard would cover Continue. Correcting an earlier
 * digit moves focus on to the next box, so the keyboard stays open for further corrections.
 */
export function shouldDismissKeyboard(
  previous: string,
  next: string,
  length: number | undefined,
): boolean {
  if (!length || next.length !== length) {
    return false;
  }
  if (previous.length !== length) {
    return true;
  }
  const changedIndex = Array.from(next).findIndex(
    (char, index) => char !== previous[index],
  );
  return changedIndex === length - 1;
}
