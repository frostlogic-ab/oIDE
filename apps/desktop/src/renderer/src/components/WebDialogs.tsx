import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import type { WebBrowseResult, WebDialogAnswer, WebDialogRequest } from '@oide/protocol';
import { Button, Dialog, Icon, TextField, cn } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../lib/bridge';
import { usePhone, useTouch } from '../lib/phone';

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

/**
 * On a phone or by touch, whether the text above `end` was still not read to its end: a small window shows only its
 * start, and nothing else says that a question goes on. Once read it stays read. With a mouse it is never unread.
 */
function useUnread(end: RefObject<HTMLElement | null>): boolean {
  const phone = usePhone();
  const touch = useTouch();
  const small = phone || touch;
  const [read, setRead] = useState(false);
  useEffect(() => {
    const el = end.current;
    if (!small || read || !el || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setRead(true));
    seen.observe(el);
    return () => seen.disconnect();
  }, [end, small, read]);
  return small && !read && typeof IntersectionObserver !== 'undefined';
}

function ConfirmDialog({ request, answer }: DialogBodyProps) {
  const { busy, error, run } = useAnswer(answer);
  const cancel = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const unread = useUnread(end);
  /** One window of text further, with a line of the last one kept. */
  const readOn = () => {
    const box = text.current?.parentElement;
    box?.scrollBy({ top: box.clientHeight - 40, behavior: 'smooth' });
  };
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
          <Button
            variant={request.danger ? 'danger' : 'primary'}
            disabled={busy || unread}
            title={unread ? 'Read the question to its end first' : undefined}
            onClick={() => void run({ kind: 'confirm', ok: true })}
          >
            {request.confirmLabel ?? 'OK'}
          </Button>
        </>
      }
    >
      {/* `contents`: the lines stay direct children of the dialog's scrolling body. On a phone that is the one thing that scrolls. */}
      <div ref={text} className="contents">
        {request.message && <p className="text-[13px] text-ink whitespace-pre-wrap break-words">{request.message}</p>}
        {request.detail && (
          <p className="mt-2 text-[12px] phone:text-[13px] text-ink-3 phone:text-ink-2 whitespace-pre-wrap break-words max-h-[50vh] overflow-auto phone:max-h-none phone:overflow-visible touch:max-h-none touch:overflow-visible phone:wrap-anywhere">
            {request.detail}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-bad">
          {error}
        </p>
      )}
      <div ref={end} aria-hidden="true" className="hidden phone:block touch:block h-px -mt-3.5 shrink-0" />
      {unread && (
        <div className="sticky bottom-0 h-0 shrink-0 -mt-3.5">
          <button
            type="button"
            onClick={readOn}
            className="absolute bottom-0 left-1/2 -translate-x-1/2 min-h-11 px-4 flex items-center gap-1.5 rounded-full border border-line-3 bg-raised text-ink text-[12.5px] whitespace-nowrap shadow-dialog"
          >
            <Icon name="arrow-down" size={14} />
            Read on
          </button>
        </div>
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
      // On a phone always the whole window: the rows and the buttons stay in place from folder to folder.
      className="phone:h-full"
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
      <div className="phone:flex phone:flex-col phone:h-full phone:box-border phone:px-5 phone:py-2.5">
      <form className="flex gap-2 items-center shrink-0" onSubmit={go}>
        <Button
          variant="ghost"
          size={36}
          icon="arrow-up"
          aria-label="Up one folder"
          disabled={!listing?.parent}
          onClick={() => listing?.parent && void load(listing.parent)}
        />
        <div className="flex-1 min-w-0">
          <TextField label="Path" hideLabel value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoCapitalize="none" autoCorrect="off" enterKeyHint="go" mono size={36} />
        </div>
        <Button type="submit" size={36} variant="secondary">
          Go
        </Button>
      </form>
      {/* The field shows only a part of a long path; on a phone the whole one stands under it. */}
      {listing && (
        <p data-testid="picker-path" className="hidden phone:block m-0 mt-2 shrink-0 font-mono text-[12px] leading-[1.4] text-ink-2 wrap-anywhere max-h-[calc(var(--app-height)*0.2)] overflow-y-auto">
          {listing.path}
        </p>
      )}
      {(loadError || error) && (
        <p role="alert" className="mt-2 text-[12px] text-bad shrink-0">
          {loadError ?? error}
        </p>
      )}
      {/* A new list for each folder, so it starts at its top. */}
      <ul
        key={listing?.path}
        aria-label="Folder contents"
        className="mt-3 phone:mt-2 h-[46vh] phone:h-auto phone:flex-1 phone:min-h-24 overflow-auto rounded-md border border-line-2 bg-ground"
      >
        {entries.length === 0 && <li className="px-3 py-2 text-[12px] text-ink-4">{listing ? 'Nothing here.' : loadError ? 'Type a folder path above and press Go.' : 'Loading…'}</li>}
        {entries.map((e) => {
          const path = listing ? joinPath(listing.path, e.name) : e.name;
          const selected = picked.includes(path);
          return (
            <li key={e.name}>
              <button
                type="button"
                aria-pressed={e.dir ? undefined : selected}
                className={cn('w-full flex items-center gap-2 px-3 py-1.5 touch:min-h-11 text-left text-[12.5px] phone:text-[13px] font-mono hover:bg-raised', selected && 'bg-selected text-ink', !selected && 'text-ink-2')}
                onClick={() => (e.dir ? void load(path) : toggle(path))}
              >
                <Icon name={e.dir ? 'folder' : 'file'} size={14} className="shrink-0" />
                <span className="truncate phone:whitespace-normal phone:wrap-anywhere" title={e.name}>
                  {e.name}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {listing?.truncated && <p className="mt-1 text-[11px] text-ink-4 shrink-0">Only the first entries are shown. Type a path to go further.</p>}
      </div>
    </Dialog>
  );
}
