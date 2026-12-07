/**
 * Word search shared by every search box (the Wall, Settings, board cards, the Marketplace): every
 * word of the query must appear somewhere in the text, in any order, case-insensitive. `-` and `_`
 * count as spaces on both sides, so "auto merge" finds "auto-merge" and "auto-merge" finds "auto merge".
 */

/** Lower-case, with `-` and `_` read as spaces. */
function fold(text: string): string {
  return text.toLowerCase().replace(/[-_]+/g, ' ');
}

/** The words of a search query, lower-cased; empty when there is nothing to search for. */
export function queryWords(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/**
 * True when every word (from `queryWords`) appears in the haystack (one string, or several searched as
 * one). No words match everything.
 */
export function matchesWords(haystack: string | ReadonlyArray<string>, words: ReadonlyArray<string>): boolean {
  if (!words.length) return true;
  const hay = fold(typeof haystack === 'string' ? haystack : haystack.join(' '));
  return words.every((w) => hay.includes(w));
}
