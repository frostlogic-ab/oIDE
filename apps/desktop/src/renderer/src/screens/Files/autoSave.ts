/**
 * Writing the Files editor's models to disk: Ctrl/Cmd+S and Save, and Auto save (Settings › Editor ›
 * Auto save, on by default), which writes an edited file `AUTO_SAVE_DELAY_MS` after the last edit
 * and before its tab closes. No Monaco here (the editor chunk passes its models in), so it is tested
 * on its own (`autoSave.test.ts`).
 */
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { autoSaveOn, useFiles } from './filesStore';

/** Auto save writes this long after the last edit. */
export const AUTO_SAVE_DELAY_MS = 1000;

/** What saving needs of a Monaco text model. */
export interface SaveModel {
  getAlternativeVersionId(): number;
  getValue(): string;
  isDisposed(): boolean;
}

/** The save state of one open tab's model. */
export interface SaveState {
  model: SaveModel;
  /** The model version last written (or read): the tab is dirty while the model is at another one. */
  saved: number;
  /**
   * The file's text as this tab last read or wrote it. An auto save first checks the file still
   * holds it: a file changed on disk since (an agent, Replace, Source Control) is never overwritten
   * unasked, and neither is one renamed, moved or deleted under the tab.
   */
  base: string;
  readOnly: boolean;
  /** Auto save: the pending write, a moment after the last edit. */
  timer?: ReturnType<typeof setTimeout>;
  /** The writes queued or in flight, one after the other (a later write never lands before an earlier one). */
  writing?: Promise<boolean>;
  /** How many writes are queued or in flight (the status bar shows "Saving…"). */
  pending?: number;
  /** The last auto save failed or was stopped (toasted once, until a write works again): Save shows again. */
  autoSaveFailed?: boolean;
  /** Discard changes is reading the file again: nothing is auto-saved meanwhile. */
  reloading?: boolean;
  /** Renames, moves, deletes or Discard changes of this file running: nothing is written meanwhile. */
  held?: number;
}

export const isDirty = (e: SaveState): boolean => e.model.getAlternativeVersionId() !== e.saved;

/** Drops an entry's pending auto save (the write itself, if it already started, still runs). */
export function cancelAutoSave(e: SaveState): void {
  clearTimeout(e.timer);
  e.timer = undefined;
}

export interface Saver<E extends SaveState> {
  /**
   * Writes an entry's model to its file, after any write already queued for it. `auto`: an auto
   * save, silent unless it fails (then toasted once, until a write works again), skipped when there
   * is nothing to write by the time it runs, and stopped when the file changed on disk. Resolves
   * whether the file now holds what the model held. `report`: a failed write is passed here instead
   * of toasted (the unsaved changes dialog shows it).
   */
  write(e: E, auto: boolean, report?: (message: string) => void): Promise<boolean>;
  /** (Re)starts the entry's auto save timer after an edit, when the setting is on and there is something to write. */
  schedule(e: E): void;
  /** Holds the auto saves of files at or under `paths` (see filesStore `setPendingSavesHolder`); resolves to the release. */
  hold(root: string, paths: readonly string[]): Promise<() => void>;
  /** Tabs about to close: writes their pending auto saves now (and waits for writes in flight). */
  flush(ids: readonly string[]): Promise<void>;
  /**
   * Save in the unsaved changes dialog: writes these tabs now, as Ctrl/Cmd+S does. Resolves to the
   * tabs that could not be written, with why (none: every listed file now holds its tab's text).
   */
  save(ids: readonly string[]): Promise<Map<string, string>>;
  /** Called when a write starts or ends for a tab (the status bar's "Saving…"). */
  onWriteState: (tabId: string) => void;
}

/** A saver over the editor's `entries` (tab id `root::path` → state; a rename or a move re-keys them). */
export function createSaver<E extends SaveState>(entries: Map<string, E>): Saver<E> {
  const idOf = (e: E): string | undefined => {
    for (const [id, x] of entries) if (x === e) return id;
    return undefined;
  };

  const saver: Saver<E> = {
    onWriteState: () => {},
    write(e, auto, report) {
      e.pending = (e.pending ?? 0) + 1;
      const run = async (): Promise<boolean> => {
        const id = idOf(e);
        if (!id || e.model.isDisposed() || e.readOnly || e.held) return false;
        if (auto && (e.reloading || e.held || !isDirty(e))) return !isDirty(e);
        const at = id.indexOf('::');
        const root = id.slice(0, at);
        const path = id.slice(at + 2);
        saver.onWriteState(id);
        try {
          if (auto) {
            let readError: unknown;
            const disk = await oide.invoke('files.read', { root, path }).catch((err: unknown) => {
              readError = err;
              return null;
            });
            if (idOf(e) !== id || e.model.isDisposed() || e.reloading || e.held) return false;
            if (!disk || disk.binary || disk.content !== e.base) {
              const why = disk
                ? 'changed on disk since you opened it'
                : ipcErrorCode(readError) === 'not_found'
                  ? 'is no longer on disk (renamed, moved or deleted)'
                  : `could not be read (${ipcErrorMessage(readError)})`;
              if (!e.autoSaveFailed) toast(`${path} ${why}, so auto save stopped for it. Save writes your version.`, 'warning');
              e.autoSaveFailed = true;
              return false;
            }
          }
          const version = e.model.getAlternativeVersionId();
          const content = e.model.getValue();
          const savedBefore = e.saved;
          await oide.invoke('files.write', { root, path, content });
          if (e.model.isDisposed()) return true;
          // Discard changes may have reloaded the model meanwhile: its state is the newer one.
          if (e.saved === savedBefore) {
            e.saved = version;
            e.base = content;
          }
          e.autoSaveFailed = false;
          const now = idOf(e);
          if (now) useFiles.getState().setDirty(now, isDirty(e));
          return true;
        } catch (err) {
          if (report && !auto) report(ipcErrorMessage(err));
          else if (!auto || !e.autoSaveFailed) toast(`Couldn't save ${path}: ${ipcErrorMessage(err)}`, 'error');
          if (auto) e.autoSaveFailed = true;
          return false;
        }
      };
      const next = (e.writing ?? Promise.resolve(true)).then(run, run).finally(() => {
        e.pending = Math.max(0, (e.pending ?? 1) - 1);
        const now = idOf(e);
        if (now) saver.onWriteState(now);
      });
      e.writing = next;
      return next;
    },
    schedule(e) {
      cancelAutoSave(e);
      if (!autoSaveOn() || e.readOnly || e.reloading || e.held || e.model.isDisposed() || !isDirty(e)) return;
      e.timer = setTimeout(() => {
        e.timer = undefined;
        if (autoSaveOn()) void saver.write(e, true);
      }, AUTO_SAVE_DELAY_MS);
    },
    async hold(root, paths) {
      const under = (p: string) => paths.some((q) => p === q || p.startsWith(`${q}/`));
      const list = [...entries].filter(([id]) => id.slice(0, id.indexOf('::')) === root && under(id.slice(id.indexOf('::') + 2))).map(([, e]) => e);
      for (const e of list) {
        cancelAutoSave(e);
        e.held = (e.held ?? 0) + 1;
      }
      await Promise.all(list.map((e) => e.writing));
      return () => {
        for (const e of list) {
          e.held = Math.max(0, (e.held ?? 1) - 1);
          saver.schedule(e);
        }
      };
    },
    async flush(ids) {
      if (!autoSaveOn()) return;
      const list = ids.map((id) => entries.get(id)).filter((e): e is E => e !== undefined && !e.readOnly && !e.reloading && !e.held);
      await Promise.all(
        list.map((e) => {
          cancelAutoSave(e);
          return isDirty(e) ? saver.write(e, true) : (e.writing ?? Promise.resolve(true));
        }),
      );
    },
    async save(ids) {
      const failed = new Map<string, string>();
      await Promise.all(
        ids.map(async (id) => {
          const e = entries.get(id);
          // No model (the editor never loaded it): no edits to write.
          if (!e || e.model.isDisposed()) return;
          if (e.readOnly) return void failed.set(id, 'the file is read-only');
          cancelAutoSave(e);
          const ok = await saver.write(e, false, (message) => failed.set(id, message));
          // Skipped, not failed: a rename, move, delete or Discard changes of it is running.
          if (!ok && !failed.has(id)) failed.set(id, 'it is being renamed, moved or deleted; try again in a moment');
        }),
      );
      return failed;
    },
  };
  return saver;
}
