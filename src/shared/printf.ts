/**
 * printf-style placeholders of Android and iOS strings: %s, %d, %.2f, %@,
 * %1$s and the %% escape.
 *
 * Same rules as supabase/functions/_shared/printf.ts in the dashboard repo, so
 * `i1n check` and the translator agree. Change both together.
 */

// The space flag is left out on purpose: "50% de descuento" would read as `% d`.
// The width starts at 1-9 so it can't overlap the 0 flag and backtrack.
const PRINTF = /%%|%(\d+\$)?[-+#0,]*(?:[1-9]\d*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|q|z)?[sdiufcxX@]/g;

/**
 * Whether a match is really a literal % followed by a word: "%off",
 * "%username%", "20%de". One letter after the token is still a token ("%dh"),
 * unless a number comes before the %.
 */
const isWord = (text: string, start: number, end: number): boolean => {
  const after = text.slice(end, end + 2);
  if (/^[A-Za-z\u00C0-\u024F]{2}/.test(after)) {
    return true;
  }
  return /^[A-Za-z\u00C0-\u024F]/.test(after) && /(?:\d|\}|__)$/.test(text.slice(Math.max(0, start - 2), start));
};

/**
 * Replaces every placeholder of `text`. `positional` is true when the token
 * takes the next argument, so it can't move past another one.
 */
export const replacePrintf = (
  text: string,
  fn: (token: string, positional: boolean) => string,
): string =>
  text.replace(PRINTF, (token: string, index: string | undefined, start: number) => {
    if (token === "%%") {
      return fn(token, false);
    }
    return isWord(text, start, start + token.length) ? token : fn(token, !index);
  });

/**
 * What a translation must keep: unnumbered tokens in the same order and number,
 * since each takes the next argument; numbered ones and %% can move or repeat.
 * Empty when the text has no placeholders.
 */
export const printfSignature = (text: string): string => {
  const ordered: string[] = [];
  const free = new Set<string>();
  replacePrintf(text, (token, positional) => {
    if (positional) {
      ordered.push(token);
    } else {
      free.add(token);
    }
    return token;
  });
  return ordered.length || free.size ? JSON.stringify([ordered, [...free].sort()]) : "";
};
