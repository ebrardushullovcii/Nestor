/** Engine markers such as `[BLANK_AUDIO]` or a lone `(music)`; never speech. */
const BRACKETED_MARKER = /\[[^\]]*\]/gu;
const LONE_PARENTHESIZED = /^\([^)]*\)$/u;

/** The chunk's words, tidied, or null when it held none. */
export function cleanTranscript(text: string): string | null {
  const words = text
    .replace(BRACKETED_MARKER, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (words.length === 0 || LONE_PARENTHESIZED.test(words)) return null;
  return /[\p{L}\p{N}]/u.test(words) ? words : null;
}
