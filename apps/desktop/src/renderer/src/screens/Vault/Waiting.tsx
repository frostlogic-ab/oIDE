import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { startsAfterUnlock, type AgentSummary, type VaultRequest } from '@oide/protocol';
import { Button, SectionLabel } from '@oide/ui';
import { StatusMark } from '../../components/StatusMark';
import { invokeOr } from '../../lib/bridge';
import { openAgent } from '../../lib/openAgent';
import { VisibleText } from '../../lib/visibleText';
import { useAgents } from '../../stores/agents';
import { projectName, useProjects } from '../../stores/projects';
import { useVault } from '../../stores/vault';
import { startNeeds, useVaultRequests, vaultWaiters } from '../../stores/vaultRequests';
import { askedUse } from '../Focus/model/vaultRequest';
import { sinceTime } from './time';

/** The open requests, above the entries until they are answered. `leave` runs what would close a form that is half filled. */
export function WaitingForYou({ leave }: { leave: (then: () => void) => void }) {
  const { data } = useVaultRequests();
  if (!data?.requests.length) return null;
  return (
    <Waiting id="vault-requests" title={`Waiting for you · ${data.requests.length}`}>
      {data.requests.map((r) => {
        const use = askedUse(r.use);
        return (
          <Row
            key={r.id}
            title={r.agent.name}
            facts={[r.project.name, startedBy(r), `since ${sinceTime(r.at)}`]}
            action={
              // The reason must be read first, so it is answered where the agent is.
              <Button size={32} variant="warn" aria-label={`Answer ${r.agent.name}`} onClick={() => leave(() => openAgent(r.agent.id))}>
                Answer
              </Button>
            }
          >
            <span className="line-clamp-3 [overflow-wrap:anywhere]">
              Wants <b className="font-semibold text-ink">{r.entry.name}</b> for{' '}
              <span className="font-mono text-[11.5px]">
                <VisibleText text={use.text} code />
              </span>
            </span>
          </Row>
        );
      })}
    </Waiting>
  );
}

function startedBy({ startedBy: by }: Pick<VaultRequest, 'startedBy'>): string | undefined {
  return by.kind === 'autopilot' ? 'Autopilot' : by.kind === 'schedule' ? 'schedule' : by.kind === 'agent' ? `agent ${by.name}` : undefined;
}

/** On the locked screen: who waits, from what oIDE knows without the Vault. No entry is named, since the names are encrypted. */
export function WaitingForVault() {
  const agents = useAgents(useShallow((s) => vaultWaiters(s.byId)));
  const reasons = useReasons(agents);
  const projects = useProjects((s) => s.list);
  const byHand = useVault((s) => s.lockedByHand);
  if (!agents.length) return null;
  return (
    <>
      <Waiting id="vault-waiting" title={`Waiting for the vault · ${agents.length}`}>
        {agents.map((a) => {
          const reason = reasons.get(a.id);
          return (
            <Row key={a.id} title={a.title} facts={[projectName(projects, a.projectId), starterOf(a), `since ${sinceTime(a.vaultWait!.since)}`]}>
              {startsAfterUnlock(a.vaultWait) && <span className="block">{startNeeds(a)} in the vault. It starts once you unlock it.</span>}
              {reason && (
                <span className="line-clamp-4 [overflow-wrap:anywhere]">
                  “<VisibleText text={reason} />”
                </span>
              )}
            </Row>
          );
        })}
      </Waiting>
      {agents.some((a) => !startsAfterUnlock(a.vaultWait)) && (
        <p className="m-0 mt-3 text-[12.5px] text-ink-3 leading-[1.45]">
          {byHand ? 'When you unlock, agents that have access carry on. The others ask you.' : 'When you unlock, agents you gave Always carry on. The others ask you again, because access for one session ended with the restart.'}
        </p>
      )}
    </>
  );
}

function starterOf(a: AgentSummary): string | undefined {
  if (a.autopilot) return 'Autopilot';
  if (a.schedule) return 'schedule';
  if (!a.startedBy) return undefined;
  const by = useAgents.getState().byId[a.startedBy];
  return by ? `agent ${by.title}` : 'another agent';
}

/** Each agent's reason, asked for again when someone else waits. Main has none from before a restart. */
function useReasons(agents: readonly AgentSummary[]): ReadonlyMap<string, string> {
  const key = agents.map((a) => `${a.id} ${a.vaultWait!.since}`).join('\n');
  const [list, setList] = useState<Array<{ agent: string; reason: string }>>([]);
  useEffect(() => {
    let on = true;
    // The rows say enough without it.
    if (key) void invokeOr('vault.listReasons', undefined, []).then((next) => on && setList(next), () => undefined);
    return () => void (on = false);
  }, [key]);
  return useMemo(() => new Map(list.map((r) => [r.agent, r.reason])), [list]);
}

function Waiting({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-[22px]">
      <SectionLabel as="h2" id={id}>
        {title}
      </SectionLabel>
      <ul className="list-none m-0 mt-2.5 p-0 flex flex-col gap-1.5">{children}</ul>
    </section>
  );
}

function Row({ title, facts, action, children }: { title: string; facts: Array<string | undefined>; action?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-warn-line bg-warn-bg phone:flex-wrap">
      <StatusMark mark="vault" />
      <span className="flex-1 min-w-0 flex flex-col gap-[3px]">
        <span className="font-semibold text-[13px] [overflow-wrap:anywhere]">{title}</span>
        {children && <span className="text-[12px] leading-[1.45] text-ink-2">{children}</span>}
        <span className="text-[12px] text-ink-3">{facts.filter(Boolean).join(' · ')}</span>
      </span>
      {action}
    </li>
  );
}
