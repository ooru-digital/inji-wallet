// A private-use character, which no translation or name is expected to hold.
const MARK = '';
const PLACEHOLDER = new RegExp(`${MARK}(\\w+)${MARK}`, 'g');

/**
 * Splits a translated note into plain and bold pieces, bold being what the translation wraps in
 * <b></b>. The values are put in only after the split, so a name that itself contains <b> or
 * </b> can't change which pieces are bold.
 */
export function consentNoteParts(
  translate: (placeholders: Record<string, string>) => string,
  values: Record<string, string>,
): {text: string; bold: boolean}[] {
  const placeholders = Object.fromEntries(
    Object.keys(values).map(key => [key, `${MARK}${key}${MARK}`]),
  );
  return translate(placeholders)
    .split(/<\/?b>/)
    .map((piece, i) => ({
      text: piece.replace(PLACEHOLDER, (match, key) =>
        key in values ? values[key] : match,
      ),
      bold: i % 2 === 1,
    }));
}
