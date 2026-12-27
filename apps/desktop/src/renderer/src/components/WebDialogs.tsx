import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { WebBrowseResult, WebDialogAnswer, WebDialogRequest } from '@oide/protocol';
import { Button, Dialog, Icon, TextField, cn } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../lib/bridge';

/**
 * Web mode only (ADR 0025): the dialogs the server cannot show natively. Main sends `web.dialog`
 * (a confirmation, "Trust this project?", or a folder/file picker) and waits for `web.dialogAnswer`;
 * closing a dialog is always Cancel. Pickers browse the server's folders through `web.browse`.
 * Rendered by App only when the web bridge is active.
 */
export function WebDialogs() {
  const [queue, setQueue] = useState<WebDialogRequest[]>([]);

  useEffect(() => {
    const offOpen = oide.on('web.dialog', (d) => setQueue((q) => (q.some((x) => x.id === d.id) ? q : [...q, d])));
    const offClosed = oide.on('web.dialogClosed', ({ id }) => setQueue((q) => q.filter((x) => x.id !== id)));
    return () => {
      offOpen();
      offClosed();
    };
  }, []);

  const current = queue[0];
  const answer = useCallback(async (answer: WebDialogAnswer) => {
    if (!current) return;
    const drop = () => setQueue((q) => q.filter((x) => x.id !== current.id));
    try {
      await oide.invoke('web.dialogAnswer', { id: current.id, answer });
    } catch (err) {
      // Already answered elsewhere or timed out (e.g. while this tab was offline): nothing to wait for.
      if (ipcErrorCode(err) === 'not_found') drop();
      throw err;
    }
    drop();
  }, [current]);

  if (!current) return null;
  // Marked: answering one is not the person taking the window over from a drive (lib/drive.ts).
  return (
    <div data-server-dialog="" className="contents">
      {current.kind === 'confirm' ? <ConfirmDialog key={current.id} request={current} answer={answer} /> : <PickerDialog key={current.id} request={current} answer={answer} />}
    </div>
  );
}

interface DialogBodyProps {
  request: WebDialogRequest;
  answer: (a: WebDialogAnswer) => Promise<void>;
}

function useAnswer(answer: DialogBodyProps['answer']) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (a: WebDialogAnswer) => {
    setBusy(true);
    setError(null);
    try {
      await answer(a);
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function ConfirmDialog({ request, answer }: DialogBodyProps) {
  const { busy, error, run } = useAnswer(answer);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      onClose={() => void run({ kind: 'cancel' })}
      title={request.title}
      width={520}
      initialFocus={cancel}
      dismissOnScrim={false}
      footer={
        <>
          <Button ref={cancel} variant="secondary" disabled={busy} onClick={() => void run({ kind: 'cancel' })}>
            Cancel
          </Button>
          <Button variant={request.danger ? 'danger' : 'primary'} disabled={busy} onClick={() => void run({ kind: 'confirm', ok: true })}>
            {request.confirmLabel ?? 'OK'}
          </Button>
        </>
      }
    >
      {request.message && <p className="text-[13px] text-ink whitespace-pre-wrap break-words">{request.message}</p>}
      {request.detail && <p className="mt-2 text-[12px] text-ink-3 whitespace-pre-wrap break-words max-h-[50vh] overflow-auto">{request.detail}</p>}
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-bad">
          {error}
        </p>
      )}
    </Dialog>
  );
}

/** True when `name` matches the picker's filters (none, or a `*` filter, match everything). */
export function matchesFilters(name: string, filters: WebDialogRequest['filters']): boolean {
  const exts = (filters ?? []).flatMap((f) => f.extensions.map((e) => e.toLowerCase().replace(/^\./, '')));
  if (!exts.length || exts.includes('*')) return true;
  const lower = name.toLowerCase();
  return exts.some((e) => lower.endsWith(`.${e}`));
}

function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

function PickerDialog({ request, answer }: DialogBodyProps) {
  const { busy, error, run } = useAnswer(answer);
  const [listing, setListing] = useState<WebBrowseResult | null>(null);
  const [typed, setTyped] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const folder = request.kind === 'pickFolder';
  const multi = request.kind === 'pickFiles';

  const load = useCallback(async (path?: string) => {
    setLoadError(null);
    try {
      const r = await oide.invoke('web.browse', path ? { path } : {});
      setListing(r);
      setTyped(r.path);
      setPicked([]);
    } catch (err) {
      setLoadError(ipcErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load(request.startPath);
  }, [load, request.startPath]);

  const go = (e: FormEvent) => {
    e.preventDefault();
    void load(typed);
  };

  const toggle = (path: string) => setPicked((p) => (multi ? (p.includes(path) ? p.filter((x) => x !== path) : [...p, path]) : p[0] === path ? [] : [path]));
  const choose = () => {
    if (folder) return listing ? run({ kind: 'paths', paths: [listing.path] }) : undefined;
    return picked.length ? run({ kind: 'paths', paths: picked }) : undefined;
  };

  const entries = (listing?.entries ?? []).filter((e) => e.dir || (!folder && matchesFilters(e.name, request.filters)));
  const chooseBlocked = busy ? undefined : folder ? (listing ? undefined : 'Open a folder first') : picked.length === 0 ? (multi ? 'Pick one or more files in the list' : 'Pick a file in the list') : undefined;
  const chooseLabel = folder ? 'Select this folder' : multi ? `Choose ${picked.length || ''} file${picked.length === 1 ? '' : 's'}`.replace('  ', ' ') : 'Choose file';

  return (
    <Dialog
      open
      onClose={() => void run({ kind: 'cancel' })}
      title={request.title}
      description="Folders and files on the oIDE server."
      width={640}
      position="top"
      dismissOnScrim={false}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => void run({ kind: 'cancel' })}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || (folder ? !listing : picked.length === 0)} title={chooseBlocked} onClick={() => void choose()}>
            {chooseLabel}
          </Button>
        </>
      }
    >
      <form className="flex gap-2 items-center" onSubmit={go}>
        <Button
          variant="ghost"
          size={36}
          icon="arrow-up"
          aria-label="Up one folder"
          disabled={!listing?.parent}
          onClick={() => listing?.parent && void load(listing.parent)}
        />
        <div className="flex-1 min-w-0">
          <TextField label="Path" hideLabel value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} mono size={36} />
        </div>
        <Button type="submit" size={36} variant="secondary">
          Go
        </Button>
      </form>
      {(loadError || error) && (
        <p role="alert" className="mt-2 text-[12px] text-bad">
          {loadError ?? error}
        </p>
      )}
      <ul aria-label="Folder contents" className="mt-3 h-[46vh] overflow-auto rounded-md border border-line-2 bg-ground">
        {entries.length === 0 && <li className="px-3 py-2 text-[12px] text-ink-4">{listing ? 'Nothing here.' : loadError ? 'Type a folder path above and press Go.' : 'Loading…'}</li>}
        {entries.map((e) => {
          const path = listing ? joinPath(listing.path, e.name) : e.name;
          const selected = picked.includes(path);
          return (
            <li key={e.name}>
              <button
                type="button"
                aria-pressed={e.dir ? undefined : selected}
                className={cn('w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12.5px] font-mono hover:bg-raised', selected && 'bg-selected text-ink', !selected && 'text-ink-2')}
                onClick={() => (e.dir ? void load(path) : toggle(path))}
              >
                <Icon name={e.dir ? 'folder' : 'file'} size={14} />
                <span className="truncate" title={e.name}>
                  {e.name}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {listing?.truncated && <p className="mt-1 text-[11px] text-ink-4">Only the first entries are shown. Type a path to go further.</p>}
    </Dialog>
  );
}
