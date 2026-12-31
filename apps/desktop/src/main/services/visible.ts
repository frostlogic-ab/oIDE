const KEEP: ReadonlySet<string> = new Set(['\n', '\t', '\u200c', '\u200d']);

/** Without control and format characters: they are invisible, and some can carry text only a model sees. */
export const visible = (s: string): string =>
  s.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}\u{e0100}-\u{e01ef}]/gu, (c) => (KEEP.has(c) || (c >= '\u0600' && c <= '\u0605') ? c : ''));
