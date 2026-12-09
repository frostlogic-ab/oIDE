/**
 * The Design panel's direct edits (screen-artifacts.md › Design panel), as pure helpers:
 * - A change in a field becomes one step of pending edits (`EditStep`), kept per artifact in
 *   draftStore.ts (`design`) with the version it was made on. Undo takes the last step back and Redo
 *   brings it again; the frame is told what to show with `oide-apply-style` (`frameMessages`).
 * - Each edit names its element by the preview's source reference (`src`, ADR 0046). An HTML page's
 *   `<path>:<offset>` and a React design's `App.jsx:12:5` are `writable`: Save sends them to main
 *   (`artifacts.applyDesignEdits`), which merges them into the file (a React element's Tailwind
 *   classes, else its `style` object). Anything else (no `src`: made by a script, a page too large
 *   for the map) is a request: "Ask the agent" words it (`askMessage`), as it does for edits main
 *   refused as code (`expression`: a text or `className` written as JavaScript).
 * - `class` edits add or remove one class of a React element's `className` (the class chips):
 *   `prop` is the class, `value` `add` or `remove`.
 * - The Layers panel's structural edits (`kind: 'structure'`: duplicate, delete, move, group, ungroup,
 *   rename) are steps too, writable on HTML pages (`isHtmlSrc`) and in a React design when every
 *   element they name is the only one made from its source (`isRestructurable`); main then writes
 *   those written as children of a host element of the file and refuses the rest as code (`expression`),
 *   which Save turns into requests for the agent.
 *   They keep their order: property edits collapse only between two of them (`effectiveEdits`), so
 *   Save sends what the frame showed, in order. The frame shows them with `oide-structure`; Undo of
 *   one reloads the frame, which plays the steps left again (`replayMessages`). New elements get ids
 *   `n1`, `n2`, … (`nextNewId`): a group's `div` is `<path>:n1`, a duplicate's elements their
 *   originals' references with `+n2`, so later edits name them as main will.
 * - The Insert tools and Assets (`insert`: a fixed template, an image or a copy of a block; `image`:
 *   Replace image; `block`: Make a block) are structural steps too. An inserted element is
 *   `<path>:<newId>` like a group. An image picked from disk travels with its step (`PendingAsset`,
 *   shown live as a `data:` URL) until Save sends it as `assets` with the edits (`assetsOf`).
 * - `attr` edits set an `img`'s alt text (Design panel › Image).
 * - The pending bar lists the edits grouped by element (`editGroups`), in the words the agent request
 *   uses (`editWords`); × takes one back (`withoutEdit`). An edit Save could not write stays as a
 *   request for the agent with why (`refused`), never dropped.
 */
import type { DesignAsset, DesignEdit, DesignEditRefusal, DesignEditCssProp } from '@oide/protocol';
import { DESIGN_EDIT_CSS_PROPS, designRelativePath, isSafeCssEditValue, isTailwindClassToken } from '@oide/protocol';
import type { DesignEditSection } from '../../lib/telemetry';

export type { DesignEditSection };

/** A Layers panel change of the page's structure (main's `duplicate`, `delete`, `move`, `wrap`, `unwrap`, `rename`). */
export type StructureOp =
  | { op: 'duplicate'; newId: string }
  | { op: 'delete' }
  | { op: 'move'; beforeSrc: string; intoSrc?: undefined }
  | { op: 'move'; intoSrc: string; beforeSrc?: undefined }
  | { op: 'wrap'; srcs: string[]; newId: string }
  | { op: 'unwrap' }
  | { op: 'rename'; name: string }
  | InsertOp
  | { op: 'image'; path: string; asset?: PendingAsset }
  | { op: 'block'; name: string };

/** What an Insert tool or Assets adds. */
export type InsertWhat = 'frame' | 'text' | 'image' | 'button' | 'input' | 'divider' | 'block';

/** An image picked from disk, kept with its step until Save: `assets/<name>` and its bytes (base64). */
export interface PendingAsset {
  path: string;
  data: string;
  /** Its MIME type (`image/png`), for the live `data:` URL. */
  type: string;
}

/** An Insert tool's or Assets' new element: last inside `intoSrc`, after `afterSrc`, before `beforeSrc`, or at the end of `page`. */
export interface InsertOp {
  op: 'insert';
  newId: string;
  what: InsertWhat;
  /** A fixed template (protocol `DESIGN_INSERT_TEMPLATES`, `designImageHtml`). */
  html?: string;
  /** A block: its reference, its name, and what the frame shows (its copy, or a clone of it on this page). */
  block?: { src: string; name: string; file: string; html?: string };
  intoSrc?: string;
  afterSrc?: string;
  beforeSrc?: string;
  page?: string;
  /** Image: the file picked (a new asset); else `html` names an image of the design. */
  asset?: PendingAsset;
  /** Text: edit it in place once it is in. */
  edit?: boolean;
}

export interface PendingEdit {
  /** The element's source reference, when the page has one for it. */
  src?: string;
  /** Saved to the file by main (an HTML page's `<path>:<offset>`); else a request for the agent. */
  writable: boolean;
  /** Where the element is, for the frame when there is no `src` and for a request's wording. */
  selector: string;
  page: string;
  kind: 'style' | 'text' | 'class' | 'structure' | 'attr';
  /** A CSS property (kebab-case), `text`, the class of a `class` edit, or the structural op's name. */
  prop: string;
  /** The new value ('' removes a declaration); `add` or `remove` for a `class` edit. */
  value: string;
  section: DesignEditSection;
  /** `kind: 'structure'`: what changes. */
  structure?: StructureOp;
  /** `kind: 'structure'`: how a request words where it goes ("before the hero section"). */
  detail?: string;
  /** Reset to page value: the property is the page's own again (any earlier edit of it is dropped). */
  reset?: boolean;
  /** Save sent it and main could not write it (now a request for the agent): why. */
  refused?: DesignEditRefusal;
}

export interface EditStep {
  edits: PendingEdit[];
}

export interface DesignEditDraft {
  /** The saved version the edits were made on (their `src` offsets are into its files). */
  baseVersion: number;
  steps: EditStep[];
  /** Undone steps, the last one first to come back. */
  redo: EditStep[];
}

/** A React design's reference (`<file>.jsx:<line>:<column>`). */
const SCRIPT_REF = /^.+\.(?:jsx|tsx):\d{1,7}:\d{1,7}$/i;
/** Whether this is a React design's reference (its Design panel speaks Tailwind and has class chips). */
export function isReactSrc(src: string | undefined): src is string {
  return !!src && SCRIPT_REF.test(src);
}
/** `<path>:<offset>`, or a new element of the pending edits (`<path>:n1`, `<path>:120+n2`). */
const HTML_REF = /^(.+):((?:\d{1,9}|n\d{1,6})(?:\+n\d{1,6})*)$/;
/** Whether this is an HTML page's reference (or a new element's): the only kind main restructures (Layers). */
export function isHtmlSrc(src: string | undefined): src is string {
  const m = src ? HTML_REF.exec(src) : null;
  return !!m && !/\.(?:jsx|tsx|js|ts)(?::|$)/i.test(m[1]!);
}
/** A React design's reference, a new element of the pending edits included (`App.jsx:n1`, `App.jsx:12:5+n2`). */
const REACT_STRUCTURE_REF = /^(.+\.(?:jsx|tsx)):(?:\d{1,7}:\d{1,7}|n\d{1,6})(?:\+n\d{1,6})*$/i;
/** Whether this names an element of a React design (one of the page's, or a new one of the pending edits). */
export const isReactStructureSrc = (src: string | undefined): src is string => !!src && REACT_STRUCTURE_REF.test(src);

/**
 * Whether main can write a structural edit naming these references: an HTML page's, or one React
 * file's when `single` (each element they name is the only one in the page made from its source: not
 * one of a list, nor a component used twice). Main checks the rest (screen-artifacts.md › Layers panel):
 * the element is written as a child of a host element (or fragment) of that file, else `expression`.
 * Images and blocks are never written into JSX.
 */
export function isRestructurable(refs: ReadonlyArray<string | undefined>, op: StructureOp['op'], single: boolean): boolean {
  if (refs.every((r) => isHtmlSrc(r))) return true;
  if (!single || op === 'image' || op === 'block' || op === 'insert') return false;
  const files = refs.map((r) => (r ? REACT_STRUCTURE_REF.exec(r)?.[1] : undefined));
  return !!files[0] && files.every((f) => f === files[0]);
}

/** How many of the tree's elements come from each reference named (0: not in the tree). */
export function sourceCounts(nodes: ReadonlyArray<{ src?: string }>, refs: ReadonlyArray<string | undefined>): number[] {
  const want = new Map<string, number>();
  for (const r of refs) if (r) want.set(r, 0);
  for (const n of nodes) if (n.src && want.has(n.src)) want.set(n.src, want.get(n.src)! + 1);
  return refs.map((r) => (r ? want.get(r)! : 0));
}

/** Whether main can write an edit at this reference: an HTML page's `<path>:<offset>` (or a new element's), a React design's `<file>:<line>:<column>` (or a new element's). */
export function isWritableSrc(src: string | undefined): src is string {
  return isReactStructureSrc(src) || isHtmlSrc(src);
}
/** The file a reference names (`index.html:120+n2` → `index.html`). */
/** The file a reference names (`index.html:120+n2` → `index.html`, `App.jsx:12:5+n2` → `App.jsx`). */
export const fileOfSrc = (src: string): string => REACT_STRUCTURE_REF.exec(src)?.[1] ?? HTML_REF.exec(src)?.[1] ?? src.replace(/:[^:]*$/, '');

/** The next free new-element id over the edits (`n1` when there is none yet). */
export function nextNewId(steps: readonly EditStep[]): string {
  let max = 0;
  for (const s of steps)
    for (const e of s.edits) {
      const st = e.structure;
      if (st && (st.op === 'duplicate' || st.op === 'wrap' || st.op === 'insert')) max = Math.max(max, Number(st.newId.slice(1)) || 0);
    }
  return `n${max + 1}`;
}

/** Whether a step changes the page's structure (Undo then reloads the frame). */
export const hasStructure = (step: EditStep): boolean => step.edits.some((e) => e.kind === 'structure');

const CSS_PROPS = new Set<string>(DESIGN_EDIT_CSS_PROPS);
/** Whether the panel may send this declaration (main's allow-list and value rules). */
export function isAllowedStyle(prop: string, value: string): prop is DesignEditCssProp {
  return CSS_PROPS.has(prop) && isSafeCssEditValue(value);
}

const LENGTH_PROPS = /^(width|height|min-width|max-width|min-height|max-height|flex-basis|gap|row-gap|column-gap|padding(-\w+)?|margin(-\w+)?|border-width|border(-\w+)*-radius|font-size|letter-spacing|top|left|right|bottom)$/;
/** What a field of `prop` takes, as the hint a refused value shows on the field. */
export function valueRule(prop: string): string {
  if (/^margin/.test(prop)) return 'Use a length like 24px, 1.5rem or auto.';
  if (prop === 'letter-spacing') return 'Use a length like 0.5px or 0.02em.';
  if (prop === 'line-height') return 'Use a number like 1.5, or a length like 24px.';
  if (LENGTH_PROPS.test(prop)) return 'Use a length like 24px, 1.5rem or 50%.';
  if (/color$/.test(prop)) return 'Use a colour like #1E2430, rgb(30 36 48) or var(--name).';
  if (prop === 'font-family') return 'Use font names separated by commas, like Inter, sans-serif.';
  if (prop === 'font-weight') return 'Use a weight from 100 to 900.';
  if (prop === 'box-shadow') return 'Use a shadow like 0 4px 12px rgba(0, 0, 0, 0.25), or leave it empty.';
  if (prop === 'opacity') return 'Use a percentage from 0 to 100.';
  return 'Use a plain CSS value.';
}

/**
 * Why a field's value cannot be used, or null when it can: main's rules (no `; { } < > \`, no
 * `url(`, at most 300 characters), and, where the browser can tell (`supports`), whether the property
 * takes it at all. The message names the rule ("Use a length like 24px or 50%.").
 */
export function refusedValue(prop: string, value: string, supports?: (prop: string, value: string) => boolean): string | null {
  if (!CSS_PROPS.has(prop)) return 'This property cannot be edited here.';
  if (value === '') return null;
  if (!isSafeCssEditValue(value)) {
    if (/url\s*\(|expression\s*\(|@import/i.test(value)) return `No url(), expression() or @import. ${valueRule(prop)}`;
    if (/!\s*important/i.test(value)) return `No !important. ${valueRule(prop)}`;
    if (value.length > 300) return `At most 300 characters. ${valueRule(prop)}`;
    return `No ; { } < > or backslash. ${valueRule(prop)}`;
  }
  if (supports && !supports(prop, value)) return valueRule(prop);
  return null;
}

/** The browser's own check of a declaration (`CSS.supports`), where there is one (not in tests' DOM). */
export function cssSupports(): ((prop: string, value: string) => boolean) | undefined {
  const css = (globalThis as { CSS?: { supports?: (p: string, v: string) => boolean } }).CSS;
  return typeof css?.supports === 'function' ? (p, v) => css.supports!(p, v) : undefined;
}

/**
 * Where an element is written (Design panel › Show in Code): an HTML page's start-tag offset, or a
 * React element's 1-based line and column. Null for a new element of the pending edits (`:n1`,
 * `+n2`: not in the file yet) and anything else.
 */
export function sourceLocation(src: string | undefined): { file: string; offset: number } | { file: string; line: number; column: number } | null {
  if (!src) return null;
  const jsx = /^(.+\.(?:jsx|tsx)):(\d{1,7}):(\d{1,7})$/i.exec(src);
  if (jsx) {
    const line = Number(jsx[2]);
    const column = Number(jsx[3]);
    return line >= 1 && column >= 1 ? { file: jsx[1]!, line, column } : null;
  }
  const html = /^(.+):(\d{1,9})$/.exec(src);
  if (!html || /\.(?:jsx|tsx|js|ts)$/i.test(html[1]!)) return null;
  return { file: html[1]!, offset: Number(html[2]) };
}

/** A location's label: `App.jsx:12:5`, or `index.html:14` with the page's text to count lines in (else the file alone). */
export function sourceLabel(loc: NonNullable<ReturnType<typeof sourceLocation>>, text?: string): string {
  if ('line' in loc) return `${loc.file}:${loc.line}:${loc.column}`;
  if (text === undefined || loc.offset > text.length) return loc.file;
  let line = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < loc.offset; i = text.indexOf('\n', i + 1)) line++;
  return `${loc.file}:${line}`;
}

/** The element an edit is about: its source, else its page and selector. */
const targetKey = (e: Pick<PendingEdit, 'src' | 'page' | 'selector'>) => (e.src ? `src:${e.src}` : `sel:${e.page}\0${e.selector}`);
/** One element's one property (edits with the same key collapse into the last one). */
export const editKey = (e: PendingEdit) => `${targetKey(e)}\0${e.kind}\0${e.prop}`;

/**
 * The edits Save sends, in order: the last value of each element and property, in the order they
 * were first set, between two structural edits (which stay where they are).
 */
export function effectiveEdits(steps: readonly EditStep[]): PendingEdit[] {
  const out: PendingEdit[] = [];
  let run = new Map<string, PendingEdit>();
  const flush = () => {
    out.push(...run.values());
    run = new Map();
  };
  for (const s of steps)
    for (const e of s.edits) {
      if (e.kind === 'structure') {
        flush();
        out.push(e);
      } else if (e.reset) {
        // Back to the page's own: no edit of it is left to save, before a structural edit or after.
        const key = editKey(e);
        run.delete(key);
        const earlier = out.flatMap((x, i) => (x.kind !== 'structure' && editKey(x) === key ? [i] : []));
        // A style edit made before a Duplicate of this element is in the copy (the preview shows it
        // there): it stays, so Save makes the same copy, and the original loses the declaration again.
        const copied = e.kind === 'style' && earlier.length > 0 && out.some((x, i) => i > earlier[0]! && x.structure?.op === 'duplicate' && x.src === e.src);
        if (copied) run.set(key, { ...e, value: '' });
        else for (const i of earlier.reverse()) out.splice(i, 1);
      } else run.set(editKey(e), e);
    }
  flush();
  return out;
}

/** The properties (`text` for its text) of one element that have pending edits now (Design panel › changed fields). */
export function changedProps(steps: readonly EditStep[], target: Pick<PendingEdit, 'src' | 'page' | 'selector'>): Map<string, PendingEdit> {
  const key = targetKey(target);
  const out = new Map<string, PendingEdit>();
  for (const e of effectiveEdits(steps)) {
    if ((e.kind !== 'style' && e.kind !== 'text') || targetKey(e) !== key) continue;
    const prop = e.kind === 'text' ? 'text' : e.prop;
    // A reset kept only for a copy's sake (above): the field is the page's value again.
    if (e.reset) out.delete(prop);
    else out.set(prop, e);
  }
  return out;
}

/** What a property of an element was before `step` (the latest value in `steps`), or null: the page's own. */
export function valueBefore(steps: readonly EditStep[], edit: PendingEdit): string | null {
  const key = editKey(edit);
  for (let i = steps.length - 1; i >= 0; i--) {
    const hit = [...steps[i]!.edits].reverse().find((e) => editKey(e) === key);
    if (hit) return hit.reset ? null : hit.value;
  }
  return null;
}

/** The pending edits Save writes, and the requests that go to the agent instead. */
export function splitEdits(steps: readonly EditStep[]): { save: PendingEdit[]; ask: PendingEdit[] } {
  const all = effectiveEdits(steps);
  return { save: all.filter((e) => e.writable), ask: all.filter((e) => !e.writable) };
}

/** The request `artifacts.applyDesignEdits` takes. */
export function toDesignEdits(edits: readonly PendingEdit[]): DesignEdit[] {
  return edits.flatMap((e): DesignEdit[] => {
    if (e.structure?.op === 'insert') return [insertEdit(e.structure)];
    if (!e.src) return [];
    if (e.kind === 'structure') return e.structure ? [structureEdit(e.src, e.structure)] : [];
    if (e.kind === 'attr') return e.prop === 'alt' ? [{ kind: 'attr', src: e.src, prop: 'alt', value: e.value }] : [];
    if (e.kind === 'text') return [{ kind: 'text', src: e.src, prop: 'text', value: e.value }];
    if (e.kind === 'class') return isTailwindClassToken(e.prop) ? [{ kind: 'class', src: e.src, prop: e.value === 'remove' ? 'remove' : 'add', value: e.prop }] : [];
    return isAllowedStyle(e.prop, e.value) ? [{ kind: 'style', src: e.src, prop: e.prop, value: e.value }] : [];
  });
}

function insertEdit(s: InsertOp): DesignEdit {
  const place = insertPlace(s) ?? { page: s.page! };
  return { kind: 'insert', newId: s.newId, ...(s.block ? { block: s.block.src } : { html: s.html ?? '' }), ...place };
}

/** The new images the edits Save sends name (`assets`), each once. */
export function assetsOf(edits: readonly PendingEdit[]): DesignAsset[] {
  const out = new Map<string, DesignAsset>();
  for (const e of edits) {
    const s = e.structure;
    const a = s && (s.op === 'insert' || s.op === 'image') ? s.asset : undefined;
    if (a && !out.has(a.path)) out.set(a.path, { path: a.path, data: a.data });
  }
  return [...out.values()];
}

/** A picked image as the frame shows it before it is saved. */
export const assetUrl = (a: PendingAsset): string => `data:${a.type};base64,${a.data}`;

function structureEdit(src: string, s: StructureOp): DesignEdit {
  switch (s.op) {
    case 'insert':
      return insertEdit(s);
    case 'image':
      return { kind: 'image', src, value: s.path };
    case 'block':
      return { kind: 'block', src, value: s.name };
    case 'duplicate':
      return { kind: 'duplicate', src, newId: s.newId };
    case 'delete':
      return { kind: 'delete', src };
    case 'move':
      return s.beforeSrc !== undefined ? { kind: 'move', src, beforeSrc: s.beforeSrc } : { kind: 'move', src, intoSrc: s.intoSrc };
    case 'wrap':
      return { kind: 'wrap', srcs: s.srcs, newId: s.newId };
    case 'unwrap':
      return { kind: 'unwrap', src };
    case 'rename':
      return { kind: 'rename', src, value: s.name };
  }
}

/**
 * Whether the frame shows this structural edit live: always on an HTML page; in a React design only
 * a `rename` (React owns its DOM: moving or removing its nodes breaks its next render, so the others
 * show once saved).
 */
export function isLiveStructure(edit: PendingEdit): boolean {
  const s = edit.structure;
  if (!s || s.op === 'insert' || s.op === 'rename') return true;
  const refs = s.op === 'wrap' ? s.srcs : s.op === 'move' ? [edit.src, s.beforeSrc ?? s.intoSrc] : [edit.src];
  return !refs.some((r) => isReactStructureSrc(r));
}

/** A structural edit the frame does not show yet is pending (a React design's): the tree is as it was before it. */
export function hasUnshownStructure(steps: readonly EditStep[]): boolean {
  return steps.some((s) => s.edits.some((e) => e.kind === 'structure' && e.writable && !isLiveStructure(e)));
}

/**
 * The frame message that shows a structural edit live (`oide-structure`), or null when it has no
 * source. `live`: just made (a new Text starts in edit mode); not when the steps are played again.
 */
export function structureMessage(edit: PendingEdit, live = false): Record<string, unknown> | null {
  const s = edit.structure;
  if (s?.op === 'insert') return insertMessage(edit, s, live);
  if (!s || !edit.src) return null;
  // React owns a React design's DOM: a node moved or removed under it breaks its next render. Only a
  // name (an attribute) is shown live; the rest shows once saved (`isLiveStructure`).
  if (!isLiveStructure(edit)) return null;
  switch (s.op) {
    case 'image':
      // The picked file as a data: URL, or the design's image relative to the page.
      return { type: 'oide-structure', op: 'image', src: edit.src, picture: s.asset ? assetUrl(s.asset) : designRelativePath(edit.page || fileOfSrc(edit.src), s.path) };
    case 'block':
      return { type: 'oide-structure', op: 'block', src: edit.src, name: s.name };
    case 'duplicate':
      return { type: 'oide-structure', op: 'duplicate', src: edit.src, newId: s.newId };
    case 'delete':
    case 'unwrap':
      return { type: 'oide-structure', op: s.op, src: edit.src };
    case 'move':
      return { type: 'oide-structure', op: 'move', src: edit.src, ...(s.beforeSrc !== undefined ? { beforeSrc: s.beforeSrc } : { intoSrc: s.intoSrc }) };
    case 'wrap':
      return { type: 'oide-structure', op: 'wrap', srcs: s.srcs, ref: `${fileOfSrc(edit.src)}:${s.newId}` };
    case 'rename':
      return { type: 'oide-structure', op: 'rename', src: edit.src, name: s.name };
  }
}

/** Where an insert goes by an element (inside it, after or before it), or undefined at the end of its page. */
export function insertPlace(s: Pick<InsertOp, 'intoSrc' | 'afterSrc' | 'beforeSrc'>): { intoSrc: string } | { afterSrc: string } | { beforeSrc: string } | undefined {
  if (s.intoSrc !== undefined) return { intoSrc: s.intoSrc };
  if (s.afterSrc !== undefined) return { afterSrc: s.afterSrc };
  if (s.beforeSrc !== undefined) return { beforeSrc: s.beforeSrc };
  return undefined;
}

/** The element an insert is placed by, if any. */
export const insertAnchor = (s: Pick<InsertOp, 'intoSrc' | 'afterSrc' | 'beforeSrc'>): string | undefined => s.intoSrc ?? s.afterSrc ?? s.beforeSrc;

function insertMessage(edit: PendingEdit, s: InsertOp, live: boolean): Record<string, unknown> | null {
  const anchor = insertAnchor(s);
  const file = s.page ?? (anchor ? fileOfSrc(anchor) : undefined);
  const page = edit.page || file || '';
  const m: Record<string, unknown> = { type: 'oide-structure', op: 'insert', ...insertPlace(s) };
  if (s.block) {
    // A block of this page is cloned in the frame; one of another page shows its copy.
    if (s.block.file === page) m.cloneSrc = s.block.src;
    else if (s.block.html) m.html = s.block.html;
    else return null;
  } else m.html = s.html;
  // Main names the new element `<path>:<newId>` on an HTML page (not in a React design).
  if (file && isHtmlSrc(`${file}:${s.newId}`)) m.ref = `${file}:${s.newId}`;
  if (s.what === 'image') {
    const src = s.asset ? assetUrl(s.asset) : /src="([^"]+)"/.exec(s.html ?? '')?.[1];
    if (src) m.picture = s.asset ? src : designRelativePath(page, src);
  }
  if (live && s.edit) m.edit = true;
  return m;
}

/**
 * What the frame needs to show `edits` (in order) on the page `page`: property edits as
 * `oide-apply-style`, structural ones (only those main can write: the others are requests, not shown)
 * as `oide-structure`, in the order they were made.
 */
export function replayMessages(edits: readonly PendingEdit[], page?: string): unknown[] {
  const out: unknown[] = [];
  let run: PendingEdit[] = [];
  const flush = () => {
    out.push(...frameMessages(run.map((edit) => ({ edit, value: edit.reset ? null : edit.value })), page));
    run = [];
  };
  for (const e of edits) {
    if (e.kind !== 'structure') {
      run.push(e);
      continue;
    }
    flush();
    const m = e.writable && (page === undefined || e.page === page) ? structureMessage(e) : null;
    if (m) out.push(m);
  }
  flush();
  return out;
}

/**
 * One `oide-apply-style` per element: the styles to set (null: the page's own again), the text, and
 * classes to add (`on: true`), remove (`false`) or put back as the page had them (`null`).
 */
export interface ApplyStyleMessage {
  type: 'oide-apply-style';
  src?: string;
  selector?: string;
  styles: Array<{ prop: string; value: string | null }>;
  text?: string | null;
  classes?: Array<{ name: string; on: boolean | null }>;
}

/**
 * The frame messages that show `values` (edit → its value, or null to put back the page's own) on
 * the page `page`: one per element. An empty value removes the declaration (sent as null).
 */
export function frameMessages(values: ReadonlyArray<{ edit: PendingEdit; value: string | null }>, page?: string): ApplyStyleMessage[] {
  const by = new Map<string, ApplyStyleMessage>();
  for (const { edit, value } of values) {
    if (edit.kind === 'structure' || edit.kind === 'attr' || (page !== undefined && edit.page !== page)) continue;
    const key = targetKey(edit);
    const m = by.get(key) ?? { type: 'oide-apply-style' as const, ...(edit.src ? { src: edit.src } : { selector: edit.selector }), styles: [] };
    if (edit.kind === 'text') m.text = value;
    else if (edit.kind === 'class') (m.classes ??= []).push({ name: edit.prop, on: value === null ? null : value === 'add' });
    else m.styles.push({ prop: edit.prop, value: value === '' ? null : value });
    by.set(key, m);
  }
  return [...by.values()];
}

/** Undo: what the frame shows once `step` is taken back from `steps` (the steps before it). */
export function undoMessages(stepsBefore: readonly EditStep[], step: EditStep): ApplyStyleMessage[] {
  return frameMessages(step.edits.map((edit) => ({ edit, value: valueBefore(stepsBefore, edit) })));
}

/** How many edits per Design panel section (telemetry, never the values). */
export function sectionCounts(edits: readonly PendingEdit[]): Partial<Record<DesignEditSection, number>> {
  const out: Partial<Record<DesignEditSection, number>> = {};
  for (const e of edits) out[e.section] = (out[e.section] ?? 0) + 1;
  return out;
}

const quote = (s: string, max = 200) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
};

/** One edit in words, as the agent request and the pending list say it ("font-size 32px", "delete it"). */
export function editWords(e: PendingEdit): string {
  return e.kind === 'structure'
    ? structureWords(e)
    : e.kind === 'attr'
      ? `set its ${e.prop} text to ${quote(e.value)}`
      : e.kind === 'text'
        ? `set the text to ${quote(e.value)}`
        : e.kind === 'class'
          ? `${e.value} the class \`${e.prop}\``
          : e.value === ''
            ? `remove ${e.prop}`
            : `${e.prop} ${e.value}`;
}

/** The pending edits of one element, for the pending list and the agent request. */
export interface EditGroup {
  key: string;
  page: string;
  selector: string;
  /** The element's source reference, when an edit has one (the list selects the element by it). */
  src?: string;
  edits: PendingEdit[];
}

/** The edits grouped by element (page and selector), in the order first edited. */
export function editGroups(edits: readonly PendingEdit[], entry: string): EditGroup[] {
  const by = new Map<string, EditGroup>();
  for (const e of edits) {
    const page = e.page || entry;
    const key = `${page}\0${e.selector}`;
    const cur = by.get(key) ?? { key, page, selector: e.selector, edits: [] };
    if (!cur.src && e.src) cur.src = e.src;
    cur.edits.push(e);
    by.set(key, cur);
  }
  return [...by.values()];
}

/** "set font-size 32px, color #1E2430": "set" once, before the first property. */
const wordsOf = (edits: readonly PendingEdit[]) =>
  edits
    .map(editWords)
    .map((p, i) => (/^(set|remove|add) /.test(p) || ACTION_WORD.test(p) || i > 0 ? p : `set ${p}`))
    .join(', ');

/**
 * Ask the agent: one line per element, e.g. "On index.html › `main > h2`: set font-size 32px, color
 * #1E2430". `entry` names the page when the frame reported none.
 */
export function askMessage(edits: readonly PendingEdit[], entry: string): string {
  return editGroups(edits, entry)
    .map((g) => `On ${g.page} › \`${g.selector.replace(/`/g, "'")}\`: ${wordsOf(g.edits)}`)
    .join('\n');
}

/**
 * The steps without the requests that were sent (Ask the agent): each one, and the earlier values of
 * its element's property; a value set after it (once the request was shown) stays, as does every
 * other edit.
 */
export function withoutSent(steps: readonly EditStep[], sent: readonly PendingEdit[]): EditStep[] {
  const sentSet = new Set(sent);
  // Per property key: the sent value not reached yet (edits of that key up to it go).
  const waiting = new Map<string, PendingEdit>();
  for (const e of sent) if (e.kind !== 'structure') waiting.set(editKey(e), e);
  return steps
    .map((st) => ({
      edits: st.edits.filter((e) => {
        if (sentSet.has(e)) {
          if (e.kind !== 'structure') waiting.delete(editKey(e));
          return false;
        }
        return !(e.kind !== 'structure' && !e.writable && waiting.has(editKey(e)));
      }),
    }))
    .filter((st) => st.edits.length);
}

/**
 * The steps without `edit` (the pending list's ×): a property edit goes with every earlier value of
 * that property of that element; a structural one with the edits of the elements it made. Returns the
 * edits taken out, for the frame.
 */
export function withoutEdit(steps: readonly EditStep[], edit: PendingEdit): { steps: EditStep[]; removed: PendingEdit[] } {
  const removed: PendingEdit[] = [];
  const s = edit.structure;
  const made = s && (s.op === 'duplicate' || s.op === 'wrap' || s.op === 'insert') ? s.newId : null;
  const madeRef = made ? new RegExp(`(?::|[+])${made}(?:[+]|$)`) : null;
  const key = edit.kind === 'structure' ? null : editKey(edit);
  const gone = (e: PendingEdit) => e === edit || (key !== null && e.kind !== 'structure' && editKey(e) === key) || (!!madeRef && !!e.src && madeRef.test(e.src));
  const out = steps
    .map((st) => ({
      edits: st.edits.filter((e) => {
        if (!gone(e)) return true;
        removed.push(e);
        return false;
      }),
    }))
    .filter((st) => st.edits.length);
  return { steps: out, removed };
}

/** A structural request's words ("duplicate it", "move it before the hero section"). */
function structureWords(e: PendingEdit): string {
  const s = e.structure;
  switch (s?.op) {
    case 'duplicate':
      return 'duplicate it (the copy right after it)';
    case 'delete':
      return 'delete it';
    case 'move':
      return `move it ${e.detail ?? (s.beforeSrc !== undefined ? 'before another element' : 'into another element')}`;
    case 'wrap':
      return `group it${s.srcs.length > 1 && e.detail ? ` ${e.detail}` : ''} in a frame (a div with display: flex; flex-direction: column)`;
    case 'unwrap':
      return 'ungroup it (keep its children where it is, without it)';
    case 'rename':
      return s.name ? `name it ${quote(s.name, 100)} (its data-name)` : 'remove its data-name';
    case 'insert': {
      const where = s.intoSrc !== undefined ? 'as its last child' : s.afterSrc !== undefined ? 'right after it' : s.beforeSrc !== undefined ? 'right before it' : 'at the end of the page';
      return `add ${INSERT_WORDS[s.what](s)} ${where}`;
    }
    case 'image':
      return `show the image ${s.path} in it`;
    case 'block':
      return s.name ? `make it a reusable block named ${quote(s.name, 100)} (data-oide-block)` : 'stop it being a block (remove data-oide-block)';
    default:
      return 'change it';
  }
}
const ACTION_WORD = /^(duplicate|delete|move|group|ungroup|name|change|add|show|make|stop) /;

const INSERT_WORDS: Record<InsertWhat, (s: InsertOp) => string> = {
  frame: () => 'a frame (a div with display: flex; flex-direction: column; padding: 16px; gap: 8px)',
  text: () => 'a text (a p)',
  image: (s) => `an image (${/src="([^"]+)"/.exec(s.html ?? '')?.[1] ?? 'img'})`,
  button: () => 'a button',
  input: () => 'a text field (an input)',
  divider: () => 'a divider (an hr)',
  block: (s) => `a copy of the block ${quote(s.block?.name ?? '', 100)} (from ${s.block?.file ?? 'the design'})`,
};

const REFUSAL: Record<DesignEditRefusal, string> = {
  moved: 'the page changed there since you selected it',
  unsupported: 'this element cannot be edited here',
  has_children: 'it holds other elements, so its text cannot be replaced',
  missing: 'its file is gone',
  expression: 'it is written as code: ask the agent',
};

const STRUCT_WHAT: Record<StructureOp['op'], string> = {
  duplicate: 'duplicating',
  delete: 'deleting',
  move: 'moving',
  wrap: 'grouping',
  unwrap: 'ungrouping',
  rename: 'the name',
  insert: 'the new element',
  image: 'the image',
  block: 'the block',
};

/** Why main could not write an edit, in words. */
export const refusalText = (reason: DesignEditRefusal): string => REFUSAL[reason];

/** "font-size on h2 (the page changed there since you selected it)", for the toast after Save. */
export function refusedLabel(edit: PendingEdit, reason: DesignEditRefusal): string {
  const what = edit.kind === 'structure' ? STRUCT_WHAT[edit.structure?.op ?? 'delete'] : edit.kind === 'text' ? 'the text' : edit.kind === 'class' ? `the class ${edit.prop}` : edit.kind === 'attr' ? `the ${edit.prop} text` : edit.prop;
  const tag = /([a-z][\w-]*)(?:[#.:[][^>]*)?$/i.exec(edit.selector.split('>').at(-1)?.trim() ?? '')?.[1] ?? 'element';
  return `${what} on ${tag} (${REFUSAL[reason]})`;
}
