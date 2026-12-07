/**
 * Closing Files tabs that still hold unsaved changes (Auto save off, or its write failed): Save
 * writes every listed file and closes, Don't save closes without writing, Cancel keeps them open.
 * Wiki: screen-files.md (Closing tabs with unsaved changes).
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog } from '@oide/ui';

/** A tab with unsaved changes, as the dialog lists it. */
export interface UnsavedFile {
  /** The tab id (`root::path`). */
  id: string;
  /** Project-relative path. */
  path: string;
  /** Project (and checkout) when the listed files come from more than one place. */
  context?: string;
}

/** `saved`: every listed file was written. */
export type UnsavedChoice = 'saved' | 'discard' | 'cancel';

/** At most this many files are named; the rest are counted ("and 3 more"). */
export const UNSAVED_LIST_MAX = 8;

export interface UnsavedChangesDialogProps {
  /** Open while set. */
  files: readonly UnsavedFile[] | undefined;
  /** Writes these tabs; resolves to the ones that could not be written, with why. */
  onSave: (ids: readonly string[]) => Promise<Map<string, string>>;
  onChoice: (choice: UnsavedChoice) => void;
}

export function UnsavedChangesDialog({ files, onSave, onChoice }: UnsavedChangesDialogProps) {
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const saveRef = useRef<HTMLButtonElement>(null);
  // A Save still writing when the person cancels must not answer a second time.
  const asked = useRef(files);
  asked.current = files;
  useEffect(() => {
    setSaving(false);
    setErrors(new Map());
  }, [files]);

  const list = files ?? [];
  const shown = list.slice(0, UNSAVED_LIST_MAX);
  const more = list.length - shown.length;
  // Failed files are named even beyond the first eight, so every error is visible.
  const failedHidden = list.slice(UNSAVED_LIST_MAX).filter((f) => errors.has(f.id));

  const save = async () => {
    const at = files;
    setSaving(true);
    setErrors(new Map());
    const failed = await onSave(list.map((f) => f.id)).catch((err: unknown) => new Map(list.map((f) => [f.id, err instanceof Error ? err.message : String(err)])));
    if (asked.current !== at) return;
    setSaving(false);
    if (failed.size === 0) onChoice('saved');
    else setErrors(failed);
  };

  const row = (f: UnsavedFile) => {
    const error = errors.get(f.id);
    return (
      <li key={f.id} className="min-w-0">
        <span className="font-mono text-[12px] text-ink wrap-anywhere">{f.path}</span>
        {f.context && <span className="ml-1.5 text-[11px] text-ink-3">{f.context}</span>}
        {error && <div className="text-[12px] text-bad wrap-anywhere">Couldn't save: {error}</div>}
      </li>
    );
  };

  return (
    <Dialog
      open={!!files}
      onClose={() => onChoice('cancel')}
      title="Save changes before closing?"
      description={list.length === 1 ? 'This file has unsaved changes. They are lost if you close it without saving.' : `These ${list.length} files have unsaved changes. They are lost if you close them without saving.`}
      initialFocus={saveRef}
      footer={
        <>
          <Button size={32} variant="danger" className="mr-auto" disabled={saving} onClick={() => onChoice('discard')}>
            Don't save
          </Button>
          <Button size={32} variant="secondary" onClick={() => onChoice('cancel')}>
            Cancel
          </Button>
          <Button ref={saveRef} size={32} variant="primary" loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <ul aria-label="Unsaved files" className="m-0 p-0 list-none flex flex-col gap-1.5">
        {shown.map(row)}
        {failedHidden.map(row)}
        {more - failedHidden.length > 0 && <li className="text-[12px] text-ink-3">and {more - failedHidden.length} more</li>}
      </ul>
      {errors.size > 0 && (
        <p role="alert" className="m-0 text-[12.5px] text-bad">
          {errors.size === 1 ? 'A file could not be saved' : `${errors.size} files could not be saved`}, so nothing was closed. Save again, or Don't save to close
          without the changes.
        </p>
      )}
    </Dialog>
  );
}
