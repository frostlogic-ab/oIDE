/**
 * Takes secret values out of text before an agent reads it: as they are, in Base64 (also inside a longer Base64 text and
 * wrapped over lines), URL-encoded and JSON-escaped. Of a value with several lines, each long line goes too.
 *
 * It finds accidents. A program that changes the value in another way (reversed, hex, compressed, one letter a line) gets
 * past it (wiki vault.md › Commands with a secret).
 */

export const REMOVED = '[secret removed]';

/** Shorter lines and parts of a value stay: they are braces and common words. The whole value goes at any length. */
const PART = 8;
/** Fewer characters of Base64 than this are found everywhere. */
const BASE64_PART = 6;

/** `text` as another way to write it reads, and where each of its characters is in the original. */
interface View {
  text: string;
  start: Uint32Array;
  end: Uint32Array;
}

/** `cut`: the start of the text is missing, so what could be the rest of a value goes from its beginning. */
export function valueRemover(secrets: readonly string[]): (text: string, cut?: boolean) => string {
  const parts = [...new Set(secrets.flatMap(partsOf))];
  const plain = finder(parts);
  const url = finder(parts.flatMap(urlForms));
  const base64 = finder(parts.flatMap(base64Forms));
  // The longest way to write a character is `\u0041`.
  const longest = 6 * Math.max(0, ...parts.map((p) => p.length));

  return (text, cut = false) => {
    const hide: Array<[number, number]> = cut ? [[0, Math.min(longest, text.length)]] : [];
    plain(text, (from, to) => hide.push([from, to]));
    const through = (view: View, find: Finder, wider = 0) =>
      find(view.text, (from, to) => {
        // The characters at both ends of a piece of Base64 hold some bits of the value too, and `==` can follow.
        for (let i = 0; i < wider && BASE64_CHAR.test(view.text[from - 1] ?? ''); i++) from--;
        for (let i = 0; i < wider && BASE64_CHAR.test(view.text[to] ?? ''); i++) to++;
        hide.push([view.start[from]!, view.end[to - 1]!]);
      });
    if (text.includes('%') || text.includes('+')) through(view(text, /%[0-9a-f]{2}/gi, readPercent), url);
    if (text.includes('\\')) through(view(text, /\\(?:u[0-9a-f]{4}|["\\/bfnrt])/gi, readEscape), plain);
    through(view(text, /[\r\n_-]/g, readBase64), base64, 3);
    return without(text, hide);
  };
}

/** The value, and the pieces of it a program could print alone. */
function partsOf(secret: string): string[] {
  const parts = [secret, secret.trim()];
  const long = (s: string) => {
    const t = s.trim();
    if (t.length >= PART) parts.push(t);
  };
  const lines = (text: string) => {
    for (const line of text.split(/[\r\n]+/)) {
      long(line);
      // `NAME=value` and `name: value`: the value alone.
      const [, value] = /^(?:export\s+)?[^=\s]*?(?:=|:\s)\s*(.+)$/.exec(line.trim()) ?? [];
      if (value) long(value.replace(/^(["'])(.*)\1[,;]?$/, '$2'));
    }
  };
  if (/[\r\n]/.test(secret.trim())) lines(secret);
  for (const text of jsonTexts(secret)) {
    long(text);
    if (/[\r\n]/.test(text)) lines(text);
  }
  return parts.filter(Boolean);
}

/** The texts in a JSON file, such as the private key of a service account. */
function jsonTexts(secret: string): string[] {
  if (!/^\s*[[{]/.test(secret)) return [];
  const found: string[] = [];
  try {
    JSON.parse(secret, (_key, value: unknown) => {
      if (typeof value === 'string') found.push(value);
      return value;
    });
  } catch {
    /* not JSON */
  }
  return found;
}

/** As `readPercent` leaves them: only what is not ASCII is still encoded. A form writes a space as `+`. */
function urlForms(part: string): string[] {
  const form = Buffer.from(part, 'utf8').toString('utf8').replace(/[^\0-\x7f]+/g, encodeURIComponent);
  return form.includes(' ') ? [form, form.replaceAll(' ', '+')] : [form];
}

/** The characters that depend on nothing but the value, for each of the three places it can start at in a longer text. */
function base64Forms(part: string): string[] {
  const bytes = Buffer.from(part, 'utf8');
  return [0, 1, 2].flatMap((before) => {
    const all = Buffer.concat([Buffer.alloc(before), bytes]).toString('base64');
    const sure = all.slice(Math.ceil((before * 4) / 3), Math.floor(((before + bytes.length) * 4) / 3));
    return sure.length >= BASE64_PART ? [sure] : [];
  });
}

const BASE64_CHAR = /^[A-Za-z0-9+/=]$/;

const readPercent = (code: string): string => {
  const byte = parseInt(code.slice(1), 16);
  return byte < 0x80 ? String.fromCharCode(byte) : code.toUpperCase();
};
const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const readEscape = (code: string): string => (code.length > 2 ? String.fromCharCode(parseInt(code.slice(2), 16)) : (ESCAPES[code[1]!] ?? code[1]!));
/** Without line breaks, and the URL-safe letters as the usual ones. */
const readBase64 = (c: string): string => (c === '-' ? '+' : c === '_' ? '/' : '');

function view(text: string, codes: RegExp, read: (code: string) => string): View {
  const start = new Uint32Array(text.length);
  const end = new Uint32Array(text.length);
  const pieces: string[] = [];
  let length = 0;
  const add = (piece: string, from: number, width: number) => {
    pieces.push(piece);
    for (let i = 0; i < piece.length; i++, length++) {
      start[length] = width ? from : from + i;
      end[length] = width ? from + width : from + i + 1;
    }
  };
  let at = 0;
  for (const m of text.matchAll(codes)) {
    add(text.slice(at, m.index), at, 0);
    add(read(m[0]), m.index, m[0].length);
    at = m.index + m[0].length;
  }
  add(text.slice(at), at, 0);
  return { text: pieces.join(''), start, end };
}

type Finder = (text: string, found: (from: number, to: number) => void) => void;

/** Every place of every needle. One pass for all long ones: a file can have thousands of lines. */
function finder(needles: readonly string[]): Finder {
  const short = new Set<string>();
  const long = new Map<string, Set<string>>();
  for (const n of needles) {
    if (n.length < PART) short.add(n);
    else {
      const head = n.slice(0, PART);
      const same = long.get(head);
      if (same) same.add(n);
      else long.set(head, new Set([n]));
    }
  }
  return (text, found) => {
    for (const n of short) for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) found(i, i + n.length);
    if (!long.size) return;
    for (let i = 0; i + PART <= text.length; i++) {
      for (const n of long.get(text.slice(i, i + PART)) ?? []) if (text.startsWith(n, i)) found(i, i + n.length);
    }
  };
}

function without(text: string, hide: Array<[number, number]>): string {
  let out = '';
  let at = 0;
  let hidden = -1;
  for (const [from, to] of hide.sort((a, b) => a[0] - b[0])) {
    if (to <= from) continue;
    // One mark for places that touch or overlap.
    if (from > hidden) out += text.slice(at, from) + REMOVED;
    hidden = Math.max(hidden, to);
    at = hidden;
  }
  return out + text.slice(at);
}
