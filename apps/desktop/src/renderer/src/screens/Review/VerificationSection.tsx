import { useEffect, useRef, useState } from 'react';
import { AGENT_PROVIDER_LABELS, gateProducedByLine, needsPerson, type AgentSummary, type AgentVerification, type GateProducedBy } from '@oide/protocol';
import { Button, EmptyState, Icon } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { openProjectSettings } from '../../lib/projectSettings';
import { OnceTip } from '../../components/OnceTip';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { timeAgo } from '../SourceControl/model';
import { checksMissingLabel, gateNotApplying, mainFailsLabel, roundText, verificationSteps, type GateNotApplying, type StepTone } from './verification';

const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

const STEP_TONE: Record<StepTone, string> = { ok: 'text-ok', bad: 'text-bad', warn: 'text-warn', running: 'text-ink-2', muted: 'text-ink-3' };

/** States the gate ended in: the verdict, and what produced it, are final. */
const ENDED: ReadonlySet<AgentVerification['state']> = new Set(['verified', 'failed', 'needs-person', 'checks-missing']);

/** The tooltip of the produced-by line: the whole hash, where the list came from, the reviewer CLI. */
function producedByDetail(p: GateProducedBy): string {
  const lines = [`oIDE version that ran the gate: ${p.oide}`];
  const l = p.checksList;
  if (l) {
    lines.push(`Checks list: ${l.hash}`);
    lines.push(`Read from: ${l.source === 'default-branch' ? "the default branch's commit" : "the project's main checkout"}`);
    lines.push(l.accepted ? 'Accepted on this computer' : 'Not accepted on this computer');
  } else lines.push('No checks list was read: the project declares none, or it could not be read');
  const r = p.reviewer;
  if (!r) lines.push('No reviewer gave this pass a verdict');
  else if (!r.cli) lines.push('Reviewer: not recorded (its earlier pass was kept)');
  else lines.push(`Reviewer: ${AGENT_PROVIDER_LABELS[r.cli]}${r.version ? ` ${r.version}` : ' (version unknown)'}${r.kept ? ' (its earlier pass was kept)' : ''}`);
  return lines.join('\n');
}

/** The headline of the block and its colour. */
function headline(v: AgentVerification): { text: string; className: string } {
  switch (v.state) {
    case 'checking':
      return { text: v.retry ? 'Checks retry later' : 'Checking', className: 'text-review' };
    case 'reviewing':
      return { text: 'In review', className: 'text-review' };
    case 'fixing':
      return { text: v.fixing === 'review' ? 'Fixing review findings' : v.fixing === 'conflicts' ? 'Resolving conflicts with main' : 'Fixing checks', className: 'text-warn' };
    case 'verified':
      return { text: 'Verified', className: 'text-ok' };
    case 'failed':
      return { text: v.line ? 'The line has a problem' : 'Gate failed', className: 'text-warn' };
    case 'needs-person':
      return { text: 'Passed, needs a person', className: 'text-warn' };
    case 'base-failing':
      return { text: mainFailsLabel(v), className: 'text-ink-2' };
    case 'checks-missing':
      return { text: checksMissingLabel(v.missing, v.firstAccept), className: 'text-warn' };
  }
}

/**
 * Review › Verification (ADR 0036): what the verification gate did with the agent's last submit. Each
 * step with its outcome, the round, "Verified · 5 min ago" or "Gate failed" with the reason, and
 * "Changed since verified" when the worktree moved on. Without `agent.verification` it says why the gate
 * does not apply to this agent (untrusted project, project-folder agent, artifact agent, both steps
 * off), with the action that fixes it; it renders nothing when the gate applies but has not run yet.
 */
export function VerificationSection({ agent, changed }: { agent: AgentSummary; /** `useChangedSinceVerified`. */ changed: boolean }) {
  const v = agent.verification;
  const changedRef = useRef<HTMLSpanElement>(null);
  const project = useProjects((s) => s.list.find((p) => p.id === agent.projectId));
  const steps = useSettings((s) => s.settings?.agents.verification);
  if (!v) {
    const why = gateNotApplying(agent, project, steps);
    return why ? <GateOff why={why} projectId={agent.projectId} /> : null;
  }
  const head = headline(v);
  // Gate failed or Checks did not run on work that touches paths that always need a person (ADR 0035):
  // both states, together. The paths themselves are listed in the Needs a person block above.
  const person = (v.state === 'failed' || v.state === 'checks-missing') && needsPerson(agent);
  const finished = v.state === 'verified' && v.finishedAt !== undefined ? v.finishedAt : undefined;
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Verification">
      <h2 className={`m-0 ${SECTION_LABEL}`}>Verification</h2>
      <div className="flex flex-col gap-1.5 p-3 rounded-lg bg-card border border-line-2 leading-normal" data-testid="verification">
        <span className={`text-[12.5px] font-semibold ${head.className}`}>
          {head.text}
          {person && ' · needs a person'}
          {finished !== undefined && (
            <span className="font-normal text-ink-3" title={new Date(finished).toLocaleString()}>
              {' '}
              · {timeAgo(finished)}
            </span>
          )}
        </span>
        {v.producedBy && ENDED.has(v.state) && (
          <span className="text-[11.5px] leading-[1.45] text-ink-3 break-words" title={producedByDetail(v.producedBy)} data-testid="verification-produced-by">
            {gateProducedByLine(v.producedBy)}
          </span>
        )}
        <span className="text-[12px] text-ink-3">{roundText(v)}</span>
        <ul className="list-none m-0 p-0 flex flex-col gap-1 text-[12.5px]" aria-label="Verification steps">
          {verificationSteps(v, agent.checksRun).map((s) => (
            <li key={s.name} className="flex gap-2 items-baseline">
              <span className="text-ink-2 w-[56px] shrink-0">{s.name}</span>
              <span className={STEP_TONE[s.tone]}>{s.text[0]!.toUpperCase() + s.text.slice(1)}</span>
            </li>
          ))}
        </ul>
        {v.reason && <span className={`text-[12px] leading-[1.45] ${v.state === 'failed' || v.state === 'needs-person' || v.state === 'checks-missing' ? 'text-warn' : 'text-ink-3'}`}>{v.reason}</span>}
        {changed && (
          <span ref={changedRef} className="flex items-start gap-1.5 text-[12px] text-warn leading-[1.45]">
            <Icon name="info" size={14} className="mt-px shrink-0" />
            Changed since verified
          </span>
        )}
        <OnceTip id="review.changed-since-verified" anchorRef={changedRef} when={changed} placement="bottom" title="Changed since verified">
          The work changed after it was verified, so it counts as not verified until it is checked again.
        </OnceTip>
      </div>
    </div>
  );
}

/** Review › Verification when the gate does not check this agent: the reason, and its fix when there is one. */
function GateOff({ why, projectId }: { why: GateNotApplying; projectId: string }) {
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Verification">
      <h2 className={`m-0 ${SECTION_LABEL}`}>Verification</h2>
      <EmptyState
        size="compact"
        title="Not verified by oIDE"
        description={why.reason}
        action={
          why.fix === 'trust' ? (
            <Button size={28} variant="secondary" onClick={() => openProjectSettings(projectId, 'project')}>
              Trust this project…
            </Button>
          ) : why.fix === 'settings' ? (
            <Button size={28} variant="secondary" onClick={() => navigate('settings', { section: 'agents' })}>
              Open Verify work before review…
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

/**
 * Whether the worktree changed since the agent was Verified (`verification.changed`): asked when a
 * Verified state shows, and again when the diff or the Verified state changes.
 */
export function useChangedSinceVerified(agent: AgentSummary): boolean {
  // Keyed by the Verified state it answers for: a newer one never shows the previous answer.
  const [changed, setChanged] = useState<{ key: string; changed: boolean } | null>(null);
  const v = agent.verification;
  const key = v?.state === 'verified' ? `${agent.id}:${v.finishedAt ?? ''}:${v.fingerprint ?? ''}` : '';
  const diffKey = agent.diff ? `${agent.diff.files}:${agent.diff.additions}:${agent.diff.deletions}` : '';
  useEffect(() => {
    if (!key) return;
    let live = true;
    invokeOr('verification.changed', { agentId: agent.id }, { changed: false }).then(
      (r) => live && setChanged({ key, changed: r.changed }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [agent.id, key, diffKey]);
  return Boolean(key) && changed?.key === key && changed.changed;
}
