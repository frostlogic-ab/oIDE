import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { isSafeArtifactPath, type ArtifactFileContent, type ArtifactMeta, type DesignEdit, type DesignEditRefusal, type DesignEditsResult, type DesignSourceInfo } from '@oide/protocol';
import { applyJsxEdits, jsxSourceInfo, type JsxEdit } from './design-edits-jsx.js';
import { offsetOf, parseSourceRef, SOURCE_MAP_MAX_BYTES } from './design-source-map.js';

/**
 * Direct edits from the Design panel (`artifacts.applyDesignEdits`, screen-artifacts.md › Design
 * panel). Each edit names its element by the preview's source reference (ADR 0046): an HTML page's
 * `<path>:<offset>`, the offset of the element's start tag in the file. Main finds that tag again in
 * the saved file (as `locateSource` does) and
 * - `style`: merges the declaration into the element's `style` attribute, keeping every other
 *   declaration and its place (a new one goes last; the empty value removes one);
 * - `text`: replaces the element's content, only when it holds text and no child element;
 * - `attr`: sets one of a few text attributes (`alt`, `title`, `aria-label`, `placeholder`).
 * Every offset is one of the file as it was read, so all edits of a file are cut from the same text
 * and applied from the end. A reference that no longer lands on a start tag (the file changed) is
 * refused, as is text for an element with children and a `class` edit (React only). A React
 * design's reference (`App.jsx:12:5`) goes to design-edits-jsx.ts, which writes Tailwind classes or
 * the `style={{ … }}` object. Values were checked by the IPC schema (allow-listed property, bounded value).
 */

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** The note of the version a call writes. */
export const designEditNote = (n: number): string => `Edited in the Design panel: ${n} ${n === 1 ? 'change' : 'changes'}`;

/** An element of the file at a start-tag offset: what an edit needs to rewrite it. */
interface Located {
  /** Just past the tag name (`<h1` → after `1`): where a new attribute goes. */
  afterName: number;
  /** Decoded attribute values by name, and where each is written (`name="value"`). */
  attrs: Map<string, { value: string; start: number; end: number }>;
  /** The content between the start and the end tag, when both are written. */
  content: { start: number; end: number } | null;
  hasChildElements: boolean;
  tag: string;
}

/** Every element written in the file, by its start tag's offset. */
function elementsOf(html: string): Map<number, Located> {
  const out = new Map<number, Located>();
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const stack: Node[] = [doc];
  while (stack.length) {
    const n = stack.pop()!;
    const el = n as Partial<Element>;
    const loc = el.sourceCodeLocation;
    const start = el.tagName !== undefined ? loc?.startTag?.startOffset : undefined;
    if (start !== undefined && html[start] === '<' && loc?.startTag) {
      let afterName = start + 1;
      while (afterName < html.length && !/[\s/>]/.test(html[afterName]!)) afterName++;
      const attrs = new Map<string, { value: string; start: number; end: number }>();
      for (const a of el.attrs ?? []) {
        const at = loc.attrs?.[a.name];
        if (at && !attrs.has(a.name)) attrs.set(a.name, { value: a.value, start: at.startOffset, end: at.endOffset });
      }
      const kids = (el.childNodes ?? []) as Node[];
      out.set(start, {
        afterName,
        attrs,
        content: loc.endTag ? { start: loc.startTag.endOffset, end: loc.endTag.startOffset } : null,
        hasChildElements: kids.some((k) => (k as Partial<Element>).tagName !== undefined),
        tag: el.tagName!,
      });
    }
    stack.push(...((n as { childNodes?: Node[] }).childNodes ?? []));
    const content = (n as { content?: Node }).content; // <template>
    if (content) stack.push(content);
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

export interface DesignEditsApplied {
  /** The edited files' new text. */
  files: Map<string, string>;
  /** Indexes of the edits that went in. */
  applied: number[];
  refused: Array<{ index: number; reason: DesignEditRefusal }>;
}

/**
 * Apply edits to the files they name (`read` gives a file's text, or undefined when there is no such
 * text file). Pure: nothing is written.
 */
export function applyDesignEditsToFiles(edits: readonly DesignEdit[], read: (path: string) => string | undefined): DesignEditsApplied {
  const refused: DesignEditsApplied['refused'] = [];
  const byFile = new Map<string, Array<{ index: number; offset: number; edit: DesignEdit }>>();
  const jsxByFile = new Map<string, Array<{ index: number; line: number; column: number; edit: DesignEdit }>>();
  edits.forEach((edit, index) => {
    const ref = parseSourceRef(edit.src);
    if (!ref) return refused.push({ index, reason: 'unsupported' });
    if (!isSafeArtifactPath(ref.file)) return refused.push({ index, reason: 'missing' });
    if ('line' in ref) {
      const list = jsxByFile.get(ref.file) ?? [];
      list.push({ index, line: ref.line, column: ref.column, edit });
      return jsxByFile.set(ref.file, list);
    }
    if (edit.kind === 'class') return refused.push({ index, reason: 'unsupported' });
    const list = byFile.get(ref.file) ?? [];
    list.push({ index, offset: ref.offset, edit });
    byFile.set(ref.file, list);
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
    const elements = elementsOf(text);
    // Per element: its style changes, attribute changes and new text (the last edit of each wins).
    const work = new Map<number, { el: Located; style: Map<string, string>; attrs: Map<string, string>; text?: string }>();
    for (const { index, offset, edit } of list) {
      const el = elements.get(offset);
      if (!el) {
        refused.push({ index, reason: 'moved' });
        continue;
      }
      if (edit.kind === 'text' && (el.hasChildElements || !el.content || NOT_TEXT.test(el.tag))) {
        refused.push({ index, reason: el.hasChildElements ? 'has_children' : 'unsupported' });
        continue;
      }
      if (edit.kind === 'class') continue; // refused above: React only
      const w = work.get(offset) ?? { el, style: new Map<string, string>(), attrs: new Map<string, string>() };
      if (edit.kind === 'style') {
        w.style.delete(edit.prop);
        w.style.set(edit.prop, cssForAttr(edit.value.trim()));
      } else if (edit.kind === 'attr') w.attrs.set(edit.prop, edit.value);
      else w.text = edit.value;
      work.set(offset, w);
      applied.push(index);
    }
    if (!work.size) continue;

    // Replacements in the file's text; ranges of different elements never overlap (a text edit's
    // element has no child tags), and one element's start-tag and content ranges are apart.
    const cuts: Array<{ start: number; end: number; text: string }> = [];
    for (const w of work.values()) {
      const inserts: string[] = [];
      const setAttr = (name: string, value: string) => {
        const at = w.el.attrs.get(name);
        const written = `${name}="${attrText(value)}"`;
        if (at) cuts.push({ start: at.start, end: at.end, text: written });
        else inserts.push(` ${written}`);
      };
      if (w.style.size) {
        const merged = mergeStyle(w.el.attrs.get('style')?.value ?? '', w.style);
        const at = w.el.attrs.get('style');
        if (merged) setAttr('style', merged);
        else if (at) cuts.push({ start: at.start - (/\s/.test(text[at.start - 1] ?? '') ? 1 : 0), end: at.end, text: '' });
      }
      for (const [name, value] of w.attrs) setAttr(name, value);
      if (inserts.length) cuts.push({ start: w.el.afterName, end: w.el.afterName, text: inserts.join('') });
      if (w.text !== undefined && w.el.content) cuts.push({ start: w.el.content.start, end: w.el.content.end, text: textContent(w.text) });
    }
    cuts.sort((a, b) => b.start - a.start || b.end - a.end);
    let out = text;
    for (const c of cuts) out = out.slice(0, c.start) + c.text + out.slice(c.end);
    files.set(file, out);
  }
  applied.sort((a, b) => a - b);
  refused.sort((a, b) => a.index - b.index);
  return { files, applied, refused };
}

/** What `runDesignEdits` needs of the artifact store. */
export interface DesignEditStore {
  metaOf(id: string): ArtifactMeta;
  readFile(id: string, path: string, version?: number): Promise<ArtifactFileContent>;
  writeFiles(id: string, change: { files: Array<{ path: string; encoding: 'utf8'; data: string }>; author: string; note: string; baseVersion: number }): Promise<ArtifactMeta>;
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
export async function runDesignEdits(store: DesignEditStore, input: { id: string; baseVersion: number; edits: readonly DesignEdit[]; over?: number }): Promise<DesignEditsResult> {
  const meta = store.metaOf(input.id);
  const writeOn = input.over ?? input.baseVersion;
  if (meta.version !== writeOn || (input.over !== undefined && input.baseVersion > input.over)) {
    throw new DesignEditError(`${meta.title} changed since you opened it (now v${meta.version}, your Design panel edits are on v${input.baseVersion}).`, 'conflict');
  }
  if (meta.kind !== 'design') throw new DesignEditError(`${meta.title} is not a design.`, 'invalid_input');
  const wanted = new Set<string>();
  for (const e of input.edits) {
    const ref = parseSourceRef(e.src);
    if (ref && isSafeArtifactPath(ref.file)) wanted.add(ref.file);
  }
  const texts = new Map<string, string>();
  for (const path of wanted) {
    try {
      const c = await store.readFile(input.id, path, input.baseVersion === meta.version ? undefined : input.baseVersion);
      if (c.encoding === 'utf8') texts.set(path, c.data);
    } catch {
      // Not a file of that version: its edits are refused as missing.
    }
  }
  const result = applyDesignEditsToFiles(input.edits, (p) => texts.get(p));
  const changed = [...result.files].filter(([p, t]) => t !== texts.get(p));
  if (!result.applied.length || !changed.length) return { meta: null, applied: 0, refused: result.refused };
  const next = await store.writeFiles(input.id, {
    files: changed.map(([path, data]) => ({ path, encoding: 'utf8' as const, data })),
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
