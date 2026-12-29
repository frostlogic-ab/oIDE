import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { VaultEntrySummary } from '@oide/protocol';
import { Button, Dialog, EmptyState, Icon, IconButton, SectionLabel, Spinner, Tabs, cn, tabPanelProps } from '@oide/ui';
import { ResizableAside } from '../../components/ResizableAside';
import { ipcErrorMessage } from '../../lib/bridge';
import { PANELS } from '../../lib/panels';
import { useRouter } from '../../stores/router';
import { toast } from '../../stores/ui';
import { lockVault, openVaultDialog } from '../../stores/vault';
import type { FormState } from './draft';
import { AccessTab } from './AccessTab';
import { EditForm } from './EditForm';
import { EntryActions, EntryDetails, type JustDone } from './EntryDetails';
import { RemoveDialog, ReplaceDialog, RevealDialog, type EntryDialogId } from './EntryDialogs';
import { EntryForm } from './EntryForm';
import { KINDS, StateText, VaultPage } from './parts';
import { sinceTime, usedText } from './time';
import { EntryLog, WholeLog } from './VaultLog';
import { accessText, useEntries, type VaultEntries } from './useEntries';
import { UsedByOide } from './UsedByOide';
import { useShown } from './useShown';
import { WaitingForYou } from './Waiting';

type Panel = { show: 'add' } | { show: 'entry'; id: string; done?: JustDone } | { show: 'edit'; id: string };

const TABS = 'vault';
const ENTRY_TABS = 'vault-entry';
const LOG_TAB = { id: 'log', label: 'Log' } as const;
type EntryTab = 'details' | 'access' | 'log';

/** The unlocked Vault: its entries, with one of them or a form in the panel beside them. */
export function Unlocked({ since, stateRef }: { since: number; stateRef: Ref<HTMLElement> }) {
  const data = useEntries();
  const [panel, setPanel] = useState<Panel>();
  const [view, setView] = useState<'entries' | 'log'>('entries');
  /** Of the entry in the panel. It stays while the person goes from entry to entry. */
  const [tab, setTab] = useState<EntryTab>('details');
  const form = useRef<FormState>({ dirty: false, busy: false });
  /** What the person asked for while the form was half filled: it happens once they say that it may go. */
  const [asked, setAsked] = useState<{ then: () => void }>();
  const listRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const entry = panel && panel.show !== 'add' ? data.entries?.find((e) => e.id === panel.id) : undefined;
  const editing = panel?.show === 'edit';
  /** What is asked about an entry, which may be gone by now. */
  const [dialog, setDialog] = useState<{ id: string; do: EntryDialogId }>();
  const asks = !editing && entry && dialog?.id === entry.id ? dialog.do : undefined;
  const closeDialog = () => setDialog(undefined);
  const shown = useShown(editing || tab !== 'details' ? undefined : entry);
  const access = data.access.filter((a) => a.entry === entry?.id);
  const finish = (changed: VaultEntrySummary, what: JustDone['what']) => {
    data.put(changed);
    setTab('details');
    setPanel({ show: 'entry', id: changed.id, done: { what } });
    closeDialog();
  };

  /** Does `then` unless that would lose what is in the form. */
  const leave = (then: () => void) => {
    if (panel?.show !== 'add' && !editing) return then();
    if (form.current.busy) return;
    if (form.current.dirty) setAsked({ then });
    else then();
  };
  const close = () => leave(() => setPanel(undefined));
  const lock = () => void lockVault().catch((err: unknown) => toast(`Could not lock the vault: ${ipcErrorMessage(err)}`, 'error'));
  // Opened to add an entry (`add` in the route), which a later visit is not.
  const add = useRouter((s) => s.route.screen === 'vault' && s.route.params.add === true);
  useEffect(() => {
    if (!add) return;
    useRouter.getState().replace('vault', {});
    if (panel?.show === 'add') return;
    leave(() => {
      setView('entries');
      setPanel({ show: 'add' });
    });
  });
  const onForm = useCallback((state: FormState) => void (form.current = state), []);

  // Closing the panel took the focus with it: back to what opened it. On a phone the sheet did that already.
  const last = useRef<Panel>(undefined);
  useEffect(() => {
    const was = last.current;
    last.current = panel;
    // Cancel in the form went with the form.
    if (was?.show === 'edit' && panel?.show === 'entry' && !panel.done) return editRef.current?.focus({ preventScroll: true });
    if (panel || !was || (document.activeElement && document.activeElement !== document.body)) return;
    const row = was.show !== 'add' && [...(listRef.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? [])].find((b) => b.dataset.entry === was.id);
    (row || listRef.current?.querySelector<HTMLElement>('[data-add-entry]'))?.focus({ preventScroll: true });
  }, [panel]);

  return (
    <>
      <VaultPage
        aside={
          panel?.show === 'add' ? (
            <SidePanel title="Add an entry" onClose={close}>
              <EntryForm
                onState={onForm}
                onCancel={close}
                onAdded={(added, made) => finish(added, made ? 'made' : 'added')}
              />
            </SidePanel>
          ) : (
            entry &&
            (editing ? (
              <SidePanel title={`Edit ${entry.name}`} onClose={close}>
                <EditForm key={entry.id} entry={entry} access={access} onState={onForm} onCancel={() => leave(() => setPanel({ show: 'entry', id: entry.id }))} onSaved={(saved) => finish(saved, 'saved')} />
              </SidePanel>
            ) : (
              <SidePanel title={entry.name} icon={KINDS[entry.kind].icon} onClose={close}>
                <div className="shrink-0 px-3 pt-1 border-b border-line">
                  <Tabs<EntryTab>
                    tabs={[
                      { id: 'details', label: 'Details' },
                      { id: 'access', label: 'Access' },
                      LOG_TAB,
                    ]}
                    value={tab}
                    onChange={setTab}
                    label="Entry"
                    idPrefix={ENTRY_TABS}
                  />
                </div>
                {tab === 'details' ? (
                  <>
                    <div {...tabPanelProps(ENTRY_TABS, 'details')} className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-4 py-4">
                      <EntryDetails key={entry.id} entry={entry} use={data.uses.get(entry.id)} done={panel?.show === 'entry' ? panel.done : undefined} shown={shown} onAsk={(what) => setDialog({ id: entry.id, do: what })} />
                    </div>
                    <EntryActions editRef={editRef} onEdit={() => setPanel({ show: 'edit', id: entry.id })} onAsk={(what) => setDialog({ id: entry.id, do: what })} />
                  </>
                ) : tab === 'access' ? (
                  <div {...tabPanelProps(ENTRY_TABS, 'access')} className="flex-1 min-h-0 flex flex-col">
                    <AccessTab key={entry.id} entry={entry} access={access} reload={data.reload} onGiven={data.putAccess} onRevoked={data.dropAccess} />
                  </div>
                ) : (
                  <div {...tabPanelProps(ENTRY_TABS, 'log')} className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
                    <EntryLog key={entry.id} entryId={entry.id} data={data} />
                  </div>
                )}
              </SidePanel>
            ))
          )
        }
      >
        <Tabs
          tabs={[{ id: 'entries', label: 'Entries' }, LOG_TAB]}
          value={view}
          onChange={(next) =>
            leave(() => {
              setView(next);
              // An entry has its own log beside the list.
              if (next === 'log') setPanel(undefined);
            })
          }
          label="Vault"
          idPrefix={TABS}
          className="mt-3 border-b border-line"
        />
        {view === 'log' && (
          <div {...tabPanelProps(TABS, 'log')} className="flex flex-col outline-none">
            <WholeLog data={data} />
          </div>
        )}
        <div {...tabPanelProps(TABS, 'entries')} hidden={view !== 'entries'} className={view === 'entries' ? 'flex flex-col outline-none' : undefined}>
          <div className="mt-4 flex items-center gap-3 px-3.5 py-3 rounded-xl border border-ok-line bg-ok-bg-2">
            <span aria-hidden="true" className="w-2 h-2 rounded-full bg-ok shrink-0" />
            <span className="flex-1 min-w-0 flex flex-col gap-0.5">
              <StateText ref={stateRef}>Unlocked since {sinceTime(since)}</StateText>
              <span className="text-[12px] leading-[1.45] text-ink-3">It stays open until oIDE restarts.</span>
            </span>
            <Button size={32} onClick={() => leave(lock)}>
              Lock now
            </Button>
          </div>
          <WaitingForYou leave={leave} />
          <section ref={listRef} aria-labelledby="vault-entries" className="mt-[22px]">
            <div className="flex items-center">
              <SectionLabel as="h2" id="vault-entries" className="flex-1">
                Entries
              </SectionLabel>
              <Button size={32} icon="plus" data-add-entry onClick={() => leave(() => setPanel({ show: 'add' }))}>
                Add entry
              </Button>
            </div>
            <EntryList
              data={data}
              current={entry?.id}
              onOpen={(id) =>
                leave(() => {
                  if (!entry) setTab('details');
                  setPanel({ show: 'entry', id });
                })
              }
            />
          </section>
          <UsedByOide data={data} />
          <section className="mt-[22px]">
            <SectionLabel as="h2">Recovery</SectionLabel>
            <div className="flex items-center gap-4 py-3.5 phone:flex-wrap">
              <span className="flex-1 min-w-[180px] flex flex-col gap-[3px]">
                <b className="font-semibold">Recovery code</b>
                <span className="text-[12.5px] text-ink-3 leading-[1.45]">Opens the vault if you forget the passphrase. A new code replaces the old one.</span>
              </span>
              <Button size={32} onClick={() => openVaultDialog('replace')}>
                Replace code…
              </Button>
            </div>
          </section>
        </div>
      </VaultPage>
      {entry && (asks === 'show' || asks === 'copy') && <RevealDialog key={asks} entry={entry} how={asks} onClose={closeDialog} onShow={shown.show} />}
      {entry && asks === 'replace' && <ReplaceDialog entry={entry} onClose={closeDialog} onReplaced={(replaced, made) => finish(replaced, made ? 'made' : 'replaced')} />}
      {entry && asks === 'remove' && (
        <RemoveDialog
          entry={entry}
          access={access}
          onClose={closeDialog}
          onRemoved={() => {
            closeDialog();
            setPanel(undefined);
            data.drop(entry.id);
            toast('Entry removed', 'success');
          }}
        />
      )}
      {asked && (
        <Dialog
          open
          onClose={() => setAsked(undefined)}
          title={editing ? 'Discard your changes?' : 'Discard this entry?'}
          description={editing ? 'They are not saved yet.' : 'It is not added yet. What you typed is lost.'}
          dismissOnScrim={false}
          footer={
            <>
              <Button size={32} onClick={() => setAsked(undefined)}>
                Keep editing
              </Button>
              <Button
                size={32}
                variant="danger"
                onClick={() => {
                  setAsked(undefined);
                  setPanel(undefined);
                  asked.then();
                }}
              >
                Discard
              </Button>
            </>
          }
        />
      )}
    </>
  );
}

/** The panel beside the entries; on a phone a sheet over them, with a header of its own. */
function SidePanel({ title, icon, onClose, children }: { title: string; icon?: (typeof KINDS)[VaultEntrySummary['kind']]['icon']; onClose: () => void; children: ReactNode }) {
  return (
    <ResizableAside panel={PANELS.vaultEntry} aria-label={title} sheet={{ open: true, onClose, title }} className="min-h-0 flex flex-col bg-panel border-l border-line box-border" data-testid="vault-panel">
      <div className="phone:hidden shrink-0 flex items-center gap-2.5 pl-4 pr-2 min-h-11 border-b border-line">
        {icon && <Icon name={icon} size={16} className="text-ink-3 shrink-0" />}
        <h2 className="m-0 flex-1 min-w-0 truncate text-[14px] font-semibold" title={title}>
          {title}
        </h2>
        <IconButton icon="close" aria-label="Close" title="Close" onClick={onClose} />
      </div>
      {children}
    </ResizableAside>
  );
}

function EntryList({ data, current, onOpen }: { data: VaultEntries; current: string | undefined; onOpen: (id: string) => void }) {
  const { entries, damaged, access, uses, error, reload } = data;
  if (error !== undefined) {
    return (
      <EmptyState
        size="compact"
        className="mt-2.5"
        icon="warning"
        title="The entries could not be read"
        description={error}
        action={<Button onClick={reload}>Try again</Button>}
      />
    );
  }
  if (!entries) return <Spinner className="self-center py-6" />;
  return (
    <>
      {entries.length > 0 && (
        <ul className="list-none m-0 mt-2.5 p-0 flex flex-col gap-1.5">
          {entries.map((e) => (
            <li key={e.id}>
              <Row entry={e} who={accessText(access.filter((a) => a.entry === e.id))} used={usedText(uses.get(e.id)?.at)} current={e.id === current} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
      {!entries.length && !damaged && (
        <EmptyState
          size="compact"
          className="mt-2.5"
          title="No entries yet"
          description="Choose Add entry to put in a token, a login, an SSH key or a file. You say where it may be used, and agents ask you before they use it."
        />
      )}
      {damaged > 0 && (
        <p className="m-0 mt-2.5 flex items-start gap-1.5 text-[12.5px] leading-[1.45] text-warn">
          <Icon name="warning" size={14} className="shrink-0 mt-0.5" />
          {damaged === 1 ? 'One entry is damaged and cannot be read. No agent can use it.' : `${damaged} entries are damaged and cannot be read. No agent can use them.`}
        </p>
      )}
    </>
  );
}

function Row({ entry, who, used, current, onOpen }: { entry: VaultEntrySummary; who: string; used: string; current: boolean; onOpen: (id: string) => void }) {
  const { icon, name } = KINDS[entry.kind];
  return (
    <button
      type="button"
      data-entry={entry.id}
      aria-current={current || undefined}
      onClick={() => onOpen(entry.id)}
      className={cn('w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border text-left', current ? 'border-accent bg-selected-2' : 'border-line-2 bg-card hover:border-line-hover')}
    >
      <Icon name={icon} size={18} className="text-ink-3 shrink-0" />
      <span className="flex-1 min-w-0 flex flex-col gap-[3px]">
        <span className="font-semibold text-[13px] text-ink truncate">{entry.name}</span>
        <span className="text-[12px] text-ink-3 truncate">
          {name} · only <span className="font-mono text-[11.5px]">{[...entry.hosts, ...entry.commands].join(', ')}</span>
        </span>
      </span>
      <span className="shrink-0 max-w-[45%] min-w-0 flex flex-col items-end gap-[3px] text-[12px]">
        <span className="max-w-full truncate text-ink-2">{who}</span>
        <span className="text-ink-3">{used}</span>
      </span>
    </button>
  );
}
