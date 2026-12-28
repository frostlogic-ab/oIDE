import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { VaultMovable, VaultSystemEntry, VaultSystemList } from '@oide/protocol';
import { Button, Icon, SectionLabel } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { VisibleText } from '../../lib/visibleText';
import { onWebResumed } from '../../lib/web/bridge';
import { toast } from '../../stores/ui';
import { asPerson } from '../../stores/vault';
import { FormDialog } from './FormDialog';
import { useVaultForm } from './form';
import { inWords, SYSTEM_KINDS } from './log';
import { FormProblem } from './parts';
import { usedText } from './time';
import type { VaultEntries } from './useEntries';
import { SystemLog } from './VaultLog';

/**
 * What oIDE keeps in the Vault for itself, and the offer to move it here (wiki screen-vault.md › Used by oIDE). Agents
 * never see any of it. Nothing is shown while there is neither.
 */
export function UsedByOide({ data }: { data: VaultEntries }) {
  const { list, error, reload } = useKept();
  const [removing, setRemoving] = useState<{ id: string; name: string }>();
  if (error !== undefined) {
    return (
      <Section>
        <p role="alert" className="m-0 mt-2.5 text-[12.5px] leading-[1.45] text-warn">
          What oIDE keeps here could not be read: {error}{' '}
          <Button onClick={reload}>Try again</Button>
        </p>
      </Section>
    );
  }
  if (!list || !(list.entries.length || list.damaged.length || list.movable.length)) return null;
  return (
    <Section>
      {(list.entries.length > 0 || list.damaged.length > 0) && (
        <>
          <p className="m-0 mt-1.5 text-[12.5px] leading-[1.45] text-ink-3">oIDE reads these itself. Agents do not see them here and cannot ask for them.</p>
          <ul className="list-none m-0 mt-2.5 p-0 flex flex-col gap-1.5">
            {list.entries.map((e) => (
              <Entry key={e.id} entry={e} data={data} onRemove={() => setRemoving(e)} />
            ))}
            {list.damaged.map(({ id, name = 'a model that is gone' }) => (
              <Damaged key={id} name={name} onRemove={() => setRemoving({ id, name })} />
            ))}
          </ul>
        </>
      )}
      {list.movable.map((m) => (
        <Offer key={m.kind} movable={m} onMoved={reload} />
      ))}
      {removing && (
        <RemoveSystemDialog
          {...removing}
          onClose={() => setRemoving(undefined)}
          onRemoved={() => {
            setRemoving(undefined);
            reload();
            toast('Key removed', 'success');
          }}
        />
      )}
    </Section>
  );
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <section aria-labelledby="vault-system" className="mt-[22px]">
      <SectionLabel as="h2" id="vault-system">
        Used by oIDE
      </SectionLabel>
      {children}
    </section>
  );
}

/** In no store, like the entries: the names are secret while the Vault is locked. */
function useKept(): { list?: VaultSystemList; error?: string; reload: () => void } {
  const [state, setState] = useState<{ list?: VaultSystemList; error?: string }>({});
  const asked = useRef(0);
  const reload = useCallback(() => {
    const mine = ++asked.current;
    oide.invoke('vault.listSystem', undefined).then(
      (list) => mine === asked.current && setState({ list }),
      // Locked meanwhile: the screen changes on its own.
      (err: unknown) => mine === asked.current && ipcErrorCode(err) !== 'locked' && setState({ error: ipcErrorMessage(err) }),
    );
  }, []);
  useEffect(() => {
    reload();
    const calls = asked;
    const offs = [oide.on('vault.systemChanged', reload), onWebResumed(reload)];
    return () => {
      calls.current++;
      offs.forEach((off) => off());
    };
  }, [reload]);
  return { ...state, reload };
}

/** The whole text is on the card, and the button is the yes: nothing moves before it. */
function Offer({ movable, onMoved }: { movable: VaultMovable; onMoved: () => void }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const one = movable.names.length === 1;
  const form = useVaultForm({
    fields: { form: button },
    check: () => undefined,
    send: async () => {
      const { moved } = await asPerson(() => oide.invoke('vault.moveIn', { kind: movable.kind }));
      toast(moved === 1 ? '1 model key moved into the vault' : `${moved} model keys moved into the vault`, 'success');
      onMoved();
    },
  });
  return (
    <form aria-labelledby={id} onSubmit={form.submit} className="mt-2.5 flex flex-col gap-2.5 p-3.5 rounded-xl border border-line-2 bg-card text-[12.5px] leading-[1.45] text-ink-2">
      <h3 id={id} className="m-0 text-[13px] font-semibold text-ink">
        Move your model {one ? 'key' : 'keys'} here
      </h3>
      <p className="m-0 wrap-anywhere">
        oIDE keeps the {one ? 'key' : 'keys'} of{' '}
        <b className="font-semibold text-ink">
          <VisibleText text={inWords(movable.names)} />
        </b>{' '}
        outside the vault. Here only your passphrase opens {one ? 'it' : 'them'}.
      </p>
      <ul className="m-0 pl-4 list-disc flex flex-col gap-1">
        <li>After a restart of oIDE, agents on {one ? 'this model' : 'these models'} wait until you unlock the vault.</li>
        <li>Agents on your normal Claude Code sign-in start as before.</li>
        <li>Old backups of oIDE’s database may still hold the old copy. To be safe, make a new key at the provider and save it in Settings › Models after the move.</li>
      </ul>
      <FormProblem text={form.errorAt('form')} />
      <Button ref={button} type="submit" size={32} variant="primary" loading={form.busy} className="self-start phone:self-stretch">
        Move {one ? 'the key' : `${movable.names.length} keys`}
      </Button>
    </form>
  );
}

const ROW = 'flex items-center gap-x-3 gap-y-2 px-3 py-2.5 phone:flex-wrap';

function Entry({ entry, data, onRemove }: { entry: VaultSystemEntry; data: VaultEntries; onRemove: () => void }) {
  const id = useId();
  const [log, setLog] = useState(false);
  return (
    <li className="rounded-lg border border-line-2 bg-card">
      <div className={ROW}>
        <Icon name="key" size={18} className="text-ink-3 shrink-0" />
        <span className="flex-1 min-w-[160px] flex flex-col gap-[3px]">
          <span className="font-semibold text-[13px] text-ink wrap-anywhere">
            <VisibleText text={entry.name} />
          </span>
          <span className="text-[12px] text-ink-3">
            {SYSTEM_KINDS[entry.kind].one} · used by oIDE · {usedText(entry.lastUse)}
          </span>
        </span>
        <Button aria-expanded={log} aria-controls={log ? id : undefined} aria-label={`Log of ${entry.name}`} onClick={() => setLog(!log)}>
          Log
        </Button>
        <Button aria-label={`Remove the key of ${entry.name}`} onClick={onRemove}>
          Remove…
        </Button>
      </div>
      {log && (
        <div id={id} className="px-3 pb-3">
          <SystemLog id={entry.id} data={data} />
        </div>
      )}
    </li>
  );
}

function Damaged({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <li className={`${ROW} rounded-lg border border-warn-line bg-warn-bg`}>
      <Icon name="warning" size={18} className="text-warn shrink-0" />
      <span className="flex-1 min-w-[160px] text-[12.5px] leading-[1.45] text-ink-2 wrap-anywhere">
        The key of <VisibleText text={name} /> is damaged and cannot be read. Enter it again in Settings › Models, or remove it.
      </span>
      <Button aria-label={`Remove the key of ${name}`} onClick={onRemove}>
        Remove…
      </Button>
    </li>
  );
}

function RemoveSystemDialog({ id, name, onClose, onRemoved }: { id: string; name: string; onClose: () => void; onRemoved: () => void }) {
  const formId = useId();
  const submitRef = useRef<HTMLButtonElement>(null);
  const form = useVaultForm({
    fields: { form: submitRef },
    check: () => undefined,
    send: async () => {
      await asPerson(() => oide.invoke('vault.removeSystem', { id }));
      onRemoved();
    },
  });
  return (
    <FormDialog
      onClose={onClose}
      width={440}
      title={`Remove the key of ${name}?`}
      description="Agents on this model have no key then, until you save a new one in Settings › Models. The log is kept."
      submit="Remove key"
      danger
      submitRef={submitRef}
      formId={formId}
      busy={form.busy}
    >
      <form id={formId} onSubmit={form.submit} className="flex flex-col gap-3">
        <p className="m-0 text-[12.5px] leading-[1.45] text-ink-2">Older backups of oIDE’s database may still hold it. Revoke it at its provider too, so it stops working everywhere.</p>
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}
