/**
 * The Design panel's direct edits, live (screen-artifacts.md › Design panel; the pure helpers are in
 * designEdits.ts, the pending list in draftStore.ts `design`). A field's change becomes one step of
 * pending edits and an `oide-apply-style` to the frame at once; text edited in place in the frame
 * (`oide-text-edited`) becomes a step too. Undo / Redo (the panel's buttons, Ctrl/Cmd+Z and
 * Shift+Ctrl/Cmd+Z here or in the frame) walk the steps and tell the frame what to show. Each page
 * load gets the pending edits again. Save is the Viewer's (one version through
 * `artifacts.applyDesignEdits`); edits the source map cannot write go to the agent as a request.
 * The Layers panel's structural edits (`onStructure`) are steps too: shown live with `oide-structure`;
 * undoing one (or discarding them) reloads the frame (`reload`), and the new page plays the steps left.
 * Discard has Undo discard (designDrafts.ts); the frame loads again to show what it brings back. The
 * pending list (`groups`) selects an element (`oide-select-node` by its source, else `oide-highlight`)
 * and takes one change back (`onRevert`). Ask the agent shows the request first (AskAgentForm.tsx):
 * Send, or Add to Feedback.
 *
 * A React element (`App.jsx:12:5`) is read in its own source (`artifacts.designSource`): the
 * classes of a `className` string become the Classes chips (`class` edits), and text written as an
 * expression (`{title}`) is edited as a request for the agent. An element made N times from one JSX
 * (`instances`) says "Edits all N" before anything changes.
 *
 * The Insert tools and Assets (`onInsert`) add an element where the selection says: inside it, last,
 * when it can hold elements (`container`), else right after it; with nothing selected, at the end of
 * the page. Main writes it on an HTML page, and a template into a React element whose children are
 * static; anything else is a request for the agent. An image's alt text and Replace (`image`), and
 * Make a block (`block`), are pending edits like the rest.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { classesOf, classesReplacedBy, designImageHtml, editClassList, tailwindFor, toggleClass, type ArtifactMeta, type DesignBlock, type DesignInsertTemplate, type DesignSourceInfo, type PreviewMultiSelected, type PreviewSelected, type PreviewSourceMap } from '@oide/protocol';
import { oide, ipcErrorMessage } from '../../lib/bridge';
import { trackDesignEdit, trackDesignField, trackDesignInsert } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import type { DesignPanelEdit } from './DesignPanel';
import { SYSTEM_FONTS, type StyleChange } from './DesignEditor';
import {
  askMessage,
  changedProps,
  cssSupports,
  editGroups,
  effectiveEdits,
  frameMessages,
  hasStructure,
  insertAnchor,
  isAllowedStyle,
  isHtmlSrc,
  hasUnshownStructure,
  isLiveStructure,
  isReactSrc,
  isReactStructureSrc,
  isRestructurable,
  isWritableSrc,
  nextNewId,
  refusedValue,
  replayMessages,
  sectionCounts,
  sourceLabel,
  sourceLocation,
  splitEdits,
  structureMessage,
  undoMessages,
  withoutEdit,
  withoutSent,
  type DesignEditSection,
  type EditGroup,
  type InsertOp,
  type InsertWhat,
  type PendingAsset,
  type PendingEdit,
  type StructureOp,
} from './designEdits';
import { templateOf } from './designInsert';
import { discardDesignDrafts, queueForAgent, sendToArtifactAgent } from './designDrafts';
import { useArtifactDrafts } from './draftStore';
import { colourKey, type DesignStyles } from './model';

export interface DesignEditingOptions {
  meta: ArtifactMeta;
  /** The saved version the frame shows (edits are made on it). */
  savedVersion: number;
  selection: PreviewSelected | null;
  /** The page the frame shows. */
  page: string;
  /** Whether that page carries the source map. */
  map: PreviewSourceMap | undefined;
  /** Why nothing can be edited now (Code has unsaved edits). */
  blocked?: string;
  styles: DesignStyles | null;
  post: (msg: unknown) => void;
  /** Save the pending edits (the Viewer's). */
  onSave?: () => void;
  saving?: boolean;
  /** Load the page again (Undo of a structural edit, Discard): the new page plays the steps left. */
  reload?: () => void;
  /** Read an image picked from disk as a pending asset (null: it could not be, and the user was told). */
  readImage?: (file: File) => Promise<PendingAsset | null>;
  /** The Shift+click selection (useCanvas.ts, set after this hook runs): field edits change every element of it. */
  multi?: { readonly current: PreviewMultiSelected | null };
  /** The saved entry page's text, to name the line of an HTML element (`index.html:14`). */
  entryText?: string;
  /** The entry page has unsaved edits in Code: its place in the saved file may not be where Code shows it. */
  entryDirty?: boolean;
  /** Show in Code: open Code on the element's file at its place. */
  onShowInCode?: (at: SourceAt) => void;
  /** Give the frame the keyboard focus (Edit text: the frame's text editing takes it from there). */
  focusFrame?: () => void;
  /** The blocks Assets lists now (a new block's name must not be taken), or null while read. */
  blocks?: () => readonly DesignBlock[] | null;
  /** Show the Layers panel's Assets tab (the Make a block toast's Show). */
  onShowAssets?: () => void;
}

/** A point of the page a new element goes by (an Assets drop, a placing click): `PreviewDropPlace`. */
export interface InsertAt {
  zone: 'into' | 'before' | 'after' | 'end';
  src?: string;
  selector: string;
  page: string;
  instances?: number;
}

/** Where Show in Code goes: a file and a start-tag offset (HTML), or a 1-based line and column (React). */
export type SourceAt = NonNullable<ReturnType<typeof sourceLocation>>;

/** What an insert adds besides a fixed template: an image (picked, or one of the design's) or a block. */
export interface InsertOptions {
  asset?: PendingAsset;
  /** An image of the design (Assets › Images), from its root. */
  image?: string;
  block?: DesignBlock;
  /** Where it goes (else by the selection), and how it was chosen: dropped there or clicked. */
  at?: InsertAt;
  via?: 'drop' | 'click';
}

/** The element a style edit is about: its source reference when it has one, else its selector. */
export interface StyleTarget {
  src?: string;
  selector: string;
  page: string;
}

/** The element a structural edit is about, as the Layers panel knows it. */
export interface StructureTarget {
  src?: string;
  /**
   * Every element the edit names is the only one in the page made from its source (React designs:
   * main restructures only those; an element of a list or of a component used twice is a request).
   */
  single?: boolean;
  /** Its selector when it is the selection; else how a request names it. */
  selector: string;
  page: string;
}

/** One structural change of a batch (`onStructures`): its element, the op for a new-element id, the references it needs. */
export interface StructureChange {
  target: StructureTarget;
  make: (newId: string) => StructureOp;
  refs: ReadonlyArray<string | undefined>;
  detail?: string;
}

const EMPTY: PendingEdit[] = [];

/** Drop the edits the agent was sent (or that were saved) from every step, keeping the rest. */
export function keepDesignEdits(artifactId: string, keep: (e: PendingEdit) => boolean, baseVersion?: number): void {
  const store = useArtifactDrafts.getState();
  const cur = store.design[artifactId];
  if (!cur) return;
  const prune = (steps: typeof cur.steps) => steps.map((s) => ({ edits: s.edits.filter(keep) })).filter((s) => s.edits.length);
  store.setDesign(artifactId, { baseVersion: baseVersion ?? cur.baseVersion, steps: prune(cur.steps), redo: prune(cur.redo) });
}

export function useDesignEditing({ meta, savedVersion, selection, page, map, blocked: outside, styles, post, onSave, saving = false, reload, readImage, blocks, onShowAssets, multi, entryText, entryDirty, onShowInCode, focusFrame }: DesignEditingOptions) {
  const draft = useArtifactDrafts((s) => s.design[meta.id]);
  const steps = draft?.steps;
  const split = useMemo(() => (steps ? splitEdits(steps) : { save: EMPTY, ask: EMPTY }), [steps]);
  const [asking, setAsking] = useState(false);
  // Stale: edits still to save or ask for, made on another version (steps every field was reset in are not).
  const stale = !!draft && draft.baseVersion !== savedVersion && split.save.length + split.ask.length > 0;
  const blocked =
    outside ??
    (stale ? `Your Design panel edits are on v${draft!.baseVersion} and the design is now at v${savedVersion}: choose Keep mine or Use theirs above first.` : saving ? 'Saving…' : undefined);
  // A React selection's own source: its className classes and what its text is (null while read).
  const reactSrc = map === 'on' && isReactSrc(selection?.src) ? selection!.src! : undefined;
  const [source, setSource] = useState<{ key: string; info: DesignSourceInfo } | null>(null);
  const sourceKey = reactSrc ? `${meta.id}\0${savedVersion}\0${reactSrc}` : '';
  useEffect(() => {
    if (!reactSrc) return;
    let on = true;
    oide
      .invoke('artifacts.designSource', { id: meta.id, version: savedVersion, src: reactSrc })
      .then((info) => on && setSource({ key: sourceKey, info }))
      .catch(() => on && setSource({ key: sourceKey, info: { found: false, classes: null, classCode: false, text: 'none' } }));
    return () => {
      on = false;
    };
  }, [meta.id, savedVersion, reactSrc, sourceKey]);
  const info = source?.key === sourceKey ? source.info : null;

  const live = useRef({ selection, page, map, blocked, savedVersion, info, reload, readImage, blocks, onShowAssets, multi, focusFrame });
  live.current = { selection, page, map, blocked, savedVersion, info, reload, readImage, blocks, onShowAssets, multi, focusFrame };
  // Undo discard brought edits back: load the page again, which plays them (onPickerReady).
  const restores = useArtifactDrafts((s) => s.restores[meta.id] ?? 0);
  const seenRestores = useRef(restores);
  useEffect(() => {
    if (restores === seenRestores.current) return;
    seenRestores.current = restores;
    live.current.reload?.();
  }, [restores]);
  /** The image just inserted: its alt field takes the focus when the frame selects it. */
  const [altFor, setAltFor] = useState<string | null>(null);

  /** Whether main can write edits of this element (a page with the map, and a source for it). */
  const writable = (src: string | undefined) => live.current.map === 'on' && isWritableSrc(src);

  const record = useCallback(
    (edits: PendingEdit[]) => {
      if (!edits.length) return;
      useArtifactDrafts.getState().pushDesign(meta.id, live.current.savedVersion, { edits });
    },
    [meta.id],
  );

  /**
   * Style changes of any elements (the selection's fields, a canvas handle, Align on a flex container
   * or on several positioned elements) as one step, shown in the frame at once. `shown`: the frame
   * already shows them (a canvas gesture), so when nothing can be edited now it is put back instead.
   * `quiet`: a refused value is told on the field, not in a toast. Returns whether the step was made.
   */
  const onTargets = useCallback(
    (list: ReadonlyArray<{ target: StyleTarget; section: DesignEditSection; changes: StyleChange[] }>, opts?: { preview?: boolean; shown?: boolean; quiet?: boolean }): boolean => {
      const edits: PendingEdit[] = list.flatMap(({ target, section, changes }) =>
        changes.map(([prop, value]): PendingEdit => ({
          ...(target.src ? { src: target.src } : {}),
          writable: writable(target.src),
          selector: target.selector,
          page: target.page,
          kind: 'style',
          prop,
          value,
          section,
        })),
      );
      if (!edits.length) return false;
      const blockedNow = live.current.blocked;
      const ok = edits.every((e) => isAllowedStyle(e.prop, e.value));
      if (blockedNow || !ok) {
        if (opts?.shown) for (const m of undoMessages(useArtifactDrafts.getState().design[meta.id]?.steps ?? [], { edits })) post(m);
        if (!opts?.preview && !(opts?.quiet && !blockedNow)) toast(blockedNow ?? 'That value cannot be used here.', blockedNow ? 'info' : 'warning');
        return false;
      }
      for (const m of frameMessages(edits.map((edit) => ({ edit, value: edit.value })))) post(m);
      if (!opts?.preview) record(edits);
      return true;
    },
    [meta.id, post, record],
  );

  /** The elements the fields edit: every element of a multiple selection (the selection among them), else the selection. */
  const fieldTargets = useCallback((): StyleTarget[] => {
    const sel = live.current.selection;
    if (!sel) return [];
    const one: StyleTarget = { ...(sel.src ? { src: sel.src } : {}), selector: sel.selector, page: sel.page };
    const m = live.current.multi?.current;
    if (!m || m.items.length < 2) return [one];
    return m.items.map((i) => ({ ...(i.src ? { src: i.src } : {}), selector: i.selector, page: m.page || sel.page }));
  }, []);

  /**
   * A field's change, for the selection (every selected element with Shift+click). Returns why the
   * value was refused (the field shows it and puts its last good value back), else null.
   */
  const onStyle = useCallback(
    (section: DesignEditSection, changes: StyleChange[], opts?: { preview?: boolean }): string | null => {
      if (!live.current.selection || live.current.blocked) return null;
      const supports = cssSupports();
      for (const [prop, value] of changes) {
        const why = refusedValue(prop, value, supports);
        if (why) {
          if (!opts?.preview) trackDesignField('refused');
          return why;
        }
      }
      const targets = fieldTargets();
      onTargets(
        targets.map((target) => ({ target, section, changes })),
        { ...opts, quiet: true },
      );
      return null;
    },
    [fieldTargets, onTargets],
  );

  /** Reset to page value: the fields' properties (`text`: the text) of the selection (every selected element) as the page has them. */
  const onReset = useCallback(
    (props: readonly string[]) => {
      if (live.current.blocked) return toast(live.current.blocked, 'info');
      const steps = useArtifactDrafts.getState().design[meta.id]?.steps ?? [];
      const edits: PendingEdit[] = [];
      for (const target of fieldTargets()) {
        const changed = changedProps(steps, target);
        for (const p of props) {
          const was = changed.get(p);
          if (was) edits.push({ ...was, ...(target.src ? { src: target.src } : {}), selector: target.selector, page: target.page, value: '', reset: true });
        }
      }
      if (!edits.length) return;
      for (const m of frameMessages(edits.map((edit) => ({ edit, value: null })))) post(m);
      record(edits);
      trackDesignField('reset');
    },
    [meta.id, fieldTargets, post, record],
  );

  /** Edit text (F2): the frame edits the selection's text in place, as a double-click does. */
  const onEditText = useCallback(() => {
    const sel = live.current.selection;
    if (!sel?.textOnly || live.current.blocked) return;
    live.current.focusFrame?.();
    post({ type: 'oide-edit-text' });
    trackDesignField('edit_text');
  }, [post]);

  /** The frame's text edited in place: a step, or (blocked) put back. */
  const onTextEdited = useCallback(
    (m: { selector: string; page: string; src?: string; text: string }) => {
      // Text written as code (`{title}`) can only change through the agent.
      const code = !!m.src && m.src === live.current.selection?.src && live.current.info?.text === 'expression';
      const edit: PendingEdit = { ...(m.src ? { src: m.src } : {}), writable: writable(m.src) && !code, selector: m.selector, page: m.page, kind: 'text', prop: 'text', value: m.text, section: 'text' };
      if (live.current.blocked) {
        for (const msg of undoMessages(useArtifactDrafts.getState().design[meta.id]?.steps ?? [], { edits: [edit] })) post(msg);
        toast(live.current.blocked, 'info');
        return;
      }
      record([edit]);
    },
    [meta.id, post, record],
  );

  /** The next new-element id of the draft (`n1`, `n2`, …; undone steps keep theirs). */
  const newId = useCallback(() => {
    const d = useArtifactDrafts.getState().design[meta.id];
    return nextNewId([...(d?.steps ?? []), ...(d?.redo ?? [])]);
  }, [meta.id]);

  /**
   * Layers panel changes of the structure as one step (one, or a Layers key on a multiple selection:
   * Del, Ctrl+D), each with its own new-element id. Each is written by main when it can be (an HTML
   * source, or a React element made once from its source: `isRestructurable`), shown live when the
   * frame may change it (`isLiveStructure`), else a request for the agent. Returns the edits, or null
   * when nothing can be edited now.
   */
  const onStructures = useCallback(
    (list: ReadonlyArray<StructureChange>): PendingEdit[] | null => {
      if (live.current.blocked) {
        toast(live.current.blocked, 'info');
        return null;
      }
      if (!list.length) return null;
      // A React structural edit is not shown live: the tree is stale until Save, so take no other
      // structural change of a React element on top of it (it would be planned against the old tree).
      const steps = useArtifactDrafts.getState().design[meta.id]?.steps ?? [];
      if (list.some((c) => c.refs.some((r) => isReactStructureSrc(r))) && hasUnshownStructure(steps)) {
        toast('Save first (Ctrl+S): a Layers change of this React design is pending and not shown yet, so the layers here are as they were before it.', 'info');
        return null;
      }
      const first = Number(newId().slice(1)) || 1;
      const edits = list.map(({ target, make, refs, detail }, i): PendingEdit => {
        const structure = make(`n${first + i}`);
        return {
          ...(target.src ? { src: target.src } : {}),
          // Main restructures HTML pages, and React elements made once from their source (`isRestructurable`).
          writable: live.current.map === 'on' && isRestructurable(refs, structure.op, target.single === true),
          selector: target.selector,
          page: target.page,
          kind: 'structure',
          prop: structure.op,
          value: '',
          section: 'layers',
          structure,
          ...(detail ? { detail } : {}),
        };
      });
      for (const edit of edits) {
        const m = edit.writable ? structureMessage(edit) : null;
        if (m) post(m);
      }
      if (edits.some((e) => e.writable && !isLiveStructure(e)))
        toast('Pending until you save (Ctrl+S): a React design shows Layers changes once saved, and Layers takes no other change of it until then.', 'info');
      record(edits);
      return edits;
    },
    [newId, post, record, meta.id],
  );
  const onStructure = useCallback(
    (target: StructureTarget, make: (newId: string) => StructureOp, refs: ReadonlyArray<string | undefined>, detail?: string): PendingEdit | null =>
      onStructures([{ target, make, refs, ...(detail ? { detail } : {}) }])?.[0] ?? null,
    [onStructures],
  );

  /**
   * Insert (the toolbar's tools, F / T, Assets): a fixed template, an image or a block's copy, where
   * `opts.at` says (an Assets drop, a placing click: inside, before or after the element there), else
   * inside the selection (last) when it can hold elements, else after it; at the end of the page with
   * nothing selected. Returns the edit, or null when nothing can be edited now.
   */
  const onInsert = useCallback(
    (what: InsertWhat, opts: InsertOptions = {}): PendingEdit | null => {
      const cur = live.current;
      if (cur.blocked) {
        toast(cur.blocked, 'info');
        return null;
      }
      const sel = cur.selection;
      const at = opts.at;
      const pageNow = (at ? at.page : sel?.page) || cur.page || meta.entry;
      // The element it goes by: the one at the point, else the selection (none: the end of the page).
      const by = at ? (at.zone === 'end' ? null : { src: at.src, selector: at.selector, instances: at.instances ?? 1 }) : sel ? { src: sel.src, selector: sel.selector, instances: sel.instances ?? 1 } : null;
      const react = isReactSrc(by?.src) || /\.(?:jsx|tsx)$/i.test(meta.entry);
      const anchor = by ? (by.src ?? '') : undefined;
      const place: Pick<InsertOp, 'intoSrc' | 'afterSrc' | 'beforeSrc' | 'page'> = !by
        ? { page: pageNow }
        : at
          ? at.zone === 'into'
            ? { intoSrc: anchor! }
            : at.zone === 'before'
              ? { beforeSrc: anchor! }
              : { afterSrc: anchor! }
          : sel!.container
            ? { intoSrc: anchor! }
            : { afterSrc: anchor! };
      const html = what === 'block' ? undefined : what === 'image' ? designImageHtml(opts.asset?.path ?? opts.image ?? '', '') : templateOf(what as DesignInsertTemplate);
      const on = cur.map === 'on';
      // Main writes HTML pages, and a template into a React element (one, not a list) whose children are static.
      const writable =
        on &&
        (react
          ? what !== 'image' && what !== 'block' && isReactSrc(place.intoSrc) && (by?.instances ?? 1) === 1
          : by
            ? isHtmlSrc(anchor)
            : /\.html?$/i.test(pageNow));
      const id = newId();
      const structure: InsertOp = {
        op: 'insert',
        newId: id,
        what,
        ...(html !== undefined ? { html } : {}),
        ...(opts.block ? { block: { src: opts.block.src, name: opts.block.name, file: opts.block.file, ...(opts.block.html ? { html: opts.block.html } : {}) } } : {}),
        ...place,
        ...(opts.asset ? { asset: opts.asset } : {}),
        ...(what === 'text' ? { edit: true } : {}),
      };
      const edit: PendingEdit = {
        ...(anchor ? { src: anchor } : {}),
        writable,
        selector: by?.selector ?? 'body',
        page: pageNow,
        kind: 'structure',
        prop: 'insert',
        value: '',
        section: 'insert',
        structure,
      };
      const m = writable ? structureMessage(edit, true) : null;
      if (m) post(m);
      record([edit]);
      trackDesignInsert(what, at ? (opts.via ?? 'drop') : sel ? 'selection' : 'end');
      if (what === 'image' && writable && !react) setAltFor(`${fileOfInsert(structure)}:${id}`);
      if (!writable) toast(react && (what === 'image' || what === 'block') ? 'Added as a request for the agent: images and blocks go into a React design through its agent. Send it with Ask the agent.' : 'Added as a request for the agent: this place is not written in the page\'s HTML. Send it with Ask the agent.', 'info');
      return edit;
    },
    [meta.entry, newId, post, record],
  );

  /** Replace image: the selected `img` shows a picked file (a new asset) or another image of the design. */
  const onReplaceImage = useCallback(
    (pick: { asset: PendingAsset } | { path: string }) => {
      const sel = live.current.selection;
      if (!sel || sel.tag !== 'img') return;
      if (live.current.blocked) {
        toast(live.current.blocked, 'info');
        return;
      }
      const structure: StructureOp = 'asset' in pick ? { op: 'image', path: pick.asset.path, asset: pick.asset } : { op: 'image', path: pick.path };
      const edit: PendingEdit = {
        ...(sel.src ? { src: sel.src } : {}),
        writable: live.current.map === 'on' && isHtmlSrc(sel.src),
        selector: sel.selector,
        page: sel.page,
        kind: 'structure',
        prop: 'image',
        value: '',
        section: 'insert',
        structure,
      };
      const m = edit.writable ? structureMessage(edit, true) : null;
      if (m) post(m);
      record([edit]);
      trackDesignInsert('replace_image');
      if (!edit.writable) toast('Added as a request for the agent: this image is not written in the page\'s HTML. Send it with Ask the agent.', 'info');
    },
    [post, record],
  );

  /** The selected image's alt text (a pending `attr` edit; nothing to show in the frame). */
  const onAlt = useCallback(
    (value: string) => {
      const sel = live.current.selection;
      if (!sel || sel.tag !== 'img' || live.current.blocked) return;
      record([{ ...(sel.src ? { src: sel.src } : {}), writable: writable(sel.src), selector: sel.selector, page: sel.page, kind: 'attr', prop: 'alt', value: value.slice(0, 300), section: 'insert' }]);
    },
    [record],
  );

  /**
   * Name a block (or, with '', stop it being one): `data-oide-block` on an element by its source. A
   * name another block has is refused with a warning. Returns whether the edit was made.
   */
  const blockEdit = useCallback(
    (target: { src: string; selector: string; page: string }, name: string, track: 'make_block' | 'rename_block' | 'unblock'): boolean => {
      if (!isHtmlSrc(target.src)) return false;
      if (live.current.blocked) {
        toast(live.current.blocked, 'info');
        return false;
      }
      const clean = cleanBlockName(name);
      const other = clean ? blockNameTaken(live.current.blocks?.() ?? null, clean, target.src) : undefined;
      if (other) {
        toast(`“${clean}” is already a block (on ${other.file}). Choose another name.`, 'warning');
        return false;
      }
      const edit: PendingEdit = { src: target.src, writable: live.current.map === 'on' || track !== 'make_block', selector: target.selector, page: target.page, kind: 'structure', prop: 'block', value: '', section: 'insert', structure: { op: 'block', name: clean } };
      const m = edit.writable ? structureMessage(edit, true) : null;
      if (m) post(m);
      record([edit]);
      trackDesignInsert(track);
      if (track === 'make_block') {
        const show = live.current.onShowAssets;
        toast(`Added “${clean}” to Assets.`, 'success', show ? { action: { label: 'Show', run: show } } : {});
      }
      return true;
    },
    [post, record],
  );

  /** Make a block (or, with '', stop being one): `data-oide-block` on the selection. */
  const onMakeBlock = useCallback(
    (name: string): boolean => {
      const sel = live.current.selection;
      if (!sel?.src || !isHtmlSrc(sel.src)) return false;
      return blockEdit({ src: sel.src, selector: sel.selector, page: sel.page }, name, name.trim() ? 'make_block' : 'unblock');
    },
    [blockEdit],
  );

  /** Assets › a block's menu: Rename (a new name) or Stop being a block (''), on whichever page it is. */
  const onBlock = useCallback(
    (block: DesignBlock, name: string): boolean => blockEdit({ src: block.src, selector: `${block.tag}[data-oide-block="${block.name.replace(/["\\]/g, '')}"]`, page: block.file }, name, name.trim() ? 'rename_block' : 'unblock'),
    [blockEdit],
  );

  /** The classes the chips show now (set below), for an added class to replace its group's. */
  const shownClasses = useRef<readonly string[] | null>(null);
  /**
   * Classes chips: add or remove one class of the selection's className. An added class takes the
   * place of its utility group's (same variants): both kept, Tailwind's CSS order would pick.
   */
  const onClass = useCallback(
    (cls: string, on: boolean) => {
      const sel = live.current.selection;
      if (!sel?.src || live.current.blocked) return;
      const base = { src: sel.src, writable: writable(sel.src), selector: sel.selector, page: sel.page, kind: 'class' as const, section: 'classes' as const };
      const replaced = on ? classesReplacedBy(shownClasses.current ?? [], cls) : [];
      const edits: PendingEdit[] = [...replaced.map((c) => ({ ...base, prop: c, value: 'remove' })), { ...base, prop: cls, value: on ? 'add' : 'remove' }];
      for (const m of frameMessages(edits.map((edit) => ({ edit, value: edit.value })))) post(m);
      record(edits);
    },
    [post, record],
  );

  const undo = useCallback(() => {
    const store = useArtifactDrafts.getState();
    const before = store.design[meta.id]?.steps.slice(0, -1) ?? [];
    const step = store.undoDesign(meta.id);
    if (!step) return;
    // A structural step has no inverse in the frame: load the page again, which plays the steps left.
    if (hasStructure(step) && step.edits.some((e) => e.writable) && live.current.reload) live.current.reload();
    else for (const m of undoMessages(before, step)) post(m);
  }, [meta.id, post]);
  const redo = useCallback(() => {
    const step = useArtifactDrafts.getState().redoDesign(meta.id);
    if (step) for (const m of replayMessages(step.edits)) post(m);
  }, [meta.id, post]);

  /** A page loaded: show the pending edits made on it again, in order (only on the version they were made on). */
  const onPickerReady = useCallback(
    (p: string) => {
      const d = useArtifactDrafts.getState().design[meta.id];
      if (!d || d.baseVersion !== live.current.savedVersion) return;
      for (const m of replayMessages(effectiveEdits(d.steps), p)) post(m);
    },
    [meta.id, post],
  );

  const discard = useCallback(() => {
    const d = useArtifactDrafts.getState().design[meta.id];
    if (!d) return;
    const all = effectiveEdits(d.steps);
    const reloadNow = all.some((e) => e.kind === 'structure' && e.writable) && live.current.reload;
    if (!reloadNow) for (const m of frameMessages(all.map((edit) => ({ edit, value: null })))) post(m);
    discardDesignDrafts(meta.id, { design: true });
    if (reloadNow) live.current.reload!();
  }, [meta.id, post]);

  /** The pending list's ×: one change back (a property with its earlier values; an element made with its edits). */
  const revert = useCallback(
    (edit: PendingEdit) => {
      const store = useArtifactDrafts.getState();
      const d = store.design[meta.id];
      if (!d) return;
      const { steps: left, removed } = withoutEdit(d.steps, edit);
      if (!removed.length) return;
      store.setDesign(meta.id, { baseVersion: d.baseVersion, steps: left, redo: [] });
      const reloadNow = removed.some((e) => e.kind === 'structure' && e.writable) && live.current.reload;
      if (reloadNow) live.current.reload!();
      else for (const m of frameMessages(removed.map((e) => ({ edit: e, value: null })))) post(m);
      trackDesignEdit('reverted', sectionCounts([edit]));
    },
    [meta.id, post],
  );

  /** The pending list: select the element of a group in the frame (by its source, else outline it by selector). */
  const pick = useCallback(
    (g: EditGroup) => {
      const here = live.current.page || meta.entry;
      if (g.page !== here) {
        toast(`That element is on ${g.page}. Open that page to select it.`, 'info');
        return;
      }
      if (g.src) post({ type: 'oide-select-node', index: -1, src: g.src });
      else post({ type: 'oide-highlight', selector: g.selector.slice(0, 500) });
    },
    [meta.entry, post],
  );

  /** Take the requests that went to the agent out of the pending list (only those: later ones stay). */
  const dropSent = useCallback(
    (sent: readonly PendingEdit[]) => {
      const store = useArtifactDrafts.getState();
      const d = store.design[meta.id];
      if (d) store.setDesign(meta.id, { baseVersion: d.baseVersion, steps: withoutSent(d.steps, sent), redo: withoutSent(d.redo, sent) });
    },
    [meta.id],
  );

  /**
   * Ask the agent, with the request the person read (and may have edited), about `edits`: the
   * requests pending when the form opened. Sent to the artifact's agent (a new one when it has none),
   * or added to the Feedback tray; either way those requests leave the pending list, and any made
   * since stay. Returns whether it went.
   */
  const ask = useCallback(
    async (text: string, how: 'send' | 'queue', edits: readonly PendingEdit[]): Promise<boolean> => {
      if (!edits.length || asking || !text.trim()) return false;
      if (how === 'queue') {
        if (!queueForAgent(meta.id, meta.entry, text)) return false;
        dropSent(edits);
        trackDesignEdit('queued', sectionCounts(edits));
        toast('Added to the feedback for the agent: send it from the Agent panel.', 'success');
        return true;
      }
      setAsking(true);
      try {
        await sendToArtifactAgent(meta.id, text);
        dropSent(edits);
        trackDesignEdit('via_agent', sectionCounts(edits));
        toast(edits.length === 1 ? 'Asked the agent to make the change.' : `Asked the agent to make ${edits.length} changes.`, 'success');
        return true;
      } catch (err) {
        toast(`Couldn't ask the agent: ${ipcErrorMessage(err)}`, 'error');
        return false;
      } finally {
        setAsking(false);
      }
    },
    [meta.id, meta.entry, asking, dropSent],
  );

  /** Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z in the preview and the panel (not in a multi-line field). */
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'z') return;
      if ((e.target as Element | null)?.closest?.('textarea')) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    },
    [undo, redo],
  );

  // The page's fonts first, then system stacks; its colours (opaque ones, most used first) as swatches.
  const fonts = useMemo(() => [...new Set([...(styles?.textStyles ?? []).map((t) => t.family).filter((f): f is string => !!f), ...SYSTEM_FONTS])].slice(0, 30), [styles]);
  const swatches = useMemo(() => (styles?.colours ?? []).map((c) => c.key).filter((k) => k.length === 7).slice(0, 16), [styles]);
  // The design's colour variables, as swatches that write `var(--name)`.
  const colourVars = useMemo(() => colourVariables(styles), [styles]);

  // The selection's properties with pending edits (the fields mark them; Reset puts one back).
  const changed = useMemo(() => (selection ? new Set(changedProps(steps ?? [], { ...(selection.src ? { src: selection.src } : {}), selector: selection.selector, page: selection.page }).keys()) : new Set<string>()), [selection, steps]);

  // Where the selection is written: its file and line, and Show in Code.
  const at = sourceLocation(selection?.src);
  const sourceRef = at
    ? {
        label: sourceLabel(at, at.file === meta.entry ? entryText : undefined),
        ...(onShowInCode
          ? {
              onShow: () => {
                onShowInCode(at);
                trackDesignField('show_in_code');
              },
            }
          : {}),
        // The line is the saved page's; Code shows unsaved edits of it, where the element may be elsewhere.
        ...(entryDirty && at.file === meta.entry ? { off: 'Code has unsaved changes to this page: save or discard them first (this is the saved line).' } : {}),
      }
    : undefined;

  const askReason = !selection
    ? undefined
    : map === 'too-large'
      ? 'This page is too large for direct edits (over 2 MB), so changes here go to the agent as a request.'
      : selection.src && !isWritableSrc(selection.src)
        ? 'This element comes from a script file, so changes here go to the agent as a request.'
        : !selection.src || map !== 'on'
          ? "This element is not written in the page's HTML (a script makes it), so changes here go to the agent as a request."
          : undefined;

  // The Classes chips: the source's classes as Save will leave them: the pending class edits of this
  // element applied, and its field edits written as main writes them (tailwind.ts).
  const classes = useMemo(() => {
    if (!reactSrc || !info || (info.classes === null && !info.classCode)) return undefined;
    if (!info.classes) return { classes: null, code: info.classCode };
    let text = info.classes.join(' ');
    for (const e of effectiveEdits(steps ?? [])) {
      if (e.src !== reactSrc) continue;
      if (e.kind === 'class') text = toggleClass(text, e.prop, e.value === 'add');
      else if (e.kind === 'style') {
        const change = tailwindFor(e.prop, e.value);
        if (change) text = editClassList(text, change);
      }
    }
    return { classes: classesOf(text), code: info.classCode };
  }, [reactSrc, info, steps]);
  shownClasses.current = classes?.classes ?? null;

  // Image: its alt text as Save will write it (the last pending edit, else the page's).
  const img = selection?.tag === 'img' ? selection : null;
  const alt = useMemo(() => {
    if (!img) return '';
    const last = effectiveEdits(steps ?? []).filter((e) => e.kind === 'attr' && e.prop === 'alt' && e.src === img.src && e.page === img.page).at(-1);
    return last?.value ?? img.alt ?? '';
  }, [img, steps]);
  const replaceWith = useCallback(
    async (file: File) => {
      const asset = await live.current.readImage?.(file);
      if (asset) onReplaceImage({ asset });
    },
    [onReplaceImage],
  );

  // The pending list: every edit (to save and for the agent), grouped by element; the request as sent.
  const all = useMemo(() => (steps ? effectiveEdits(steps) : EMPTY), [steps]);
  const groups = useMemo(() => editGroups(all, meta.entry), [all, meta.entry]);
  const askText = useMemo(() => askMessage(split.ask, meta.entry), [split.ask, meta.entry]);
  const stepEdits = useMemo(() => new Set((steps ?? []).flatMap((st) => st.edits)), [steps]);

  const edit: DesignPanelEdit = {
    ...(blocked ? { blocked } : {}),
    ...(askReason ? { askReason } : {}),
    ...(reactSrc && (selection?.instances ?? 1) > 1 ? { instances: selection!.instances! } : {}),
    ...(classes ? { classes: { ...classes, onChange: onClass } } : {}),
    ...(reactSrc && info?.text === 'expression' && selection?.textOnly ? { textNote: 'Its text is written as code, so a text edit goes to the agent as a request.' } : {}),
    ...(img ? { image: { alt, onAlt, onReplace: (file: File) => void replaceWith(file), autoFocus: !!img.src && img.src === altFor } } : {}),
    ...(selection?.src && isHtmlSrc(selection.src) && map === 'on'
      ? { block: { name: selection.block ?? '', onMake: onMakeBlock, taken: (name: string) => blockNameTaken(live.current.blocks?.() ?? null, cleanBlockName(name), selection.src!)?.file ?? null } }
      : {}),
    onStyle,
    onReset,
    changed,
    ...(selection?.textOnly ? { onEditText } : {}),
    ...(sourceRef ? { source: sourceRef } : {}),
    fonts,
    swatches,
    colourVars,
    pending: { save: split.save.length, ask: split.ask.length, canUndo: !!draft?.steps.length, canRedo: !!draft?.redo.length, saving, asking },
    onUndo: undo,
    onRedo: redo,
    onDiscard: discard,
    onSave: () => onSave?.(),
    artifactId: meta.id,
    groups,
    askText,
    askEdits: split.ask,
    stepEdits,
    onAsk: ask,
    onRevert: revert,
    onPick: pick,
  };
  return { edit, onTextEdited, onPickerReady, onKeyDown, onStructure, onStructures, onTargets, onInsert, onReplaceImage, onMakeBlock, onBlock, undo, redo, ask, pending: split.save.length + split.ask.length, asking };
}

/** A block name as it is written (`data-oide-block`): one line, no angle brackets, at most 100 characters. */
export const cleanBlockName = (name: string): string => name.replace(/[\r\n<>]/g, ' ').trim().slice(0, 100);

/** Another block (not `src`) with this name (case-insensitive), if any. */
export function blockNameTaken(blocks: readonly DesignBlock[] | null, name: string, src: string): DesignBlock | undefined {
  const n = name.trim().toLowerCase();
  if (!n || !blocks) return undefined;
  return blocks.find((b) => b.src !== src && b.name.trim().toLowerCase() === n);
}

/** The design's variables that hold a colour (`--accent: #7AA2F7`), with that colour as a hex for the swatch. */
export function colourVariables(styles: DesignStyles | null): Array<{ name: string; hex: string }> {
  const out: Array<{ name: string; hex: string }> = [];
  for (const v of styles?.vars ?? []) {
    const hex = colourKey(v.value);
    if (hex && /^--[\w-]{1,100}$/.test(v.name)) out.push({ name: v.name, hex });
  }
  return out.slice(0, 24);
}

/** The file an insert goes into (its page, or its anchor's file). */
function fileOfInsert(s: InsertOp): string {
  const anchor = insertAnchor(s);
  return s.page ?? (anchor ? anchor.replace(/:[^:]*$/, '') : '');
}
