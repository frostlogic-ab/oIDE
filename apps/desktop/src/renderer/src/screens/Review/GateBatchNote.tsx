import type { ReactNode } from 'react';
import { gateBatchResult, gateBatchResultText, gateBatchStepText, type AgentSummary, type ChecksRun } from '@oide/protocol';
import { useAgents } from '../../stores/agents';
import { navigate } from '../../stores/router';

const NOTE = 'text-[12.5px] text-ink-3 leading-[1.45]';

/** What the gate found out about a failure of this work alone, after the sentence that names the run. */
const WHOSE = {
  own: ', and main does not fail the same way, so the failure is its own.',
  main: ". Main fails the same checks, so the failure is main's, not this agent's.",
  unknown: '. Whose failure it is, is not settled: see Verification.',
  pending: '. oIDE is finding out whether main fails the same checks.',
} as const;

const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/**
 * Review › Checks oIDE ran, for a run that is part of a gate batch (ADR 0050): what is going on or how it ended for
 * this agent ("Passed together with 2 others", "Failed when checked on its own" and whose failure the gate found it to be,
 * "Passed with 1 other; the failure was Add search's"), the other members as links, and the stacked commit the checks ran on. Nothing for any other run.
 */
export function GateBatchNote({ agent, run }: { agent: AgentSummary; run: ChecksRun }) {
  const byId = useAgents((s) => s.byId);
  const step = gateBatchStepText(run);
  const result = gateBatchResult(run, agent.id);
  const titleOf = (id: string) => byId[id]?.title;
  if (run.state === 'queued' && run.waiting === 'batch' && step && !run.failedBatch)
    return <span className={NOTE}>{step[0]!.toUpperCase() + step.slice(1)}, so oIDE can check them together in one run. It starts on its own.</span>;
  // Fast checks first: one failed alone, so this work never joined a batch and the slow checks did not run.
  if (run.fastOnly && run.state === 'done') return <span className={NOTE}>Only the fast checks ran, on this agent's work alone. The others run once these pass.</span>;
  if (!step && !result) return null;
  const whose = result?.kind === 'failed' ? result.whose : undefined;
  const others = (ids: readonly string[] | undefined) => (ids ?? []).filter((id) => id !== agent.id);
  const now = others(run.batch?.members ?? run.together);
  const before = others(run.failedBatch?.members);
  return (
    <div role="group" aria-label="Checked together" className="flex flex-col gap-1.5 p-3 rounded-lg bg-card border border-line-2 text-[12.5px] leading-[1.45] text-ink-2" data-testid="gate-batch">
      <span className={whose === 'own' ? 'text-bad' : result ? 'text-ink' : undefined}>
        {result ? gateBatchResultText(result, titleOf) : run.failedBatch ? 'Finding which change failed' : `Being checked ${step}`}
      </span>
      {whose && (
        <span className={NOTE}>
          The run of {clock(run.startedAt)} below had only this agent's work on it{WHOSE[whose]}
        </span>
      )}
      {!!run.pre?.length && (run.together || run.batch) && <span className={NOTE}>{run.pre.map((c) => c.name).join(', ')} passed on this agent's work alone first. The rows below are from all of it together.</span>}
      {now.length > 0 && (
        <Members label={run.batch ? 'Checked with' : 'Together with'} ids={now} titleOf={titleOf}>
          {run.batch && <Commit sha={run.batch.sha} />}
        </Members>
      )}
      {run.failedBatch && before.length > 0 && (
        <Members label="The batch that failed, with" ids={before} titleOf={titleOf}>
          <Commit sha={run.failedBatch.sha} />
        </Members>
      )}
    </div>
  );
}

function Commit({ sha }: { sha: string }) {
  return (
    <span className="text-[12px] text-ink-3">
      On the stacked commit{' '}
      <span className="font-mono text-ink-2" title={sha}>
        {sha.slice(0, 7)}
      </span>
    </span>
  );
}

/** The members as links to their agents; one that left the Wall has no link. */
function Members({ label, ids, titleOf, children }: { label: string; ids: string[]; titleOf: (id: string) => string | undefined; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="text-[12px] text-ink-3">{label}:</span>
      <ul aria-label={label} className="m-0 p-0 list-none flex flex-col gap-0.5 min-w-0">
        {ids.map((id) => {
          const title = titleOf(id);
          return (
            <li key={id} className="flex min-w-0">
              {title ? (
                <a
                  href={`#focus/${id}`}
                  title={title}
                  className="truncate text-link hover:text-link-hover hover:underline no-underline"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('focus', { agentId: id });
                  }}
                >
                  {title}
                </a>
              ) : (
                <span className="text-ink-3">An agent no longer on the Agents screen</span>
              )}
            </li>
          );
        })}
      </ul>
      {children}
    </div>
  );
}
