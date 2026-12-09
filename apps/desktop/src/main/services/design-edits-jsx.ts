import { classesOf, designInsertKind, DESIGN_INSERT_JSX, editClassList, tailwindFor, tailwindGroupOf, toggleClass, type DesignEdit, type DesignEditRefusal, type DesignSourceInfo } from '@oide/protocol';
import { readJsx, type JsxElementInfo, type JsxNode, type JsxObject, type JsxSource } from '../../artifact-runtime/jsx-source.js';
import { lineStarts, TextDoc, type Cut } from './design-edits-text.js';

/**
 * Direct edits of a React design (`.jsx` / `.tsx`; screen-artifacts.md › Design panel), in the
 * design's own language. Each edit names its element by the preview's `<file>:<line>:<column>`
 * (ADR 0046), the `<` of its JSX start tag, read with Sucrase's tokenizer (jsx-source.ts `readJsx`):
 *
 * - `style`: when the element's `className` is a string (or it has none in a design that writes
 *   Tailwind classes) and the declaration has a utility (tailwind.ts `tailwindFor`), its class:
 *   the unprefixed class of that group is replaced (`text-xl` → `text-3xl`, `md:text-xl` stays) or
 *   one is added, off-scale values as arbitrary ones (`text-[33px]`); an inline declaration of the
 *   same property goes, so the class shows. Otherwise (`className={cx(…)}`, `font-family`, …) it is
 *   merged into the `style={{ … }}` object literal (or `style={{ ...expr, … }}`), or one is added.
 * - `class`: adds or removes one class of a `className` string (the class chips); refused as
 *   `expression` when the `className` is code.
 * - `text`: replaces the element's text when it is plain JSX text (or string literals); an
 *   expression child (`{title}`) is refused as `expression` (Ask the agent), elements as `has_children`.
 * - `attr`: sets `alt`, `title`, `aria-label` or `placeholder` when it is a string or absent.
 * - `insert` (the Insert tools): a fixed template's JSX form, as the last child of an element whose
 *   children are static (text and elements, no `{expression}`: a list made in code would not keep it);
 *   else `expression` (Ask the agent). Images and blocks are not inserted into JSX (`unsupported`).
 * Every offset is one of the file as it was read; the cuts are applied from the end.
 */

/** A property edit of a React file (or a template inserted into an element). */
export type JsxPropertyEdit = Extract<DesignEdit, { kind: 'style' | 'text' | 'attr' | 'class' | 'insert' | 'rename' }>;
/** A structural edit of a React file (Layers). */
export type JsxStructuralEdit = Extract<DesignEdit, { kind: 'duplicate' | 'delete' | 'move' | 'wrap' | 'unwrap' }>;
/** Every edit main writes into a React file. */
export type JsxFileEdit = JsxPropertyEdit | JsxStructuralEdit;

/** One edit of a React file at the offset of its element's `<`. */
export interface JsxEdit {
  index: number;
  offset: number;
  edit: JsxPropertyEdit;
}

export interface JsxEditsResult {
  /** The new text (the same text when nothing was applied). */
  text: string;
  applied: number[];
  refused: Array<{ index: number; reason: DesignEditRefusal }>;
}

const camel = (prop: string) => prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
/** A JS string literal for a CSS value (values never hold `\`: the IPC schema refuses it). */
const jsString = (v: string) => (v.includes("'") ? `"${v.replace(/"/g, "'")}"` : `'${v}'`);
/** A JSX attribute value: a plain string when JSX reads it back the same, else `{"…"}`. */
const jsxAttrValue = (v: string) => (/["&{}<>\n\\]/.test(v) ? `{${JSON.stringify(v)}}` : `"${v}"`);

/** Text as JSX reads it back the same: plain when it can be, else a string expression. */
function jsxText(v: string): string {
  if (v === '' || (!/[{}<>&\n]/.test(v) && v === v.trim())) return v;
  return `{${JSON.stringify(v)}}`;
}

/** Whether a design writes Tailwind classes: one of its `className` strings holds a known utility. */
function writesTailwind(classNames: readonly string[]): boolean {
  return classNames.some((s) => classesOf(s).some((c) => tailwindGroupOf(c) !== undefined));
}

/** The element's `className`: a string (its text range), absent, or code. */
function classNameOf(el: JsxElementInfo): { kind: 'string'; start: number; end: number } | { kind: 'none' } | { kind: 'code' } {
  const a = el.attrs.find((x) => x.name === 'className');
  if (!a) return { kind: 'none' };
  return a.value.kind === 'string' ? { kind: 'string', start: a.value.start, end: a.value.end } : { kind: 'code' };
}

/** What a text edit may replace: the range from the first to the last written text, or why not. */
function textRange(text: string, el: JsxElementInfo): { start: number; end: number; expr: boolean } | DesignEditRefusal {
  if (!el.content) return 'unsupported';
  const kids = el.children.filter((c) => !(c.kind === 'text' && c.blank) && !(c.kind === 'expr' && c.empty));
  if (kids.some((c) => c.kind === 'element')) return 'has_children';
  if (kids.some((c) => c.kind === 'expr' && !c.string)) return 'expression';
  if (!kids.length) return { start: el.content.start, end: el.content.end, expr: false };
  const first = kids[0]!;
  const last = kids.at(-1)!;
  // Keep the whitespace around a text child (JSX drops it with its line breaks).
  const lead = first.kind === 'text' ? first.start + (/^\s*/.exec(text.slice(first.start, first.end))?.[0].length ?? 0) : first.start;
  const trail = last.kind === 'text' ? last.end - (/\s*$/.exec(text.slice(last.start, last.end))?.[0].length ?? 0) : last.end;
  // A lone string child (`{"Save"}`) keeps its form: only the string's text changes.
  if (kids.length === 1 && first.kind === 'expr' && first.string) return { start: first.start, end: first.end, expr: true };
  return { start: lead, end: trail, expr: false };
}

/** An object literal with entries set (`value`), removed (`null`) or added, its other entries as written. */
function rewriteObject(text: string, obj: JsxObject, changes: ReadonlyMap<string, string | null>): string {
  const inner = text.slice(obj.open + 1, obj.close);
  const multiline = inner.includes('\n');
  const done = new Set<string>();
  const parts: string[] = [];
  for (const e of obj.entries) {
    const key = e.key === null ? null : camel(e.key);
    if (key === null || !changes.has(key)) {
      parts.push(text.slice(e.start, e.end));
      continue;
    }
    done.add(key);
    const v = changes.get(key);
    // The key as written (`color`, `'background-color'`), then the new value.
    if (v !== null && v !== undefined) parts.push(`${/^(?:'[^']*'|"[^"]*"|[\w$]+)/.exec(text.slice(e.start, e.end))?.[0] ?? key}: ${jsString(v)}`);
  }
  for (const [key, v] of changes) if (!done.has(key) && v !== null) parts.push(`${key}: ${jsString(v)}`);
  if (!parts.length) return '{}';
  if (!multiline) return `{ ${parts.join(', ')} }`;
  const indent = /\n([ \t]*)\S/.exec(inner)?.[1] ?? '  ';
  const closing = /\n([ \t]*)$/.exec(inner)?.[1] ?? '';
  return `{\n${parts.map((p) => `${indent}${p},`).join('\n')}\n${closing}}`;
}

/** Per element: what its edits change. */
interface Work {
  el: JsxElementInfo;
  /** The `className` string's new text, when it changes (or one is added). */
  classes?: string;
  /** Style entries by camelCase name: a value, or null to remove. */
  style: Map<string, string | null>;
  /** Attributes set to a string, or removed (`null`). */
  attrs: Map<string, string | null>;
  text?: { start: number; end: number; expr: boolean; value: string };
}

/** Apply property edits to one React file's text. Pure. */
export function applyJsxEdits(text: string, edits: readonly JsxEdit[]): JsxEditsResult {
  const jsx = readJsx(text);
  if (!jsx) return { text, applied: [], refused: edits.map((e) => ({ index: e.index, reason: 'moved' as const })) };
  const r = propertyCuts(text, jsx, edits);
  return { text: applyCuts(text, r.cuts), applied: r.applied, refused: r.refused };
}

function applyCuts(text: string, cuts: readonly Cut[]): string {
  let out = text;
  for (const c of [...cuts].sort((a, b) => b.start - a.start || b.end - a.end)) out = out.slice(0, c.start) + c.text + out.slice(c.end);
  return out;
}

/** The cuts that make property edits (offsets of `text`, which `jsx` read), and which edits went in. */
function propertyCuts(text: string, jsx: JsxSource, edits: readonly JsxEdit[]): { cuts: Cut[]; applied: number[]; refused: JsxEditsResult['refused'] } {
  const applied: number[] = [];
  const refused: JsxEditsResult['refused'] = [];
  let tailwind: boolean | undefined;
  const usesTailwind = () => (tailwind ??= writesTailwind(jsx.classNameStrings()));

  const work = new Map<number, Work>();
  /** New last children, by the offset where they go (the parent's content end). */
  const children = new Map<number, string[]>();
  for (const { index, offset, edit } of edits) {
    const el = jsx.elementAt(offset);
    if (!el) {
      refused.push({ index, reason: 'moved' });
      continue;
    }
    if (edit.kind === 'insert') {
      const kind = edit.html === undefined ? null : designInsertKind(edit.html);
      if (!kind || kind === 'image' || !el.content) {
        refused.push({ index, reason: 'unsupported' });
        continue;
      }
      if (el.children.some((c) => c.kind === 'expr' && !c.empty && !c.string)) {
        refused.push({ index, reason: 'expression' });
        continue;
      }
      const end = el.content.end;
      const lineStart = text.lastIndexOf('\n', end - 1) + 1;
      const own = lineStart > el.content.start && /^[ \t]*$/.test(text.slice(lineStart, end));
      // On a line of its own before the end tag's line (one level in from it) when the end tag has one.
      const at = own ? lineStart : end;
      const ind = text.slice(lineStart, end);
      const list = children.get(at) ?? [];
      list.push(own ? `${ind}${ind.includes('\t') ? '\t' : '  '}${DESIGN_INSERT_JSX[kind]}\n` : DESIGN_INSERT_JSX[kind]);
      children.set(at, list);
      applied.push(index);
      continue;
    }
    const w = work.get(offset) ?? { el, style: new Map<string, string | null>(), attrs: new Map<string, string | null>() };
    const cn = classNameOf(el);
    const styleAttr = el.attrs.find((a) => a.name === 'style');
    const classText = () => w.classes ?? (cn.kind === 'string' ? text.slice(cn.start, cn.end) : '');
    if (edit.kind === 'class') {
      if (cn.kind === 'code') {
        refused.push({ index, reason: 'expression' });
        continue;
      }
      w.classes = toggleClass(classText(), edit.value, edit.prop === 'add');
    } else if (edit.kind === 'style') {
      if (styleAttr?.value.kind === 'string') {
        refused.push({ index, reason: 'unsupported' });
        continue;
      }
      const change = tailwindFor(edit.prop, edit.value);
      // A class when the element speaks Tailwind and nothing in a `style={expr}` could override it.
      const asClass = change && (cn.kind === 'string' || (cn.kind === 'none' && usesTailwind())) && !(styleAttr?.value.kind === 'expr' && !styleAttr.value.object);
      const key = camel(edit.prop);
      if (asClass) {
        w.classes = editClassList(classText(), change);
        if (styleAttr?.value.kind === 'expr' && styleAttr.value.object?.entries.some((e) => e.key !== null && camel(e.key) === key)) w.style.set(key, null);
        else w.style.delete(key);
      } else {
        w.style.delete(key);
        w.style.set(key, edit.value.trim() === '' ? null : edit.value.trim());
      }
    } else if (edit.kind === 'text') {
      const range = textRange(text, el);
      if (typeof range === 'string') {
        refused.push({ index, reason: range });
        continue;
      }
      w.text = { ...range, value: edit.value };
    } else {
      // `attr`, or `rename`: the `data-name` the Layers panel shows ('' removes it).
      const name = edit.kind === 'rename' ? 'data-name' : edit.prop;
      const a = el.attrs.find((x) => x.name === name);
      if (a?.value.kind === 'expr') {
        refused.push({ index, reason: 'expression' });
        continue;
      }
      w.attrs.set(name, edit.kind === 'rename' ? edit.value.replace(/\s+/g, ' ').trim() || null : edit.value);
    }
    work.set(offset, w);
    applied.push(index);
  }

  const cuts: Cut[] = [];
  for (const w of work.values()) {
    const inserts: string[] = [];
    const cn = classNameOf(w.el);
    if (w.classes !== undefined) {
      if (cn.kind === 'string') cuts.push({ start: cn.start, end: cn.end, text: w.classes });
      else if (w.classes.trim()) inserts.push(` className="${w.classes.trim()}"`);
    }
    if (w.style.size) {
      const at = w.el.attrs.find((a) => a.name === 'style');
      const v = at?.value;
      if (at && v?.kind === 'expr' && v.object) cuts.push({ start: v.object.open, end: v.object.close + 1, text: rewriteObject(text, v.object, w.style) });
      else if (at && v?.kind === 'expr') {
        const entries = [...w.style].map(([k, val]) => `${k}: ${val === null ? 'undefined' : jsString(val)}`);
        cuts.push({ start: v.start, end: v.end, text: `{{ ...${text.slice(v.start + 1, v.end - 1).trim()}, ${entries.join(', ')} }}` });
      } else if (!at) {
        const entries = [...w.style].filter(([, val]) => val !== null).map(([k, val]) => `${k}: ${jsString(val!)}`);
        if (entries.length) inserts.push(` style={{ ${entries.join(', ')} }}`);
      }
    }
    for (const [name, value] of w.attrs) {
      const a = w.el.attrs.find((x) => x.name === name);
      if (value === null) {
        if (a) cuts.push({ start: a.start - (/\s/.test(text[a.start - 1] ?? '') ? 1 : 0), end: a.end, text: '' });
      } else if (a) cuts.push({ start: a.start, end: a.end, text: `${name}=${jsxAttrValue(value)}` });
      else inserts.push(` ${name}=${jsxAttrValue(value)}`);
    }
    if (inserts.length) cuts.push({ start: w.el.nameEnd, end: w.el.nameEnd, text: inserts.join('') });
    if (w.text) cuts.push({ start: w.text.start, end: w.text.end, text: w.text.expr ? `{${JSON.stringify(w.text.value)}}` : jsxText(w.text.value) });
  }
  for (const [at, list] of children) cuts.push({ start: at, end: at, text: list.join('') });
  applied.sort((a, b) => a - b);
  return { cuts, applied, refused };
}

// ------------------------------------------------------------------ structure (the Layers panel)

/** A host element (`div`, `my-widget`): written as itself in the DOM, not a component (`Card`, `motion.div`). */
const isHost = (name: string) => /^[a-z][\w-]*(?::[\w-]+)?$/.test(name);
/** An element whose children are as written: a host element or a fragment (`<>`). */
const isStaticContainer = (n: JsxNode) => n.name === '' || isHost(n.name);
/** The children hold code (`{items.map(…)}`, `{cond && …}`): a new child among them could be lost or doubled. */
const hasCodeChildren = (n: JsxNode) => n.children.some((c) => c.kind === 'expr' && !c.empty && !c.string);
/** Text whose line breaks must not be re-indented: a template literal, or a `pre` / `textarea`. */
const KEEP_LINES = /`|<(pre|textarea)\b/i;
/** The wrapper Group writes around sibling elements (as the Insert tools' Frame, without its padding and gap). */
export const JSX_GROUP_OPEN_TAG = `<div data-name="Frame" style={{ display: 'flex', flexDirection: 'column' }}>`;

/**
 * A React file being edited: every element's reference (`<file>:<line>:<column>` of the file as it
 * was read) follows the edits, as do the new elements of this call (`<file>:<newId>`, `+<newId>`).
 */
class JsxDoc extends TextDoc {
  private parsed: JsxSource | null | undefined;
  constructor(file: string, text: string) {
    super(file, text);
    const jsx = this.jsx();
    if (!jsx) return;
    let line = 1;
    let ls = 0;
    let nl = text.indexOf('\n');
    for (const o of jsx.starts()) {
      while (nl !== -1 && nl < o) {
        line++;
        ls = nl + 1;
        nl = text.indexOf('\n', ls);
      }
      this.refs.set(`${file}:${line}:${o - ls + 1}`, o);
    }
  }
  protected override changed(): void {
    this.parsed = undefined;
  }
  jsx(): JsxSource | null {
    if (this.parsed === undefined) this.parsed = readJsx(this.text);
    return this.parsed;
  }
  node(src: string): JsxNode | null {
    const o = this.refs.get(src);
    return o === undefined ? null : (this.jsx()?.nodeAt(o) ?? null);
  }
  parentOf(n: JsxNode): JsxNode | null {
    return n.parent === null ? null : (this.jsx()?.nodeAt(n.parent) ?? null);
  }
  /**
   * The outermost element of `n`'s static tree (followed through parents up to one written in `{…}`,
   * a `return`, an attribute): every element of that tree is in the same function scope, so JSX can
   * move inside it and keep the names it uses (`{title}`, `{item.name}`).
   */
  rootOf(n: JsxNode): number {
    const jsx = this.jsx();
    let at = n;
    for (let p = at.parent; p !== null && jsx; p = at.parent) {
      const up = jsx.nodeAt(p);
      if (!up) break;
      at = up;
    }
    return at.start;
  }
  /** Whether `n` is written as a child of a host element or fragment of this file: what Layers may restructure. */
  staticChild(n: JsxNode): boolean {
    const p = this.parentOf(n);
    return !!p && isStaticContainer(p);
  }
}

/** Where a new last child of `target` goes: a line of its own before the end tag's when that has one. */
function intoPlace(doc: JsxDoc, target: JsxNode, skip?: number): { at: number; pre: string; post: string } {
  const e = target.content!.end;
  const ind = doc.indentAt(e);
  const ls = doc.text.lastIndexOf('\n', e - 1) + 1;
  if (ind !== null && ls > target.content!.start) {
    const last = target.children.filter((c) => c.kind === 'element' && c.start !== skip).at(-1);
    const childInd = (last && doc.indentAt(last.start)) ?? `${ind}${ind.includes('\t') ? '\t' : '  '}`;
    return { at: ls, pre: childInd, post: doc.nl };
  }
  return { at: e, pre: '', post: '' };
}

/**
 * One structural edit of a React file; a refusal reason, or null when it went in. Only elements
 * written as children of a host element (or fragment) of the file move: one in a `{…}` (a `.map`, a
 * condition), a component's root, or the child of a component is code (`expression`: Ask the agent).
 */
function structural(doc: JsxDoc, edit: JsxStructuralEdit): DesignEditRefusal | null {
  const text = doc.text;
  const nl = doc.nl;
  if (edit.kind === 'wrap') {
    const els: JsxNode[] = [];
    for (const src of edit.srcs) {
      const n = doc.node(src);
      if (!n) return 'moved';
      els.push(n);
    }
    if (els.some((n) => !doc.staticChild(n))) return 'expression';
    if (new Set(els.map((n) => n.start)).size !== els.length || els.some((n) => n.parent !== els[0]!.parent)) return 'unsupported';
    if (doc.refs.has(`${doc.file}:${edit.newId}`)) return 'unsupported';
    els.sort((a, b) => a.start - b.start);
    const first = els[0]!;
    const lastEnd = Math.max(...els.map((n) => n.end));
    const ind = doc.indentAt(first.start);
    const cuts: Cut[] = [];
    if (ind !== null && doc.lineEndsAt(lastEnd)) {
      const unit = ind.includes('\t') ? '\t' : '  ';
      cuts.push({ start: first.start, end: first.start, text: `${JSX_GROUP_OPEN_TAG}${nl}${ind}${unit}` });
      if (!KEEP_LINES.test(text.slice(first.start, lastEnd))) for (const ls of lineStarts(text, first.start, lastEnd)) cuts.push({ start: ls, end: ls, text: unit });
      cuts.push({ start: lastEnd, end: lastEnd, text: `${nl}${ind}</div>` });
    } else {
      cuts.push({ start: first.start, end: first.start, text: JSX_GROUP_OPEN_TAG }, { start: lastEnd, end: lastEnd, text: '</div>' });
    }
    doc.splice(cuts);
    doc.refs.set(`${doc.file}:${edit.newId}`, first.start);
    return null;
  }
  const el = doc.node(edit.src);
  if (!el) return 'moved';
  if (!doc.staticChild(el)) return 'expression';
  if (edit.kind === 'unwrap') {
    if (!el.content || !isStaticContainer(el)) return 'unsupported';
    const open = doc.lineSpan(el.start, el.content.start);
    const close = doc.lineSpan(el.content.end, el.end);
    const cuts: Cut[] = [
      { start: open.start, end: open.end, text: '' },
      { start: close.start, end: close.end, text: '' },
    ];
    // Lines inside move out one level, when the tags had lines of their own.
    const ind = doc.indentAt(el.start);
    if (ind !== null && open.end > el.content.start && close.start < el.content.end && !KEEP_LINES.test(text.slice(el.content.start, el.content.end))) {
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
  if (edit.kind === 'delete') {
    doc.splice([{ ...doc.lineSpan(el.start, el.end), text: '' }]);
    return null;
  }
  const block = text.slice(el.start, el.end);
  if (edit.kind === 'duplicate') {
    const copies = doc.inside(el.start, el.end).map(({ ref, rel }) => ({ ref: `${ref}+${edit.newId}`, rel }));
    if (copies.some((c) => doc.refs.has(c.ref))) return 'unsupported';
    const ind = doc.indentAt(el.start);
    const pre = ind !== null && doc.lineEndsAt(el.end) ? `${nl}${ind}` : '';
    doc.splice([{ start: el.end, end: el.end, text: pre + block }]);
    for (const c of copies) doc.refs.set(c.ref, el.end + pre.length + c.rel);
    return null;
  }
  // move
  const target = doc.node((edit.beforeSrc ?? edit.intoSrc)!);
  if (!target) return 'moved';
  if (target.start >= el.start && target.start < el.end) return 'unsupported';
  // Out of its own JSX tree (into another component, out of a `.map` callback) its names would not resolve.
  if (doc.rootOf(target) !== doc.rootOf(el)) return 'expression';
  let at: number;
  let pre = '';
  let post = '';
  if (edit.beforeSrc !== undefined) {
    if (!doc.staticChild(target)) return 'expression';
    at = target.start;
    const ind = doc.indentAt(target.start);
    if (ind !== null) post = `${nl}${ind}`;
  } else {
    if (!target.content || !isStaticContainer(target)) return 'unsupported';
    if (hasCodeChildren(target)) return 'expression';
    ({ at, pre, post } = intoPlace(doc, target, el.start));
  }
  const moving = doc.inside(el.start, el.end);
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

const STRUCTURAL = new Set<DesignEdit['kind']>(['duplicate', 'delete', 'move', 'wrap', 'unwrap']);

/**
 * Apply edits to one React file's text, in order (design-edits.ts routes a React reference's edits
 * here): runs of property edits are cut from the same text, structural ones one at a time, every
 * reference followed through them. An edit that would leave the file unparseable is refused
 * (`unsupported`) and undone. Pure.
 */
export function applyJsxFile(file: string, text: string, list: ReadonlyArray<{ index: number; edit: JsxFileEdit }>): JsxEditsResult {
  const doc = new JsxDoc(file, text);
  if (!doc.jsx()) return { text, applied: [], refused: list.map((e) => ({ index: e.index, reason: 'moved' as const })) };
  const applied: number[] = [];
  const refused: JsxEditsResult['refused'] = [];
  let run: JsxEdit[] = [];
  /** Apply `change` and keep it only when the file still parses. */
  const guarded = (indexes: readonly number[], change: () => void) => {
    const before = doc.snapshot();
    change();
    if (doc.jsx()) return true;
    doc.restore(before);
    for (const index of indexes) refused.push({ index, reason: 'unsupported' });
    return false;
  };
  const flush = () => {
    if (!run.length) return;
    const r = propertyCuts(doc.text, doc.jsx()!, run);
    refused.push(...r.refused);
    if (r.cuts.length && !guarded(r.applied, () => doc.splice(r.cuts))) r.applied.length = 0;
    applied.push(...r.applied);
    run = [];
  };
  for (const { index, edit } of list) {
    if (!STRUCTURAL.has(edit.kind)) {
      const e = edit as JsxPropertyEdit;
      const anchor = e.kind === 'insert' ? e.intoSrc : e.src;
      run.push({ index, offset: anchor === undefined ? -1 : (doc.refs.get(anchor) ?? -1), edit: e });
      continue;
    }
    flush();
    const out: { reason: DesignEditRefusal | null } = { reason: null };
    if (guarded([index], () => (out.reason = structural(doc, edit as JsxStructuralEdit)))) {
      if (out.reason) refused.push({ index, reason: out.reason });
      else applied.push(index);
    }
  }
  flush();
  applied.sort((a, b) => a - b);
  refused.sort((a, b) => a.index - b.index);
  return { text: doc.text, applied, refused };
}

/** What the Design panel can edit of the element at `offset` (`artifacts.designSource`). */
export function jsxSourceInfo(text: string, offset: number): DesignSourceInfo {
  const none: DesignSourceInfo = { found: false, classes: null, classCode: false, text: 'none' };
  const jsx = readJsx(text);
  const el = jsx?.elementAt(offset);
  if (!jsx || !el) return none;
  const cn = classNameOf(el);
  const range = textRange(text, el);
  const hasText = el.children.some((c) => (c.kind === 'text' && !c.blank) || (c.kind === 'expr' && !c.empty));
  return {
    found: true,
    classes: cn.kind === 'string' ? classesOf(text.slice(cn.start, cn.end)) : cn.kind === 'none' && writesTailwind(jsx.classNameStrings()) ? [] : null,
    classCode: cn.kind === 'code',
    text: range === 'expression' ? 'expression' : range === 'has_children' ? 'children' : typeof range === 'object' && hasText ? 'literal' : 'none',
  };
}
