import { useEffect, useId, useRef, useState } from 'react';
import type { AgentSummary, VaultAccessInfo, VaultEntrySummary } from '@oide/protocol';
import { Button, Checkbox, IconButton, Select, type SelectOption } from '@oide/ui';
import { ipcErrorCode, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { projectName, useProjects } from '../../stores/projects';
import { vaultToast } from '../../stores/vault';
import { CardRadioGroup } from '../Spawn/components/CardRadioGroup';
import { aboutAccess, holderText } from './access';
import { Choice } from './fields';
import { noPassphrase, useVaultForm } from './form';
import { Covers, FormProblem } from './parts';
import { PassphraseField } from './PassphraseField';

type Who = 'agent' | 'project';

/** Those whose CLI has the Vault's tools: main refuses the others when they ask (`mayUseVault` in agent-core, wiki vault.md › Asking). */
const canUseVault = (a: AgentSummary): boolean => a.kind !== 'orchestrator' && a.reviewOf === undefined && !a.boardPlan && !a.boardTriage && a.purpose === undefined;

/**
 * Gives an agent or a project access to an entry before it asks. Always takes the passphrase each time. On a server, This
 * session takes it once in a browser tab (`vault.confirmTab`): the field comes when main says so.
 */
export function GiveAccess({ entry, access, onBack, onGiven }: { entry: VaultEntrySummary; access: readonly VaultAccessInfo[]; onBack: () => void; onGiven: (given: VaultAccessInfo) => void }) {
  const projects = useProjects((s) => s.list);
  const byId = useAgents((s) => s.byId);
  /** The newest first: they are the ones at work. */
  const agents = Object.values(byId).filter(canUseVault).sort((a, b) => b.createdAt - a.createdAt);
  const always = access.filter((a) => a.how === 'always');
  const ofProject = (id: string) => always.find(({ holder }) => holder.kind === 'project' && holder.id === id)?.holder;
  const markOf = (id: string) => {
    const holder = ofProject(id);
    return holder?.kind === 'project' && holder.unattended;
  };
  const agentHas = (id: string) => access.some((a) => a.how !== 'once' && a.holder.kind === 'agent' && a.holder.id === id);

  const [who, setWho] = useState<Who>('project');
  // One that goes away while the form is open leaves the choice empty: another in its place could get access by mistake.
  const [projectId, setProjectId] = useState(() => (projects.find((p) => !ofProject(p.id)) ?? projects[0])?.id ?? '');
  const [agentId, setAgentId] = useState(() => (agents.find((a) => !agentHas(a.id)) ?? agents[0])?.id ?? '');
  const project = projects.find((p) => p.id === projectId);
  const agent = agents.find((a) => a.id === agentId);
  const [unattended, setUnattended] = useState(() => markOf(projectId));
  const [how, setHow] = useState<'session' | 'always'>('session');
  /** On a server: main wants the passphrase in this tab first. */
  const [confirm, setConfirm] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const lasting = who === 'project' || how === 'always';
  const asksPassphrase = lasting || confirm;

  const formRef = useRef<HTMLFormElement>(null);
  const passphraseRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const form = useVaultForm({
    fields: { passphrase: passphraseRef, form: submitRef },
    secret: 'passphrase',
    check: () => {
      if (who === 'project' ? !project : !agent) return { at: 'form', text: who === 'project' ? 'Choose a project.' : 'Choose an agent.' };
      return asksPassphrase ? noPassphrase(passphrase) : undefined;
    },
    send: async () => {
      let given: VaultAccessInfo;
      if (lasting) {
        const to = who === 'project' ? { kind: who, id: projectId, unattended } : { kind: who, id: agentId };
        given = await oide.invoke('vault.giveAccess', { how: 'always', entry: entry.id, to, passphrase });
      } else {
        try {
          if (confirm) await oide.invoke('vault.confirmTab', { passphrase });
          given = await oide.invoke('vault.giveAccess', { how: 'session', entry: entry.id, agent: agentId });
        } catch (err) {
          if (ipcErrorCode(err) !== 'needs_proof' || confirm) throw err;
          return setConfirm(true);
        }
      }
      setPassphrase('');
      vaultToast(aboutAccess(given), `${holderText(given)} can now use ${entry.name}.`, 'success');
      onGiven(given);
    },
  });
  const { busy } = form;

  useEffect(() => formRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus(), []);
  // The field is new: the person asked for something else and reads why here.
  useEffect(() => {
    if (confirm) passphraseRef.current?.focus();
  }, [confirm]);

  /** A change by the person; none while main works. What was typed as passphrase stays. */
  const change = <T,>(set: (value: T) => void) => {
    const typing = form.typing(set);
    return (value: T) => {
      if (!busy) typing(value);
    };
  };
  const whoId = useId();
  const projectOptions: SelectOption[] = projects.map((p) => ({ value: p.id, label: ofProject(p.id) ? `${p.name} (has access)` : p.name }));
  const agentOptions: SelectOption[] = agents.map((a) => ({ value: a.id, label: `${a.title} (${projectName(projects, a.projectId)}${agentHas(a.id) ? ', has access' : ''})` }));

  return (
    <form ref={formRef} aria-label="Give access" onSubmit={form.submit} noValidate autoComplete="off" className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-4 py-4">
        <div className="flex items-center gap-1 -ml-1.5">
          <IconButton icon="chevron-left" aria-label="Back to access" title="Back to access" disabled={busy} onClick={onBack} />
          <h3 className="m-0 text-[13px] font-semibold">Give access</h3>
        </div>
        <span id={whoId} className="sr-only">
          Who
        </span>
        <CardRadioGroup
          labelledBy={whoId}
          phoneColumns={2}
          size="sm"
          value={who}
          onChange={change(setWho)}
          options={[
            { value: 'agent', label: 'One agent', desc: 'For this session or always.' },
            { value: 'project', label: 'A project', desc: 'All its agents, always.' },
          ]}
        />
        {who === 'project' ? (
          <>
            <Select
              label="Project"
              options={project ? projectOptions : [{ value: '', label: projects.length ? 'Choose a project' : 'No projects yet' }, ...projectOptions]}
              value={project?.id ?? ''}
              onChange={(e) =>
                change<string>((id) => {
                  setProjectId(id);
                  setUnattended(markOf(id));
                })(e.target.value)
              }
              hint={project && ofProject(project.id) ? 'It has access already. Here you can change whether Autopilot and scheduled agents have it too.' : undefined}
            />
            <Checkbox
              checked={unattended}
              onChange={change(setUnattended)}
              label="Autopilot and scheduled agents too"
              description="They start on their own, so nobody is asked when they use it. Without this they wait for you."
            />
          </>
        ) : (
          <>
            <Select
              label="Agent"
              options={agent ? agentOptions : [{ value: '', label: agents.length ? 'Choose an agent' : 'No agents yet' }, ...agentOptions]}
              value={agent?.id ?? ''}
              onChange={(e) => change(setAgentId)(e.target.value)}
            />
            <Choice
              label="How long"
              value={how}
              onChange={change(setHow)}
              options={[
                { value: 'session', label: 'This session' },
                { value: 'always', label: 'Always' },
              ]}
            />
            {how === 'session' && <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">Ends when the agent is archived, when oIDE restarts or when you revoke it.</p>}
          </>
        )}
        <Covers entry={entry}>Access covers only</Covers>
        {asksPassphrase && (
          <PassphraseField
            ref={passphraseRef}
            value={passphrase}
            onChange={form.typing(setPassphrase)}
            readOnly={busy}
            error={form.errorAt('passphrase')}
            hint={
              lasting
                ? 'Always needs your passphrase. You can revoke it at any time.'
                : 'oIDE runs on a server, so this needs your passphrase. This tab can then allow once or for a session for 12 hours, or until you close it.'
            }
          />
        )}
        <FormProblem text={form.errorAt('form')} />
      </div>
      <div className="shrink-0 flex flex-wrap justify-end gap-2 px-4 py-3 border-t border-line">
        <Button size={32} disabled={busy} onClick={onBack}>
          Cancel
        </Button>
        <Button ref={submitRef} size={32} variant="primary" type="submit" loading={busy}>
          Give access
        </Button>
      </div>
    </form>
  );
}
