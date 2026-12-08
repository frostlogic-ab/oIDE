import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { posix } from 'node:path';
import {
  DESIGN_ASSET_LIMITS,
  DESIGN_IMAGE_EXTENSIONS,
  designInsertKind,
  designRelativePath,
  isDesignImagePath,
  freeAssetPath,
  isSafeArtifactPath,
  type ArtifactFile,
  type ArtifactFileContent,
  type ArtifactMeta,
  type DesignAsset,
  type DesignAssets,
  type DesignBlock,
  type DesignEdit,
  type DesignEditRefusal,
  type DesignEditsResult,
  type DesignSourceInfo,
} from '@oide/protocol';
import { applyJsxEdits, jsxSourceInfo, type JsxEdit } from './design-edits-jsx.js';
import { offsetOf, parseSourceRef, SOURCE_MAP_MAX_BYTES } from './design-source-map.js';

/**
 * Direct edits from the Design panel and the Layers panel (`artifacts.applyDesignEdits`,
 * screen-artifacts.md › Direct edits, › Layers panel). Each edit names its element by the preview's
 * source reference (ADR 0046): an HTML page's `<path>:<offset>`, the offset of the element's start tag
 * in the file as it was read. Main finds that tag again (as `locateSource` does) and
 * - `style`: merges the declaration into the element's `style` attribute, keeping every other
 *   declaration and its place (a new one goes last; the empty value removes one);
 * - `text`: replaces the element's content, only when it holds text and no child element;
 * - `attr`: sets one of a few text attributes (`alt`, `title`, `aria-label`, `placeholder`);
 * - `rename`: sets (or with '' removes) its `data-name`, the name the Layers panel shows;
 * - `duplicate`: copies it right after itself (on its own line when it has one);
 * - `delete`: removes it (and its line when it has one to itself);
 * - `move`: takes it out and puts it before `beforeSrc`, or last inside `intoSrc`;
 * - `wrap` (Group): puts sibling elements in a `div` with `display: flex; flex-direction: column`;
 * - `unwrap` (Ungroup): removes an element's start and end tags, keeping what is inside;
 * - `insert` (the Insert tools, Assets): writes one of the fixed templates (`designInsertKind`), or a
 *   copy of a block's own source (an element marked `data-oide-block`, on any page; the copy loses the
 *   mark and is named after the block), last inside `intoSrc`, right after `afterSrc`, right before
 *   `beforeSrc` (an Assets drop or a placing click on the preview), or last in a page's `body`; its element is `<path>:<newId>`. Any other HTML is refused (`unsupported`);
 * - `image` (Replace image): points an `img` at an image of the design (its `srcset` goes);
 * - `block` (Make a block): sets (or with '' removes) its `data-oide-block`.
 * An image is named from the design's root (`assets/hero.png`) and written relative to the page
 * (`../assets/hero.png` from `pages/about.html`); a new one comes with the call (`assets`) and is
 * renamed when the version has that file already (`hero-2.png`).
 * Edits go in the order given, on one text per file. Every element's reference is followed through
 * the edits before it, so an edit can name an element another one moved, and the new elements of
 * this call: a `wrap`'s `div` is `<path>:<newId>`, and a `duplicate`'s copies are the copied
 * elements' references with `+<newId>` (`index.html:120+n3`), as the frame names them. Only the
 * text an edit changes is touched, and indentation is kept where the elements sit on their own lines.
 * A reference that no longer lands on a start tag (the file changed) is refused (`moved`), as is
 * text for an element with children, a `class` edit (React only), and a structural change the file
 * cannot take (the page's `html`, `head` or `body`, an element without its end tag, a move into
 * itself). A React design's reference (`App.jsx:12:5`) goes to design-edits-jsx.ts, which writes
 * Tailwind classes or the `style={{ … }}` object; structural edits of JSX are refused (`unsupported`).
 * Values were checked by the IPC schema (allow-listed property, bounded value).
 */

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** The note of the version a call writes. */
export const designEditNote = (n: number): string => `Edited in the Design panel: ${n} ${n === 1 ? 'change' : 'changes'}`;

/** An element of the file at a start-tag offset: what an edit needs to rewrite it. */
interface Located {
  /** Where its start tag's `<` is. */
  start: number;
  /** Just past the tag name (`<h1` → after `1`): where a new attribute goes. */
  afterName: number;
  /** Just past its start tag's `>`. */
  startTagEnd: number;
  /** Just past the element (its end tag, or its start tag when it has none). */
  end: number;
  /** Decoded attribute values by name, and where each is written (`name="value"`). */
  attrs: Map<string, { value: string; start: number; end: number }>;
  /** The content between the start and the end tag, when both are written. */
  content: { start: number; end: number } | null;
  endTag: { start: number; end: number } | null;
  hasChildElements: boolean;
  tag: string;
  /** Its parent's start-tag offset, or null when the parent has no tag in the file (an implied `body`). */
  parent: number | null;
  /** Whether the whole element is written (an end tag, a void element or `/>`): it can be copied and moved. */
  closed: boolean;
}

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
/** The page's own frame: never duplicated, deleted, moved, wrapped or unwrapped. */
const FIXED = /^(html|head|body)$/i;
/** Elements nothing can be moved into or unwrapped from (their content is raw text, or there is none). */
const NOT_CONTAINER = /^(script|style|template|textarea|title|xmp|iframe|noembed|noframes|noscript|plaintext|area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
/** Elements whose content's whitespace matters: their lines are never re-indented. */
const PRE = /<(pre|textarea|listing|plaintext)\b/i;

/** Every element written in the file, by its start tag's offset. */
function elementsOf(html: string): Map<number, Located> {
  const out = new Map<number, Located>();
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const stack: Array<{ n: Node; parent: number | null }> = [{ n: doc, parent: null }];
  while (stack.length) {
    const { n, parent } = stack.pop()!;
    const el = n as Partial<Element>;
    const loc = el.sourceCodeLocation;
    const start = el.tagName !== undefined ? loc?.startTag?.startOffset : undefined;
    let mine = parent;
    if (start !== undefined && html[start] === '<' && loc?.startTag) {
      mine = start;
      let afterName = start + 1;
      while (afterName < html.length && !/[\s/>]/.test(html[afterName]!)) afterName++;
      const attrs = new Map<string, { value: string; start: number; end: number }>();
      for (const a of el.attrs ?? []) {
        const at = loc.attrs?.[a.name];
        if (at && !attrs.has(a.name)) attrs.set(a.name, { value: a.value, start: at.startOffset, end: at.endOffset });
      }
      const kids = (el.childNodes ?? []) as Node[];
      const startTagEnd = loc.startTag.endOffset;
      const endTag = loc.endTag ? { start: loc.endTag.startOffset, end: loc.endTag.endOffset } : null;
      const selfClosing = html[startTagEnd - 2] === '/';
      out.set(start, {
        start,
        afterName,
        startTagEnd,
        end: endTag ? endTag.end : VOID.test(el.tagName!) || selfClosing ? startTagEnd : loc.endOffset,
        attrs,
        content: endTag ? { start: startTagEnd, end: endTag.start } : null,
        endTag,
        hasChildElements: kids.some((k) => (k as Partial<Element>).tagName !== undefined),
        tag: el.tagName!,
        parent,
        closed: !!endTag || VOID.test(el.tagName!) || selfClosing,
      });
    }
    for (const k of (n as { childNodes?: Node[] }).childNodes ?? []) stack.push({ n: k, parent: mine });
    const content = (n as { content?: Node }).content; // <template>
    if (content) stack.push({ n: content, parent: mine });
  }
  return out;
}

/** A `style` attribute's declarations, in order; text that is not `prop: value` is kept as it is. */
type Decl = { prop: string; value: string } | { raw: string };

/** Split on `;` outside quotes and parentheses. */
function splitDecls(style: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

export function parseStyle(style: string): Decl[] {
  return splitDecls(style).map((d) => {
    const m = /^(-{0,2}[A-Za-z][\w-]*)\s*:\s*([\s\S]*)$/.exec(d);
    return m ? { prop: m[1]!, value: m[2]!.trim() } : { raw: d };
  });
}

/** Set (or, with '', remove) declarations: an existing one keeps its place, a new one goes last. */
export function mergeStyle(style: string, changes: ReadonlyMap<string, string>): string {
  const decls = parseStyle(style);
  const done = new Set<string>();
  const out: Decl[] = [];
  for (const d of decls) {
    if (!('prop' in d)) {
      out.push(d);
      continue;
    }
    const key = d.prop.toLowerCase();
    if (!changes.has(key)) {
      out.push(d);
      continue;
    }
    // The first declaration of the property takes the new value; later duplicates go (they would win).
    if (done.has(key)) continue;
    done.add(key);
    const v = changes.get(key)!;
    if (v !== '') out.push({ prop: d.prop, value: v });
  }
  for (const [prop, v] of changes) if (!done.has(prop) && v !== '') out.push({ prop, value: v });
  return out.map((d) => ('prop' in d ? `${d.prop}: ${d.value}` : d.raw)).join('; ') + (out.length ? ';' : '');
}

/** A double-quoted attribute value. CSS strings use single quotes so the HTML stays readable. */
const attrText = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const cssForAttr = (v: string) => v.replace(/"/g, "'");
const textContent = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Elements whose content is not text a person reads (or is raw text the HTML parser treats apart). */
const NOT_TEXT = /^(script|style|template|textarea|title|svg|math|iframe|noscript)$/i;

/** The wrapper Group writes around sibling elements. */
export const GROUP_OPEN_TAG = '<div data-name="Frame" style="display: flex; flex-direction: column;">';

/** A React reference (`App.jsx:12:5`): not written here (its own card). */
const SCRIPT_REF = /\.(?:jsx|tsx):\d{1,7}:\d{1,7}$/i;
/** `<path>:<offset>`, `<path>:<newId>`, either with `+<newId>` copies: the file it names. */
const REF = /^(.+):((?:\d{1,9}|n\d{1,6})(?:\+n\d{1,6})*)$/;
function fileOfRef(src: string): string | undefined {
  if (SCRIPT_REF.test(src)) return undefined;
  const m = REF.exec(src);
  return m && !/\.(?:jsx|tsx)(?::|$)/i.test(m[1]!) ? m[1] : undefined;
}
/** Every reference an edit names (the element, and a move's target or a wrap's siblings). */
function refsOf(edit: DesignEdit): string[] {
  if (edit.kind === 'wrap') return edit.srcs;
  if (edit.kind === 'move') return [edit.src, (edit.beforeSrc ?? edit.intoSrc)!];
  if (edit.kind === 'insert') {
    const anchor = insertAnchor(edit);
    return anchor !== undefined ? [anchor] : [];
  }
  return [edit.src];
}
/** The element an `insert` is placed by (inside, after or before it), or undefined at the end of a page. */
const insertAnchor = (edit: Extract<DesignEdit, { kind: 'insert' }>): string | undefined => edit.intoSrc ?? edit.afterSrc ?? edit.beforeSrc;
/** The file an `insert` goes into. */
const insertFile = (edit: Extract<DesignEdit, { kind: 'insert' }>): string | undefined => edit.page ?? fileOfRef(insertAnchor(edit)!);

const IMAGE_EXT = new RegExp(`\\.(?:${DESIGN_IMAGE_EXTENSIONS.join('|')})$`, 'i');
/** A page's reference to an image of the design (protocol `designRelativePath`). */
export const relativeRef = designRelativePath;

/** What the edits of one call may use besides the files' text: images and blocks. */
export interface DesignEditContext {
  /** An image the edits name (a new asset, renamed when taken, or a file of the version): its path, or undefined. */
  image(path: string): string | undefined;
  /** A block's own source by its reference (`<path>:<offset>` of the version read), or undefined when it is not one. */
  block(src: string, to: string): { html: string; indent: string; name: string } | undefined;
}
const NO_CONTEXT: DesignEditContext = { image: () => undefined, block: () => undefined };

/** One replacement in a file's text (`start` to `end`, exclusive, becomes `text`). */
interface Cut {
  start: number;
  end: number;
  text: string;
}

/**
 * A file being edited: its text, and where each element reference's start tag is now. Every change
 * goes through `splice`, which moves the references along (and forgets those it cut out).
 */
class FileDoc {
  readonly refs = new Map<string, number>();
  /** The images (paths from the design's root) the applied edits point at. */
  readonly images = new Set<string>();
  private els: Map<number, Located> | null = null;
  readonly nl: string;
  constructor(
    readonly file: string,
    public text: string,
  ) {
    for (const o of this.elements().keys()) this.refs.set(`${file}:${o}`, o);
    this.nl = text.includes('\r\n') ? '\r\n' : '\n';
  }
  elements(): Map<number, Located> {
    this.els ??= elementsOf(this.text);
    return this.els;
  }
  locate(src: string): Located | undefined {
    const o = this.refs.get(src);
    return o === undefined ? undefined : this.elements().get(o);
  }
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
    this.els = null;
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
}

/** Where an offset goes after the cuts (ascending), or null when a cut removed it. Inserting at an offset moves it along. */
function mapOffset(o: number, cuts: readonly Cut[]): number | null {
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

/** The references inside an element (itself included), with their distance from its start. */
function inside(doc: FileDoc, el: Located): Array<{ ref: string; rel: number }> {
  const out: Array<{ ref: string; rel: number }> = [];
  for (const [ref, o] of doc.refs) if (o >= el.start && o < el.end) out.push({ ref, rel: o - el.start });
  return out;
}

/** Line starts strictly between `from` and `to` (positions just after a newline). */
function lineStarts(text: string, from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = text.indexOf('\n', from); i !== -1 && i + 1 < to; i = text.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

type Refusal = DesignEditRefusal;

/** Where a new last child of `target` goes: a line of its own before the end tag's when that has one. */
function intoPlace(doc: FileDoc, target: Located, skip?: number): { at: number; pre: string; post: string; indent: string | null } {
  const text = doc.text;
  const e = target.endTag!.start;
  const ind = doc.indentAt(e);
  if (ind !== null && text.lastIndexOf('\n', e - 1) + 1 > target.startTagEnd) {
    // The end tag has a line of its own: a new line before it, indented like the last child (else one level in).
    const at = text.lastIndexOf('\n', e - 1) + 1;
    const last = [...doc.elements().values()].filter((c) => c.parent === target.start && c.start !== skip).sort((a, b) => b.start - a.start)[0];
    const childInd = (last && doc.indentAt(last.start)) ?? `${ind}${ind.includes('\t') ? '\t' : '  '}`;
    return { at, pre: childInd, post: doc.nl, indent: childInd };
  }
  return { at: e, pre: '', post: '', indent: null };
}

/** `insert`: a fixed template or a block's copy, inside, after or before an element, or at the end of the page. */
function insert(doc: FileDoc, edit: Extract<DesignEdit, { kind: 'insert' }>, ctx: DesignEditContext): Refusal | null {
  const text = doc.text;
  const nl = doc.nl;
  if (doc.refs.has(`${doc.file}:${edit.newId}`)) return 'unsupported';
  let html: string;
  let fromIndent = '';
  let image: string | undefined;
  if (edit.html !== undefined) {
    const kind = designInsertKind(edit.html);
    if (!kind) return 'unsupported';
    html = edit.html;
    if (kind === 'image') {
      const m = /^<img src="([^"]+)"/.exec(html)!;
      image = ctx.image(m[1]!);
      if (!image) return 'missing';
      html = `<img src="${attrText(relativeRef(doc.file, image))}"${html.slice(m[0].length)}`;
    }
  } else {
    const b = ctx.block(edit.block!, doc.file);
    if (!b) return 'unsupported';
    html = b.html;
    fromIndent = b.indent;
  }
  let at: number;
  let pre = '';
  let post = '';
  let indent: string | null = null;
  if (edit.afterSrc !== undefined) {
    const el = doc.locate(edit.afterSrc);
    if (!el) return 'moved';
    if (FIXED.test(el.tag) || !el.closed) return 'unsupported';
    at = el.end;
    const ind = doc.indentAt(el.start);
    if (ind !== null && /^[ \t\r]*(\n|$)/.test(text.slice(el.end))) {
      pre = `${nl}${ind}`;
      indent = ind;
    }
  } else if (edit.beforeSrc !== undefined) {
    const el = doc.locate(edit.beforeSrc);
    if (!el) return 'moved';
    if (FIXED.test(el.tag)) return 'unsupported';
    at = el.start;
    const ind = doc.indentAt(el.start);
    if (ind !== null) {
      post = `${nl}${ind}`;
      indent = ind;
    }
  } else {
    let target: Located | undefined;
    if (edit.intoSrc !== undefined) {
      target = doc.locate(edit.intoSrc);
      if (!target) return 'moved';
      if (!target.endTag || NOT_CONTAINER.test(target.tag) || /^(html|head)$/i.test(target.tag)) return 'unsupported';
    } else {
      if (edit.page !== doc.file) return 'unsupported';
      target = [...doc.elements().values()].find((e) => e.tag === 'body' && e.endTag);
    }
    if (target) ({ at, pre, post, indent } = intoPlace(doc, target));
    else {
      // A page with no `</body>` written (a fragment): at its end, before `</html>` when that is written.
      const close = /<\/html\s*>/i.exec(text);
      at = close ? close.index : text.replace(/\s+$/, '').length;
      pre = at > 0 ? nl : '';
      if (close) post = nl;
      indent = '';
    }
  }
  html = html.replace(/\r?\n/g, nl);
  if (indent !== null && html.includes('\n') && !PRE.test(html)) {
    html = html
      .split(nl)
      .map((line, i) => (i === 0 || !line.startsWith(fromIndent) ? line : indent + line.slice(fromIndent.length)))
      .join(nl);
  }
  doc.splice([{ start: at, end: at, text: pre + html + post }]);
  doc.refs.set(`${doc.file}:${edit.newId}`, at + pre.length);
  if (image) doc.images.add(image);
  return null;
}

type StructuralEdit = Exclude<DesignEdit, { kind: 'style' | 'text' | 'attr' | 'rename' | 'class' | 'image' | 'block' }>;
type PropertyEdit = Extract<DesignEdit, { kind: 'style' | 'text' | 'attr' | 'rename' | 'image' | 'block' }>;

/** One structural edit on the file; a refusal reason, or null when it went in. */
function structural(doc: FileDoc, edit: StructuralEdit, ctx: DesignEditContext): Refusal | null {
  const text = doc.text;
  const nl = doc.nl;
  if (edit.kind === 'insert') return insert(doc, edit, ctx);
  if (edit.kind === 'wrap') {
    const els: Located[] = [];
    for (const src of edit.srcs) {
      const el = doc.locate(src);
      if (!el) return 'moved';
      els.push(el);
    }
    const parent = els[0]!.parent;
    if (new Set(els.map((e) => e.start)).size !== els.length || els.some((e) => !e.closed || FIXED.test(e.tag) || e.parent !== parent)) return 'unsupported';
    if (doc.refs.has(`${doc.file}:${edit.newId}`)) return 'unsupported';
    els.sort((a, b) => a.start - b.start);
    const first = els[0]!;
    const lastEnd = Math.max(...els.map((e) => e.end));
    const ind = doc.indentAt(first.start);
    const cuts: Cut[] = [];
    const own = ind !== null && /^[ \t\r]*(\n|$)/.test(text.slice(lastEnd));
    if (own) {
      const unit = ind.includes('\t') ? '\t' : '  ';
      cuts.push({ start: first.start, end: first.start, text: `${GROUP_OPEN_TAG}${nl}${ind}${unit}` });
      if (!PRE.test(text.slice(first.start, lastEnd))) for (const ls of lineStarts(text, first.start, lastEnd)) cuts.push({ start: ls, end: ls, text: unit });
      cuts.push({ start: lastEnd, end: lastEnd, text: `${nl}${ind}</div>` });
    } else {
      cuts.push({ start: first.start, end: first.start, text: GROUP_OPEN_TAG }, { start: lastEnd, end: lastEnd, text: '</div>' });
    }
    doc.splice(cuts);
    doc.refs.set(`${doc.file}:${edit.newId}`, first.start);
    return null;
  }
  const el = doc.locate(edit.src);
  if (!el) return 'moved';
  if (FIXED.test(el.tag)) return 'unsupported';
  if (edit.kind === 'unwrap') {
    if (!el.endTag || NOT_CONTAINER.test(el.tag)) return 'unsupported';
    const open = doc.lineSpan(el.start, el.startTagEnd);
    const close = doc.lineSpan(el.endTag.start, el.endTag.end);
    const cuts: Cut[] = [
      { start: open.start, end: open.end, text: '' },
      { start: close.start, end: close.end, text: '' },
    ];
    // Lines inside move out one level, when the tags had lines of their own.
    const ind = doc.indentAt(el.start);
    if (ind !== null && open.end > el.startTagEnd && close.start < el.endTag.start && !PRE.test(text.slice(el.startTagEnd, el.endTag.start))) {
      for (const ls of [open.end, ...lineStarts(text, open.end, close.start)]) {
        if (ls >= close.start) continue;
        const extra = /^[ \t]*/.exec(text.slice(ls, ls + 200))![0];
        if (!extra.startsWith(ind) || extra.length <= ind.length) continue;
        const unit = extra[ind.length] === '\t' ? 1 : Math.min(2, extra.length - ind.length);
        cuts.push({ start: ls + ind.length, end: ls + ind.length + unit, text: '' });
      }
    }
    doc.splice(cuts);
    return null;
  }
  if (!el.closed) return 'unsupported';
  if (edit.kind === 'delete') {
    doc.splice([{ ...doc.lineSpan(el.start, el.end), text: '' }]);
    return null;
  }
  const block = text.slice(el.start, el.end);
  if (edit.kind === 'duplicate') {
    const copies = inside(doc, el).map(({ ref, rel }) => ({ ref: `${ref}+${edit.newId}`, rel }));
    if (copies.some((c) => doc.refs.has(c.ref))) return 'unsupported';
    const ind = doc.indentAt(el.start);
    const pre = ind !== null && /^[ \t\r]*(\n|$)/.test(text.slice(el.end)) ? `${nl}${ind}` : '';
    doc.splice([{ start: el.end, end: el.end, text: pre + block }]);
    for (const c of copies) doc.refs.set(c.ref, el.end + pre.length + c.rel);
    return null;
  }
  // move
  const target = doc.locate((edit.beforeSrc ?? edit.intoSrc)!);
  if (!target) return 'moved';
  if (target.start >= el.start && target.start < el.end) return 'unsupported';
  let at: number;
  let pre = '';
  let post = '';
  if (edit.beforeSrc !== undefined) {
    if (FIXED.test(target.tag)) return 'unsupported';
    at = target.start;
    const ind = doc.indentAt(target.start);
    if (ind !== null) post = `${nl}${ind}`;
  } else {
    if (!target.endTag || NOT_CONTAINER.test(target.tag) || /^(html|head)$/i.test(target.tag)) return 'unsupported';
    ({ at, pre, post } = intoPlace(doc, target, el.start));
  }
  const moving = inside(doc, el);
  for (const m of moving) doc.refs.delete(m.ref);
  const gone = doc.lineSpan(el.start, el.end);
  doc.splice([
    { start: at, end: at, text: pre + block + post },
    { start: gone.start, end: gone.end, text: '' },
  ]);
  const newStart = (gone.end <= at ? at - (gone.end - gone.start) : at) + pre.length;
  for (const m of moving) doc.refs.set(m.ref, newStart + m.rel);
  return null;
}

/** A run of property edits (style, text, attr, rename) on the file: cut from the same text, applied at once. */
function properties(doc: FileDoc, run: ReadonlyArray<{ index: number; edit: PropertyEdit }>, applied: number[], refused: DesignEditsApplied['refused'], ctx: DesignEditContext): void {
  const text = doc.text;
  // Per element: its style changes, attribute changes (null removes) and new text (the last edit of each wins).
  const work = new Map<number, { el: Located; style: Map<string, string>; attrs: Map<string, string | null>; text?: string }>();
  for (const { index, edit } of run) {
    const el = doc.locate(edit.src);
    if (!el) {
      refused.push({ index, reason: 'moved' });
      continue;
    }
    if (edit.kind === 'text' && (el.hasChildElements || !el.content || NOT_TEXT.test(el.tag))) {
      refused.push({ index, reason: el.hasChildElements ? 'has_children' : 'unsupported' });
      continue;
    }
    if ((edit.kind === 'image' && el.tag !== 'img') || (edit.kind === 'block' && FIXED.test(el.tag))) {
      refused.push({ index, reason: 'unsupported' });
      continue;
    }
    const image = edit.kind === 'image' ? ctx.image(edit.value) : undefined;
    if (edit.kind === 'image' && !image) {
      refused.push({ index, reason: 'missing' });
      continue;
    }
    const w = work.get(el.start) ?? { el, style: new Map<string, string>(), attrs: new Map<string, string | null>() };
    if (image) {
      // The new picture wins: a `srcset` would keep showing the old one.
      w.attrs.set('src', relativeRef(doc.file, image));
      if (el.attrs.has('srcset')) w.attrs.set('srcset', null);
      doc.images.add(image);
    } else if (edit.kind === 'block') w.attrs.set('data-oide-block', edit.value.trim() || null);
    else if (edit.kind === 'style') {
      w.style.delete(edit.prop);
      w.style.set(edit.prop, cssForAttr(edit.value.trim()));
    } else if (edit.kind === 'attr') w.attrs.set(edit.prop, edit.value);
    else if (edit.kind === 'rename') w.attrs.set('data-name', edit.value.trim() || null);
    else if (edit.kind === 'text') w.text = edit.value;
    work.set(el.start, w);
    applied.push(index);
  }
  if (!work.size) return;

  // Replacements in the file's text; ranges of different elements never overlap (a text edit's
  // element has no child tags), and one element's start-tag and content ranges are apart.
  const cuts: Cut[] = [];
  for (const w of work.values()) {
    const inserts: string[] = [];
    const removeAttr = (name: string) => {
      const at = w.el.attrs.get(name);
      if (at) cuts.push({ start: at.start - (/\s/.test(text[at.start - 1] ?? '') ? 1 : 0), end: at.end, text: '' });
    };
    const setAttr = (name: string, value: string) => {
      const at = w.el.attrs.get(name);
      const written = `${name}="${attrText(value)}"`;
      if (at) cuts.push({ start: at.start, end: at.end, text: written });
      else inserts.push(` ${written}`);
    };
    if (w.style.size) {
      const merged = mergeStyle(w.el.attrs.get('style')?.value ?? '', w.style);
      if (merged) setAttr('style', merged);
      else removeAttr('style');
    }
    for (const [name, value] of w.attrs) {
      if (value === null) removeAttr(name);
      else setAttr(name, value);
    }
    if (inserts.length) cuts.push({ start: w.el.afterName, end: w.el.afterName, text: inserts.join('') });
    if (w.text !== undefined && w.el.content) cuts.push({ start: w.el.content.start, end: w.el.content.end, text: textContent(w.text) });
  }
  doc.splice(cuts);
}

export interface DesignEditsApplied {
  /** The edited files' new text. */
  files: Map<string, string>;
  /** Indexes of the edits that went in. */
  applied: number[];
  refused: Array<{ index: number; reason: DesignEditRefusal }>;
  /** The images (paths from the design's root) the applied edits point at. */
  images: Set<string>;
}

/**
 * Apply edits to the files they name (`read` gives a file's text, or undefined when there is no such
 * text file), in order. Pure: nothing is written.
 */
export function applyDesignEditsToFiles(edits: readonly DesignEdit[], read: (path: string) => string | undefined, ctx: DesignEditContext = NO_CONTEXT): DesignEditsApplied {
  const refused: DesignEditsApplied['refused'] = [];
  const byFile = new Map<string, Array<{ index: number; edit: DesignEdit }>>();
  const jsxByFile = new Map<string, Array<{ index: number; line: number; column: number; edit: JsxEdit['edit'] }>>();
  const images = new Set<string>();
  edits.forEach((edit, index) => {
    const anchor = edit.kind === 'wrap' ? undefined : edit.kind === 'insert' ? insertAnchor(edit) : edit.src;
    const ref = anchor === undefined ? undefined : parseSourceRef(anchor);
    // A React reference (`App.jsx:12:5`): property edits, and a template inserted into an element, in design-edits-jsx.ts.
    if (ref && 'line' in ref) {
      if (!isSafeArtifactPath(ref.file)) return refused.push({ index, reason: 'missing' });
      const jsxInsert = edit.kind === 'insert' && edit.intoSrc !== undefined && edit.html !== undefined;
      if (edit.kind !== 'style' && edit.kind !== 'text' && edit.kind !== 'attr' && edit.kind !== 'class' && !jsxInsert) return refused.push({ index, reason: 'unsupported' });
      const list = jsxByFile.get(ref.file) ?? [];
      list.push({ index, line: ref.line, column: ref.column, edit: edit as JsxEdit['edit'] });
      return jsxByFile.set(ref.file, list);
    }
    if (edit.kind === 'class') return refused.push({ index, reason: 'unsupported' });
    if (edit.kind === 'insert' && edit.page !== undefined && /\.(?:jsx|tsx|js|ts)$/i.test(edit.page)) return refused.push({ index, reason: 'unsupported' });
    const files = edit.kind === 'insert' ? [insertFile(edit)] : refsOf(edit).map(fileOfRef);
    const file = files[0];
    if (!file || files.some((f) => f !== file)) return refused.push({ index, reason: 'unsupported' });
    if (!isSafeArtifactPath(file)) return refused.push({ index, reason: 'missing' });
    const list = byFile.get(file) ?? [];
    list.push({ index, edit });
    byFile.set(file, list);
  });

  const files = new Map<string, string>();
  const applied: number[] = [];
  /** The file's text, or undefined with its edits refused (no such file, or too large). */
  const textOf = (file: string, list: ReadonlyArray<{ index: number }>) => {
    const text = read(file);
    const reason = text === undefined ? 'missing' : Buffer.byteLength(text, 'utf8') > SOURCE_MAP_MAX_BYTES ? 'unsupported' : null;
    if (reason) for (const e of list) refused.push({ index: e.index, reason });
    return reason ? undefined : text;
  };
  for (const [file, list] of jsxByFile) {
    const text = textOf(file, list);
    if (text === undefined) continue;
    const located: JsxEdit[] = [];
    for (const e of list) {
      const offset = offsetOf(text, e.line, e.column);
      if (offset === -1 || text[offset] !== '<') refused.push({ index: e.index, reason: 'moved' });
      else located.push({ index: e.index, offset, edit: e.edit });
    }
    const r = applyJsxEdits(text, located);
    applied.push(...r.applied);
    refused.push(...r.refused);
    if (r.applied.length) files.set(file, r.text);
  }
  for (const [file, list] of byFile) {
    const text = textOf(file, list);
    if (text === undefined) continue;
    const doc = new FileDoc(file, text);
    const before = applied.length;
    let run: Array<{ index: number; edit: PropertyEdit }> = [];
    const flush = () => {
      if (run.length) properties(doc, run, applied, refused, ctx);
      run = [];
    };
    for (const { index, edit } of list) {
      if (edit.kind === 'class') continue; // refused above: React only
      if (edit.kind === 'style' || edit.kind === 'text' || edit.kind === 'attr' || edit.kind === 'rename' || edit.kind === 'image' || edit.kind === 'block') {
        run.push({ index, edit });
        continue;
      }
      flush();
      const reason = structural(doc, edit, ctx);
      if (reason) refused.push({ index, reason });
      else applied.push(index);
    }
    flush();
    if (applied.length > before) {
      files.set(file, doc.text);
      for (const i of doc.images) images.add(i);
    }
  }
  applied.sort((a, b) => a - b);
  refused.sort((a, b) => a.index - b.index);
  return { files, applied, refused, images };
}

/** What `runDesignEdits` needs of the artifact store. */
export interface DesignEditStore {
  metaOf(id: string): ArtifactMeta;
  files(id: string, version?: number): Promise<ArtifactFile[]>;
  readFile(id: string, path: string, version?: number): Promise<ArtifactFileContent>;
  writeFiles(id: string, change: { files: Array<{ path: string; encoding: 'utf8' | 'base64'; data: string }>; author: string; note: string; baseVersion: number }): Promise<ArtifactMeta>;
}

const BLOCK_ATTR = 'data-oide-block';
const BLOCK_REF = /^(.+):(\d{1,9})$/;
const HTML_PAGE = /\.html?$/i;

/**
 * A block's copy from its own source: the element's text with its mark (`data-oide-block`) and any
 * `data-oide-src` taken out, named after the block (`data-name`) unless it has a name; and the
 * indentation of its first line, so the lines after it can be indented where it goes.
 */
function blockCopy(text: string, els: ReadonlyMap<number, Located>, el: Located, name: string, from: string, to: string): { html: string; indent: string } {
  const cuts: Cut[] = [];
  const moving = posix.dirname(from) !== posix.dirname(to);
  // Every element of the block (itself and those inside it): marks out, and its URLs for the new page.
  for (const e of els.values()) {
    if (e.start < el.start || e.start >= el.end) continue;
    for (const [a, at] of e.attrs) {
      const lower = a.toLowerCase();
      if (lower === BLOCK_ATTR || lower === 'data-oide-src') {
        // A block inside the block stays a plain element in the copy (only the original is listed in Assets).
        cuts.push({ start: at.start - (/\s/.test(text[at.start - 1] ?? '') ? 1 : 0), end: at.end, text: '' });
        continue;
      }
      if (!moving) continue;
      const value = URL_ATTRS.has(lower) ? rebaseUrl(at.value, from, to) : lower === 'srcset' ? rebaseSrcset(at.value, from, to) : lower === 'style' ? rebaseCssUrls(at.value, from, to) : at.value;
      if (value !== at.value) cuts.push({ start: at.start, end: at.end, text: `${a}="${attrText(lower === 'style' ? cssForAttr(value) : value)}"` });
    }
  }
  if (!el.attrs.has('data-name') && name) cuts.push({ start: el.afterName, end: el.afterName, text: ` data-name="${attrText(name)}"` });
  let html = text.slice(el.start, el.end);
  for (const c of cuts.sort((a, b) => b.start - a.start || b.end - a.end)) html = html.slice(0, c.start - el.start) + c.text + html.slice(c.end - el.start);
  const ls = text.lastIndexOf('\n', el.start - 1) + 1;
  const before = text.slice(ls, el.start);
  return { html, indent: /^[ \t]*$/.test(before) ? before : '' };
}

/** Attributes holding one URL that a block copied to a page in another folder must follow. */
const URL_ATTRS = new Set(['src', 'href', 'poster', 'action', 'data', 'xlink:href']);

/**
 * A URL written on page `from`, as page `to` must write it to reach the same file: relative ones
 * only (no scheme, no `/`, `//` or `#` start, not empty); one that climbs out of the design stays.
 * Its query and fragment are kept.
 */
export function rebaseUrl(url: string, from: string, to: string): string {
  const t = url.trim();
  if (!t || /^(?:[a-z][a-z0-9+.-]*:|\/|#|\{)/i.test(t)) return url;
  const cut = t.search(/[?#]/);
  const path = cut === -1 ? t : t.slice(0, cut);
  const rest = cut === -1 ? '' : t.slice(cut);
  if (!path) return url;
  let decoded: string;
  try {
    decoded = decodeURI(path);
  } catch {
    return url;
  }
  const joined = posix.normalize(posix.join(posix.dirname(from), decoded));
  if (joined.startsWith('..') || posix.isAbsolute(joined)) return url;
  return designRelativePath(to, joined) + rest;
}
/** `srcset`: each candidate's URL rebased, its descriptor kept. */
function rebaseSrcset(v: string, from: string, to: string): string {
  return v
    .split(',')
    .map((part) => part.replace(/^(\s*)(\S+)/, (_m, sp: string, u: string) => sp + rebaseUrl(u, from, to)))
    .join(',');
}
/** `url(…)` in an inline style, rebased (quotes kept). */
function rebaseCssUrls(v: string, from: string, to: string): string {
  return v.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (m, q: string, u: string) => {
    const r = rebaseUrl(u, from, to);
    return r === u ? m : `url(${q}${r}${q})`;
  });
}

/** The blocks of one HTML page: its elements marked `data-oide-block`. */
function blocksOf(file: string, text: string): DesignBlock[] {
  const out: DesignBlock[] = [];
  const els = elementsOf(text);
  for (const el of els.values()) {
    const name = el.attrs.get(BLOCK_ATTR)?.value.replace(/\s+/g, ' ').trim();
    if (!name || !el.closed || FIXED.test(el.tag)) continue;
    // As a page at the design's root would write it (the frame's live copy; main rebases it again for the page it goes into).
    const { html } = blockCopy(text, els, el, name.slice(0, 100), file, posix.basename(file));
    out.push({ name: name.slice(0, 100), file, src: `${file}:${el.start}`, tag: el.tag.slice(0, 40), ...(html.length <= 100_000 ? { html } : {}) });
  }
  return out.sort((a, b) => Number(a.src.slice(file.length + 1)) - Number(b.src.slice(file.length + 1)));
}

/** At most this many pages are read for blocks. */
const BLOCK_PAGES_MAX = 60;

/**
 * `artifacts.designAssets` (Assets panel): the blocks of every HTML page of the version (elements
 * marked `data-oide-block`), and its image files.
 */
export async function designAssets(store: Pick<DesignEditStore, 'files' | 'readFile'>, input: { id: string; version?: number }): Promise<DesignAssets> {
  const files = await store.files(input.id, input.version);
  const images = files.filter((f) => isDesignImagePath(f.path)).map((f) => ({ path: f.path, size: f.size }));
  const blocks: DesignBlock[] = [];
  for (const f of files.filter((x) => x.text && HTML_PAGE.test(x.path) && x.size <= SOURCE_MAP_MAX_BYTES).slice(0, BLOCK_PAGES_MAX)) {
    try {
      const c = await store.readFile(input.id, f.path, input.version);
      if (c.encoding === 'utf8') blocks.push(...blocksOf(f.path, c.data));
    } catch {
      // Gone meanwhile: no blocks from it.
    }
  }
  return { blocks: blocks.slice(0, 500), images: images.slice(0, 500) };
}

/** A store error with a code the IPC layer passes on (`conflict`). */
class DesignEditError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/**
 * `artifacts.applyDesignEdits`: read the files of `baseVersion`, apply, write one version. Refuses
 * with `conflict` when the artifact moved on from `baseVersion` and `over` is not the version it is
 * at now; with `over`, the edited files of `baseVersion` are written on top of it (Keep mine).
 */
export async function runDesignEdits(store: DesignEditStore, input: { id: string; baseVersion: number; edits: readonly DesignEdit[]; over?: number; assets?: readonly DesignAsset[] }): Promise<DesignEditsResult> {
  const meta = store.metaOf(input.id);
  const writeOn = input.over ?? input.baseVersion;
  if (meta.version !== writeOn || (input.over !== undefined && input.baseVersion > input.over)) {
    throw new DesignEditError(`${meta.title} changed since you opened it (now v${meta.version}, your Design panel edits are on v${input.baseVersion}).`, 'conflict');
  }
  if (meta.kind !== 'design') throw new DesignEditError(`${meta.title} is not a design.`, 'invalid_input');
  const version = input.baseVersion === meta.version ? undefined : input.baseVersion;
  const wanted = new Set<string>();
  /** Blocks this call marks (`block` edits), by reference: they may be inserted before they are saved. */
  const marked = new Map<string, string>();
  const add = (file: string | undefined) => file && isSafeArtifactPath(file) && wanted.add(file);
  for (const e of input.edits) {
    for (const src of refsOf(e)) {
      const ref = parseSourceRef(src);
      add(ref && 'line' in ref ? ref.file : fileOfRef(src));
    }
    if (e.kind === 'insert') {
      add(e.page);
      if (e.block !== undefined) add(BLOCK_REF.exec(e.block)?.[1]);
    }
    if (e.kind === 'block') marked.set(e.src, e.value.trim());
  }
  const texts = new Map<string, string>();
  for (const path of wanted) {
    try {
      const c = await store.readFile(input.id, path, version);
      if (c.encoding === 'utf8') texts.set(path, c.data);
    } catch {
      // Not a file of that version: its edits are refused as missing.
    }
  }
  // Images: a new one goes to `assets/<name>` (renamed when the version has that file), an existing one must be a file of the version.
  const needsFiles = (input.assets?.length ?? 0) > 0 || input.edits.some((e) => e.kind === 'image' || (e.kind === 'insert' && e.html?.startsWith('<img')));
  const existing = needsFiles ? new Set((await store.files(input.id, version)).map((f) => f.path)) : new Set<string>();
  const assetPath = new Map<string, string>();
  const assetData = new Map<string, string>();
  for (const a of input.assets ?? []) {
    if (assetPath.has(a.path)) continue;
    const bytes = Buffer.from(a.data, 'base64');
    if (!bytes.length || bytes.length > DESIGN_ASSET_LIMITS.bytes) throw new DesignEditError(`${a.path} is empty or larger than ${DESIGN_ASSET_LIMITS.bytes / 1024 / 1024} MB.`, 'invalid_input');
    const path = freeAssetPath(a.path.slice('assets/'.length), [...existing, ...assetPath.values()]);
    assetPath.set(a.path, path);
    assetData.set(path, bytes.toString('base64'));
  }
  const elementsByFile = new Map<string, Map<number, Located>>();
  const ctx: DesignEditContext = {
    image: (p) => assetPath.get(p) ?? (existing.has(p) && IMAGE_EXT.test(p) ? p : undefined),
    block: (src, to) => {
      const m = BLOCK_REF.exec(src);
      const text = m ? texts.get(m[1]!) : undefined;
      if (!m || text === undefined || !HTML_PAGE.test(m[1]!)) return undefined;
      let els = elementsByFile.get(m[1]!);
      if (!els) elementsByFile.set(m[1]!, (els = elementsOf(text)));
      const el = els.get(Number(m[2]));
      const name = marked.get(src) ?? el?.attrs.get(BLOCK_ATTR)?.value.trim();
      if (!el || !name || !el.closed || FIXED.test(el.tag)) return undefined;
      return { ...blockCopy(text, els, el, name, m[1]!, to), name };
    },
  };
  const result = applyDesignEditsToFiles(input.edits, (p) => texts.get(p), ctx);
  const changed = [...result.files].filter(([p, t]) => t !== texts.get(p));
  if (!result.applied.length || !changed.length) return { meta: null, applied: 0, refused: result.refused };
  const newImages = [...result.images].filter((p) => assetData.has(p));
  const next = await store.writeFiles(input.id, {
    files: [...changed.map(([path, data]) => ({ path, encoding: 'utf8' as const, data })), ...newImages.map((path) => ({ path, encoding: 'base64' as const, data: assetData.get(path)! }))],
    author: 'user',
    note: designEditNote(result.applied.length),
    baseVersion: writeOn,
  });
  return { meta: next, applied: result.applied.length, refused: result.refused };
}

/**
 * `artifacts.designSource`: what the Design panel can edit of a React element (its `className`
 * classes, whether its text is plain), read from the file of `version` (the current one when absent).
 */
export async function designSourceInfo(store: Pick<DesignEditStore, 'readFile'>, input: { id: string; version?: number; src: string }): Promise<DesignSourceInfo> {
  const none: DesignSourceInfo = { found: false, classes: null, classCode: false, text: 'none' };
  const ref = parseSourceRef(input.src);
  if (!ref || !('line' in ref) || !isSafeArtifactPath(ref.file)) return none;
  let text: string;
  try {
    const c = await store.readFile(input.id, ref.file, input.version);
    if (c.encoding !== 'utf8' || Buffer.byteLength(c.data, 'utf8') > SOURCE_MAP_MAX_BYTES) return none;
    text = c.data;
  } catch {
    return none;
  }
  const offset = offsetOf(text, ref.line, ref.column);
  return offset === -1 || text[offset] !== '<' ? none : jsxSourceInfo(text, offset);
}
