import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { VaultRequest } from '@oide/protocol';
import { Button, Checkbox, Dialog } from '@oide/ui';
import { ipcErrorCode, oide } from '../../../lib/bridge';
import { VisibleText, visibleText } from '../../../lib/visibleText';
import { useVaultForm, type VaultForm } from '../../Vault/form';
import { FormProblem } from '../../Vault/parts';
import { PassphraseField } from '../../Vault/PassphraseField';
import { CardRadioGroup } from '../../Spawn/components/CardRadioGroup';
import { askedUse } from '../model/vaultRequest';

interface Props {
  request: VaultRequest;
  onClose(): void;
  onDone(): void;
  /** The request was answered elsewhere, or its agent is gone. */
  onGone(): void;
}

/** The passphrase stays in this form, and goes with it. */
function usePassphraseForm(send: (passphrase: string) => Promise<unknown>, { onDone, onGone }: Pick<Props, 'onDone' | 'onGone'>) {
  const [passphrase, setPassphrase] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { passphrase: ref },
    secret: 'passphrase',
    check: () => (passphrase ? undefined : { at: 'passphrase', text: 'Enter the passphrase.' }),
    send: async () => {
      try {
        await send(passphrase);
      } catch (err) {
        if (ipcErrorCode(err) !== 'not_found') throw err;
        return onGone();
      }
      onDone();
    },
  });
  const field = (hint?: string) => <PassphraseField ref={ref} value={passphrase} onChange={form.typing(setPassphrase)} readOnly={form.busy} error={form.errorAt('passphrase')} hint={hint} />;
  return { form, ref, field };
}

function FormDialog({ title, label, description, width, submit, form, focus, onClose, children }: { title: ReactNode; label: string; description: string; width: number; submit: string; form: VaultForm; focus: RefObject<HTMLInputElement | null>; onClose(): void; children: ReactNode }) {
  const id = useId();
  const close = () => {
    if (!form.busy) onClose();
  };
  return (
    <Dialog
      open
      onClose={close}
      width={width}
      title={title}
      aria-label={label}
      description={description}
      initialFocus={focus}
      footer={
        <>
          <Button size={32} disabled={form.busy} onClick={close}>
            Cancel
          </Button>
          <Button size={32} variant="primary" type="submit" form={id} loading={form.busy}>
            {submit}
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={form.submit} className="flex flex-col gap-3.5">
        {children}
        <FormProblem text={form.errorAt('form')} />
      </form>
    </Dialog>
  );
}

/** On a server the first Allow in a tab: main takes it only from a tab where the passphrase was given. */
export function ConfirmTabDialog({ request, decision, onClose, ...then }: Props & { decision: 'once' | 'session' }) {
  const { form, ref, field } = usePassphraseForm(async (passphrase) => {
    await oide.invoke('vault.confirmTab', { passphrase });
    await oide.invoke('vault.answerRequest', { id: request.id, decision });
  }, then);
  const what = decision === 'once' ? 'Allow once' : 'Allow this session';
  const { label, text } = askedUse(request.use);
  return (
    <FormDialog title="Confirm that it is you" label="Confirm that it is you" description="oIDE runs on a server, so allowing an agent needs your passphrase." width={440} submit={what} form={form} focus={ref} onClose={onClose}>
      <div className="flex flex-col gap-1 rounded-md border border-line-2 bg-panel px-3 py-2 text-[12.5px] leading-[1.45] wrap-anywhere">
        <span>
          <b className="font-semibold">{what}:</b> <VisibleText text={request.entry.name} />
        </span>
        <span className="text-ink-3">
          <VisibleText text={request.agent.name} /> · <VisibleText text={request.project.name} />
        </span>
        <div tabIndex={0} role="group" aria-label={label} className="max-h-24 overflow-y-auto whitespace-pre-wrap font-mono text-[12px] text-ink-2">
          <VisibleText text={text} code />
        </div>
      </div>
      {field('This tab can then allow once or for a session for 12 hours, or until you close it. Always asks each time.')}
    </FormDialog>
  );
}

/** Access that lasts: to whom, what it covers, and the passphrase each time. */
export function AlwaysAllowDialog({ request, places, onClose, ...then }: Props & { places: readonly string[] }) {
  const { agent, project, entry, use } = request;
  // An agent that started on its own is over soon, and the next one would ask again.
  const [to, setTo] = useState<'agent' | 'project'>(request.unattended ? 'project' : 'agent');
  const [unattended, setUnattended] = useState(false);
  const { form, ref, field } = usePassphraseForm(
    (passphrase) => oide.invoke('vault.answerRequest', { id: request.id, decision: 'always', to: to === 'agent' ? { kind: 'agent' } : { kind: 'project', unattended }, passphrase }),
    then,
  );
  const whoId = useId();
  const title = (
    <>
      Always allow <VisibleText text={entry.name} />?
    </>
  );
  return (
    <FormDialog title={title} label={`Always allow ${visibleText(entry.name)}?`} description="Agents then use it without asking, until you revoke it." width={480} submit="Always allow" form={form} focus={ref} onClose={onClose}>
      <span id={whoId} className="sr-only">
        Who
      </span>
      <CardRadioGroup
        labelledBy={whoId}
        value={to}
        onChange={(next) => form.typing(setTo)(next)}
        options={[
          { value: 'agent', label: 'This agent', desc: <span className="wrap-anywhere">Only <VisibleText text={agent.name} />.</span> },
          { value: 'project', label: <span className="wrap-anywhere">All agents in <VisibleText text={project.name} /></span>, desc: 'Also the ones you start later.' },
        ]}
      />
      {to === 'project' && (
        <Checkbox
          checked={unattended}
          onChange={form.typing(setUnattended)}
          label="Autopilot and scheduled agents too"
          description={`They start on their own, so nobody is asked when they use it.${request.unattended ? ' This agent is one of them.' : ''}`}
        />
      )}
      <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45] wrap-anywhere">
        Only {'command' in use ? 'for' : 'at'}{' '}
        {places.map((p, i) => (
          <span key={p}>
            {i > 0 && (i === places.length - 1 ? ' and ' : ', ')}
            <span className="font-mono text-[12px] text-ink-2">{p}</span>
          </span>
        ))}
        . {'command' in use ? 'Anything else asks again.' : 'Any other address asks again.'}
      </p>
      {field()}
    </FormDialog>
  );
}
