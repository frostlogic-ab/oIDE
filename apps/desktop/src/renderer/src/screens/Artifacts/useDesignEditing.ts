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
 */
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ArtifactMeta, PreviewSelected, PreviewSourceMap } from '@oide/protocol';
import { oide, ipcErrorMessage } from '../../lib/bridge';
import { trackDesignEdit } from '../../lib/telemetry';
import { useAgents } from '../../stores/agents';
import { toast } from '../../stores/ui';
import type { DesignPanelEdit } from './DesignPanel';
import { SYSTEM_FONTS, type StyleChange } from './DesignEditor';
import {
  askMessage,
  effectiveEdits,
  frameMessages,
  hasStructure,
  isAllowedStyle,
  isWritableSrc,
  nextNewId,
  replayMessages,
  sectionCounts,
  splitEdits,
  structureMessage,
  undoMessages,
  type DesignEditSection,
  type PendingEdit,
  type StructureOp,
} from './designEdits';
import { useArtifactDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';
import { artifactAgentOf, type DesignStyles } from './model';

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
}

/** The element a structural edit is about, as the Layers panel knows it. */
export interface StructureTarget {
  src?: string;
  /** Its selector when it is the selection; else how a request names it. */
  selector: string;
  page: string;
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

export function useDesignEditing({ meta, savedVersion, selection, page, map, blocked: outside, styles, post, onSave, saving = false, reload }: DesignEditingOptions) {
  const draft = useArtifactDrafts((s) => s.design[meta.id]);
  const steps = draft?.steps;
  const split = useMemo(() => (steps ? splitEdits(steps) : { save: EMPTY, ask: EMPTY }), [steps]);
  const [asking, setAsking] = useState(false);
  const stale = !!draft && draft.steps.length > 0 && draft.baseVersion !== savedVersion;
  const blocked =
    outside ??
    (stale ? `Your Design panel edits are on v${draft!.baseVersion} and the design is now at v${savedVersion}: choose Keep mine or Use theirs above first.` : saving ? 'Saving…' : undefined);
  const live = useRef({ selection, page, map, blocked, savedVersion, reload });
  live.current = { selection, page, map, blocked, savedVersion, reload };

  /** Whether main can write edits of this element (an HTML page with the map, and a source for it). */
  const writable = (src: string | undefined) => live.current.map === 'on' && isWritableSrc(src);

  const record = useCallback(
    (edits: PendingEdit[]) => {
      if (!edits.length) return;
      useArtifactDrafts.getState().pushDesign(meta.id, live.current.savedVersion, { edits });
    },
    [meta.id],
  );

  const onStyle = useCallback(
    (section: DesignEditSection, changes: StyleChange[], opts?: { preview?: boolean }) => {
      const sel = live.current.selection;
      if (!sel || live.current.blocked) return;
      const ok = changes.filter(([p, v]) => isAllowedStyle(p, v));
      if (ok.length !== changes.length) {
        if (!opts?.preview) toast('That value cannot be used here.', 'warning');
        return;
      }
      const edits: PendingEdit[] = ok.map(([prop, value]) => ({
        ...(sel.src ? { src: sel.src } : {}),
        writable: writable(sel.src),
        selector: sel.selector,
        page: sel.page,
        kind: 'style',
        prop,
        value,
        section,
      }));
      for (const m of frameMessages(edits.map((edit) => ({ edit, value: edit.value })))) post(m);
      if (!opts?.preview) record(edits);
    },
    [post, record],
  );

  /** The frame's text edited in place: a step, or (blocked) put back. */
  const onTextEdited = useCallback(
    (m: { selector: string; page: string; src?: string; text: string }) => {
      const edit: PendingEdit = { ...(m.src ? { src: m.src } : {}), writable: writable(m.src), selector: m.selector, page: m.page, kind: 'text', prop: 'text', value: m.text, section: 'text' };
      if (live.current.blocked) {
        for (const msg of undoMessages(useArtifactDrafts.getState().design[meta.id]?.steps ?? [], { edits: [edit] })) post(msg);
        toast(live.current.blocked, 'info');
        return;
      }
      record([edit]);
    },
    [meta.id, post, record],
  );

  /**
   * A Layers panel change of the structure: one step, shown live when main can write it (the element
   * and every element it names have an HTML source); else a request for the agent. Returns the edit,
   * or null when nothing can be edited now.
   */
  const onStructure = useCallback(
    (target: StructureTarget, make: (newId: string) => StructureOp, refs: ReadonlyArray<string | undefined>, detail?: string): PendingEdit | null => {
      if (live.current.blocked) {
        toast(live.current.blocked, 'info');
        return null;
      }
      const d = useArtifactDrafts.getState().design[meta.id];
      const structure = make(nextNewId([...(d?.steps ?? []), ...(d?.redo ?? [])]));
      const edit: PendingEdit = {
        ...(target.src ? { src: target.src } : {}),
        writable: refs.every((r) => writable(r)),
        selector: target.selector,
        page: target.page,
        kind: 'structure',
        prop: structure.op,
        value: '',
        section: 'layers',
        structure,
        ...(detail ? { detail } : {}),
      };
      const m = edit.writable ? structureMessage(edit) : null;
      if (m) post(m);
      record([edit]);
      return edit;
    },
    [meta.id, post, record],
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
    useArtifactDrafts.getState().setDesign(meta.id, null);
    if (reloadNow) live.current.reload!();
    trackDesignEdit('discarded', sectionCounts(all));
  }, [meta.id, post]);

  const ask = useCallback(async () => {
    const d = useArtifactDrafts.getState().design[meta.id];
    const edits = d ? splitEdits(d.steps).ask : [];
    if (!edits.length || asking) return;
    const text = askMessage(edits, meta.entry);
    setAsking(true);
    try {
      const { selected } = artifactAgentOf(Object.values(useAgents.getState().byId), meta.id, useArtifactFeedback.getState().conversation[meta.id]);
      if (selected) await oide.invoke('agents.send', { agentId: selected.id, message: { kind: 'text', text } });
      else {
        const summary = await oide.invoke('artifacts.startAgent', { id: meta.id, text });
        useAgents.getState().applySummary(summary);
        useArtifactFeedback.getState().selectConversation(meta.id, summary.id);
      }
      keepDesignEdits(meta.id, (e) => e.writable);
      useArtifactFeedback.getState().setPanelOpen(true);
      trackDesignEdit('via_agent', sectionCounts(edits));
      toast(edits.length === 1 ? 'Asked the agent to make the change.' : `Asked the agent to make ${edits.length} changes.`, 'success');
    } catch (err) {
      toast(`Couldn't ask the agent: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setAsking(false);
    }
  }, [meta.id, meta.entry, asking]);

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

  const askReason = !selection
    ? undefined
    : map === 'too-large'
      ? 'This page is too large for direct edits (over 2 MB), so changes here go to the agent as a request.'
      : selection.src && !isWritableSrc(selection.src)
        ? 'React designs are changed by their agent: changes here go to it as a request.'
        : !selection.src || map !== 'on'
          ? "This element is not written in the page's HTML (a script makes it), so changes here go to the agent as a request."
          : undefined;

  const edit: DesignPanelEdit = {
    ...(blocked ? { blocked } : {}),
    ...(askReason ? { askReason } : {}),
    onStyle,
    fonts,
    swatches,
    pending: { save: split.save.length, ask: split.ask.length, canUndo: !!draft?.steps.length, canRedo: !!draft?.redo.length, saving, asking },
    onUndo: undo,
    onRedo: redo,
    onDiscard: discard,
    onSave: () => onSave?.(),
    onAsk: () => void ask(),
  };
  return { edit, onTextEdited, onPickerReady, onKeyDown, onStructure, undo, redo, ask, pending: split.save.length + split.ask.length, asking };
}
