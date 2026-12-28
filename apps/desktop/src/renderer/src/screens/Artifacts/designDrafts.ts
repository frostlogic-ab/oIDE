/**
 * What happens to the Design panel's pending edits beyond one preview (screen-artifacts.md › Design
 * panel): kept in draftStore.ts, they are saved, discarded or sent from the panel, the header's Save
 * and the read-only Code notice alike.
 * - `discardDesignDrafts`: field edits and / or variable edits go, with a toast whose Undo discard
 *   brings them back (the preview loads its page again and plays them: `restores`).
 * - `saveVariableEdits`: the Styles tab's variable edits as one version, read fresh from the design's
 *   files (so the header's Save writes them with Select off too).
 * - `sendToArtifactAgent` / `queueForAgent`: a request the person read and may have edited, sent to
 *   the artifact's agent (a new one when it has none) or added to the Feedback tray.
 */
import type { ArtifactMeta } from '@oide/protocol';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { trackDesignEdit, trackDesignStyles } from '../../lib/telemetry';
import { useAgents } from '../../stores/agents';
import { toast } from '../../stores/ui';
import { effectiveEdits, sectionCounts } from './designEdits';
import { useArtifactDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';
import { applyVariableEdits, artifactAgentOf, isStyleSourcePath, scanDesignStyles, validVariableValue, type StyleFile } from './model';

/** How long the Undo discard toast stays. */
export const UNDO_DISCARD_MS = 12_000;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Discard an artifact's Design panel edits (`design`: field, Layers and Insert edits, requests for the
 * agent too; `vars`: variable edits), with a toast to Undo discard. The caller puts the frame back.
 * Returns whether anything was discarded.
 */
export function discardDesignDrafts(id: string, what: { design?: boolean; vars?: boolean }): boolean {
  const store = useArtifactDrafts.getState();
  const design = what.design ? (store.design[id] ?? null) : null;
  const vars = what.vars ? (store.designVars[id] ?? null) : null;
  const edits = design ? effectiveEdits(design.steps) : [];
  const nVars = vars ? Object.keys(vars.edits).length : 0;
  if (!edits.length && !nVars) {
    if (design) store.setDesign(id, null);
    return false;
  }
  if (design) store.setDesign(id, null);
  if (vars) store.setDesignVars(id, null);
  if (edits.length) trackDesignEdit('discarded', sectionCounts(edits));
  const parts = [edits.length ? plural(edits.length, 'change') : '', nVars ? plural(nVars, 'variable change') : ''].filter(Boolean);
  toast(`Discarded ${parts.join(' and ')}.`, 'info', {
    duration: UNDO_DISCARD_MS,
    action: {
      label: 'Undo discard',
      run: () => {
        const now = useArtifactDrafts.getState();
        if (design && edits.length) {
          const cur = now.design[id];
          // Edits made since on another version cannot be put after them. (Brought back on a version
          // saved over since, they wait on the Viewer's conflict banner: Keep mine or Use theirs.)
          if (cur && cur.steps.length && cur.baseVersion !== design.baseVersion) {
            toast("Couldn't bring the changes back: you made other changes on a newer version since. Save or discard those first.", 'warning');
            return;
          }
          // Edits made since come after the ones brought back.
          now.setDesign(id, { baseVersion: design.baseVersion, steps: [...design.steps, ...(cur?.steps ?? [])], redo: [] });
          trackDesignEdit('restored', sectionCounts(edits));
        }
        if (vars && nVars) now.setDesignVars(id, { baseVersion: vars.baseVersion, edits: { ...vars.edits, ...(now.designVars[id]?.edits ?? {}) } });
        now.bumpRestore(id);
      },
    },
  });
  return true;
}

/** At most this many files are read, each at most this big (a design, not a code base). */
const MAX_FILES = 60;
const MAX_FILE_BYTES = 512 * 1024;

/** The current version's pages, stylesheets and components; the entry's text when main cannot list them. */
export async function readStyleFiles(id: string, entry: string, entryContent: string): Promise<StyleFile[]> {
  try {
    const list = await oide.invoke('artifacts.files', { id });
    const wanted = list.filter((f) => f.text && f.size <= MAX_FILE_BYTES && isStyleSourcePath(f.path)).slice(0, MAX_FILES);
    const read = await Promise.all(
      wanted.map(async (f) => {
        const c = await oide.invoke('artifacts.readFile', { id, path: f.path });
        return c.encoding === 'utf8' ? { path: f.path, text: c.data } : null;
      }),
    );
    const ok = read.filter((f): f is StyleFile => !!f);
    if (ok.length) return ok;
  } catch {
    // Listing or reading failed: the entry the preview shows is still known.
  }
  return [{ path: entry, text: entryContent }];
}

export type VariableSave = { status: 'none' } | { status: 'unchanged' } | { status: 'saved'; meta: ArtifactMeta; notWritten: string[] } | { status: 'error'; error: string };

const names_ = (list: readonly string[]) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? ''));

/**
 * Save the variable edits of an artifact as one version on its current version (every file that
 * declares a variable changes). Only the variables the files now hold with the typed value leave the
 * pending edits: one that could not be written (a newer version no longer declares it) stays, and a
 * toast says so; the Styles tab shows it with Ask the agent.
 */
export async function saveVariableEdits(meta: Pick<ArtifactMeta, 'id' | 'title'>): Promise<VariableSave> {
  const d = useArtifactDrafts.getState().designVars[meta.id];
  const edits = d?.edits ?? {};
  const names = Object.keys(edits);
  if (!names.length) return { status: 'none' };
  const bad = names.filter((n) => validVariableValue(edits[n]!) !== null);
  if (bad.length) return { status: 'error', error: `Fix the value of ${bad.join(', ')} first.` };
  try {
    const detail = await oide.invoke('artifacts.get', { id: meta.id });
    const files = await readStyleFiles(meta.id, detail.meta.entry, detail.content);
    const holds = (fs: readonly StyleFile[]) => {
      const vars = scanDesignStyles(fs).vars;
      return (n: string) => vars.find((v) => v.name === n)?.value === edits[n]!.trim();
    };
    // Already the value typed (nothing to write), written now, or not written (never dropped).
    const already = names.filter(holds(files));
    const changed = applyVariableEdits(files, edits);
    const after = holds(files.map((f) => changed.find((c) => c.path === f.path) ?? f));
    const written = names.filter((n) => !already.includes(n) && after(n));
    const notWritten = names.filter((n) => !already.includes(n) && !written.includes(n));
    const clear = (done: readonly string[]) => {
      // Only these: a value typed meanwhile, or one not written, stays.
      const cur = useArtifactDrafts.getState().designVars[meta.id];
      if (!cur) return;
      const left = Object.fromEntries(Object.entries(cur.edits).filter(([n, v]) => !(done.includes(n) && edits[n] === v)));
      useArtifactDrafts.getState().setDesignVars(meta.id, { baseVersion: cur.baseVersion, edits: left });
    };
    const stays = (list: readonly string[]) =>
      `${list.length === 1 ? 'It stays' : 'They stay'} in the Styles tab (the Design panel with nothing selected), where Ask the agent can make ${list.length === 1 ? 'it' : 'them'}.`;
    if (!written.length) {
      clear(already);
      if (!notWritten.length) return { status: 'unchanged' };
      // Never drop an edit silently: it stays pending and in the preview.
      return { status: 'error', error: `Couldn't find where to write ${names_(notWritten)} in the files of v${detail.meta.version}, so nothing was saved. ${stays(notWritten)}` };
    }
    const note = written.length === 1 ? `Changed ${written[0]}` : `Changed ${written.length} variables`;
    const next = await oide.invoke('artifacts.writeFiles', { id: meta.id, files: changed.map((f) => ({ path: f.path, encoding: 'utf8' as const, data: f.text })), note, baseVersion: detail.meta.version });
    clear([...already, ...written]);
    trackDesignStyles('edit_var');
    toast(`Saved ${meta.title} as v${next.version}`, 'success');
    if (notWritten.length) toast(`Couldn't write ${names_(notWritten)}: no file of v${detail.meta.version} declares ${notWritten.length === 1 ? 'it' : 'them'} where Save can write. ${stays(notWritten)}`, 'warning');
    return { status: 'saved', meta: next, notWritten };
  } catch (err) {
    return { status: 'error', error: ipcErrorCode(err) === 'conflict' ? 'Someone saved a newer version meanwhile. Try once more.' : ipcErrorMessage(err) };
  }
}

/** Where a request for the artifact's agent goes: its selected conversation, or a new agent. */
export function artifactAgentTarget(artifactId: string): { id: string; title: string } | null {
  const { selected } = artifactAgentOf(Object.values(useAgents.getState().byId), artifactId, useArtifactFeedback.getState().conversation[artifactId]);
  return selected ? { id: selected.id, title: selected.title } : null;
}

/** Send a request to the artifact's agent (a new one when it has none) and show the Agent panel. */
export async function sendToArtifactAgent(artifactId: string, text: string): Promise<void> {
  const target = artifactAgentTarget(artifactId);
  if (target) await oide.invoke('agents.send', { agentId: target.id, message: { kind: 'text', text } });
  else {
    const summary = await oide.invoke('artifacts.startAgent', { id: artifactId, text });
    useAgents.getState().applySummary(summary);
    useArtifactFeedback.getState().selectConversation(artifactId, summary.id);
  }
  useArtifactFeedback.getState().setPanelOpen(artifactId, true);
}

/** Add a request to the Feedback tray (sent from the Agent panel with the other comments). Returns whether it was added. */
export function queueForAgent(artifactId: string, page: string, text: string): boolean {
  const pin = useArtifactFeedback.getState().add(artifactId, { page, text: '', comment: text });
  if (!pin) return false;
  useArtifactFeedback.getState().setPanelOpen(artifactId, true);
  return true;
}
