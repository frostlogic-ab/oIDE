/**
 * "The checks list changed" (wiki verification.md › A changed checks list): a project's `.oide/checks.json`
 * changed (on the default branch, or in the main checkout) and nobody accepted it on this computer ("has
 * checks nobody accepted yet" when no list of the project ever was), so the
 * gate held its agents' work in `checks-missing` instead of skipping the checks. One banner per project,
 * above the tiles, naming the held agents (each opens its tile) with the list to accept: accepting it runs
 * every held gate again, on its own. On a phone it is two lines and a button, so the agents that wait stay on the first
 * screen; main's question lists the commands there.
 */
import { useId, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { PROJECT_CHECK_LIMITS, type AgentSummary } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { usePhone } from '../../../lib/phone';
import { heldForChecksList, useAgents } from '../../../stores/agents';
import { projectName, useProjects } from '../../../stores/projects';
import { ChecksAcceptBanner, canAcceptChecks, useAcceptChecks, useProjectChecks, type ProjectChecksInfo } from '../../Review/ProjectChecks';
import { useWall } from '../wallState';
import { tileDomId } from './AgentTile';

function showTile(agentId: string): void {
  useWall.getState().setFocused(agentId);
  requestAnimationFrame(() => {
    const el = document.getElementById(tileDomId(agentId));
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: 'nearest' });
  });
}

/** Held agents grouped by project, in `agents` order. */
export function heldByProject(agents: readonly AgentSummary[]): Array<{ projectId: string; agents: AgentSummary[] }> {
  const by = new Map<string, AgentSummary[]>();
  for (const a of agents) {
    const p = heldForChecksList(a);
    if (!p) continue;
    const list = by.get(p);
    if (list) list.push(a);
    else by.set(p, [a]);
  }
  return [...by].map(([projectId, list]) => ({ projectId, agents: list }));
}

/**
 * The phone's button. "Accept" opens main's question, which lists every command; that cuts a very long one, so then the
 * button first shows them all in full, with their own Accept.
 */
function PhoneAccept({ projectId, info, reload, describedBy, onRead }: { projectId: string; info: ProjectChecksInfo; reload(): Promise<void>; describedBy: string; onRead(): void }) {
  const { busy, accept } = useAcceptChecks(projectId, reload);
  const cut = info.checks.some((c) => c.command.length > PROJECT_CHECK_LIMITS.maxCommandAsked);
  return (
    <Button variant="warn" size={28} className="shrink-0" aria-describedby={describedBy} loading={busy} onClick={() => (cut ? onRead() : void accept(info.hash))}>
      {cut ? 'Read commands' : 'Accept'}
    </Button>
  );
}

function HeldProject({ projectId, agents }: { projectId: string; agents: AgentSummary[] }) {
  const name = useProjects((s) => projectName(s.list, projectId));
  const { info, reload } = useProjectChecks(projectId);
  const first = agents.some((a) => a.verification?.firstAccept || a.checksRun?.firstAccept);
  const phone = usePhone();
  const textId = useId();
  const [reading, setReading] = useState(false);
  if (phone) {
    const toAccept = info && canAcceptChecks(info) ? info : null;
    return (
      <section
        role="alert"
        aria-label={first ? 'Checks nobody accepted yet' : 'The checks list changed'}
        data-testid="checks-list-held"
        className="shrink-0 flex flex-col gap-2 px-3 py-1.5 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.4] text-ink-2"
      >
        <div className="flex items-center gap-2.5 min-h-11">
          <Icon name="warning" size={16} className="text-warn shrink-0" />
          <div id={textId} className="flex-1 min-w-0">
            <div className="truncate text-warn font-semibold">{name}</div>
            <div>
              {agents.length === 1 ? '1 agent' : `${agents.length} agents`} held: {first ? 'accept checks' : 'checks changed'}
            </div>
          </div>
          {toAccept && !reading && <PhoneAccept projectId={projectId} info={toAccept} reload={reload} describedBy={textId} onRead={() => setReading(true)} />}
        </div>
        {toAccept && reading && <ChecksAcceptBanner projectId={projectId} info={toAccept} onAccepted={reload} />}
      </section>
    );
  }
  return (
    <section
      role="alert"
      aria-label={first ? 'Checks nobody accepted yet' : 'The checks list changed'}
      data-testid="checks-list-held"
      className="flex items-start gap-3 px-3.5 py-2.5 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] text-ink-2"
    >
      <Icon name="warning" size={16} className="text-warn shrink-0 mt-[1px]" />
      <div className="flex-1 min-w-0 flex flex-col gap-2">
        <span>
          <span className="text-warn font-semibold">{first ? `${name} has checks nobody accepted yet.` : `The checks list of ${name} changed.`}</span> oIDE holds {agents.length === 1 ? "1 agent's work" : `${agents.length} agents' work`}{' '}
          instead of skipping its checks. Accept the list and oIDE runs the checks on the held work on its own.
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
          {agents.map((a) => (
            <button key={a.id} type="button" className="bg-transparent border-0 p-0 cursor-pointer text-link hover:text-link-hover hover:underline truncate max-w-[240px] touch:min-h-11" onClick={() => showTile(a.id)}>
              {a.title}
            </button>
          ))}
        </span>
        {info && <ChecksAcceptBanner projectId={projectId} info={info} onAccepted={reload} />}
      </div>
    </section>
  );
}

export function ChecksListHeldBanners({ scope }: { scope: string }) {
  // Only the held agents' ids: an activity line elsewhere does not re-render this.
  const ids = useAgents(useShallow((s) => s.order.filter((id) => { const a = s.byId[id]; return !!a && (scope === 'all' || a.projectId === scope) && !!heldForChecksList(a); })));
  const agents = useAgents(useShallow((s) => ids.map((id) => s.byId[id]).filter((a): a is AgentSummary => !!a)));
  const groups = heldByProject(agents);
  if (!groups.length) return null;
  return (
    <>
      {groups.map((g) => (
        <HeldProject key={g.projectId} projectId={g.projectId} agents={g.agents} />
      ))}
    </>
  );
}
