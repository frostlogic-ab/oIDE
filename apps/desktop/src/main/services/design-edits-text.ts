/**
 * What the HTML (design-edits.ts) and the JSX (design-edits-jsx.ts) direct edits share: a file's
 * text with its element references, changed only through `splice`, which moves the references along.
 */

/** One replacement in a file's text (`start` to `end`, exclusive, becomes `text`). */
export interface Cut {
  start: number;
  end: number;
  text: string;
}

/** Where an offset goes after the cuts (ascending), or null when a cut removed it. Inserting at an offset moves it along. */
export function mapOffset(o: number, cuts: readonly Cut[]): number | null {
  let delta = 0;
  for (const c of cuts) {
    if (c.start === c.end) {
      if (o >= c.start) delta += c.text.length;
      continue;
    }
    if (o >= c.end) delta += c.text.length - (c.end - c.start);
    else if (o >= c.start) return null;
  }
  return o + delta;
}

/** Line starts strictly between `from` and `to` (positions just after a newline). */
export function lineStarts(text: string, from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = text.indexOf('\n', from); i !== -1 && i + 1 < to; i = text.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

/** Only whitespace up to the end of the line (or the file) from here. */
export const RESTOFLINE_BLANK = /^[ \t\r]*(\n|$)/;

/**
 * A file being edited: its text, and where each element reference's `<` is now. Every change goes
 * through `splice`, which moves the references along (and forgets those it cut out).
 */
export class TextDoc {
  readonly refs = new Map<string, number>();
  readonly nl: string;
  constructor(
    readonly file: string,
    public text: string,
  ) {
    this.nl = text.includes('\r\n') ? '\r\n' : '\n';
  }
  /** The text changed: what was read from it is stale. */
  protected changed(): void {}
  /** Apply non-overlapping cuts (positions in the current text). */
  splice(cuts: readonly Cut[]): void {
    const sorted = [...cuts].sort((a, b) => b.start - a.start || b.end - a.end);
    let out = this.text;
    for (const c of sorted) out = out.slice(0, c.start) + c.text + out.slice(c.end);
    const asc = [...cuts].sort((a, b) => a.start - b.start || a.end - b.end);
    for (const [ref, o] of [...this.refs]) {
      const at = mapOffset(o, asc);
      if (at === null) this.refs.delete(ref);
      else this.refs.set(ref, at);
    }
    this.text = out;
    this.changed();
  }
  /** The text and references now, for `restore`. */
  snapshot(): { text: string; refs: Map<string, number> } {
    return { text: this.text, refs: new Map(this.refs) };
  }
  /** Back to a `snapshot`. */
  restore(s: { text: string; refs: ReadonlyMap<string, number> }): void {
    this.text = s.text;
    this.refs.clear();
    for (const [k, v] of s.refs) this.refs.set(k, v);
    this.changed();
  }
  /** The whitespace before `at` on its line, when only whitespace is there; else null. */
  indentAt(at: number): string | null {
    const ls = this.text.lastIndexOf('\n', at - 1) + 1;
    const before = this.text.slice(ls, at);
    return /^[ \t]*$/.test(before) ? before : null;
  }
  /** `start`..`end` widened to whole lines when nothing else is on them (so removing it leaves no blank line). */
  lineSpan(start: number, end: number): { start: number; end: number } {
    const ls = this.text.lastIndexOf('\n', start - 1) + 1;
    const nl = this.text.indexOf('\n', end);
    const le = nl === -1 ? this.text.length : nl + 1;
    if (/^[ \t]*$/.test(this.text.slice(ls, start)) && /^[ \t\r]*\n?$/.test(this.text.slice(end, le)) && (nl !== -1 || ls > 0)) {
      // The last line of the file has no newline of its own: take the one before it instead.
      return nl === -1 ? { start: ls - 1 - (this.text[ls - 2] === '\r' ? 1 : 0), end: le } : { start: ls, end: le };
    }
    return { start, end };
  }
  /** The references inside `start`..`end` (an element, itself included), with their distance from `start`. */
  inside(start: number, end: number): Array<{ ref: string; rel: number }> {
    const out: Array<{ ref: string; rel: number }> = [];
    for (const [ref, o] of this.refs) if (o >= start && o < end) out.push({ ref, rel: o - start });
    return out;
  }
  /** The text after `at` up to its line's end is blank: what goes after it can have a line of its own. */
  lineEndsAt(at: number): boolean {
    return RESTOFLINE_BLANK.test(this.text.slice(at, at + 4096));
  }
}
