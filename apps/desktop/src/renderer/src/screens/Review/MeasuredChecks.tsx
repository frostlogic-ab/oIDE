import { useEffect, useRef, useState } from 'react';
import type { AgentSummary, ChecksRun, ChecksRunCheck } from '@oide/protocol';
import { Badge, Button, EmptyState, Icon, Spinner } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { openProjectSettings } from '../../lib/projectSettings';
import { toast } from '../../stores/ui';
import { OnceTip } from '../../components/OnceTip';
import { agentWorking, checkFinished, formatDuration, hasOwnWorktree, runActive } from './checks';
import { GateBatchNote } from './GateBatchNote';
import { ChecksAcceptBanner, useProjectChecks } from './ProjectChecks';

const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';
const NOTE = 'text-[12.5px] text-ink-3 leading-[1.45]';
const LINK = 'bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12.5px]';

/**
 * Review › "Checks oIDE ran" (ADR 0033): the project's own check commands, run by oIDE on this agent's
 * worktree (on submit, or with Run checks). One row per check with its result and duration, its
 * output on demand (plain text), Run / Run again / Cancel, a note when the worktree changed since,
 * and the accept banner when the project's list is not accepted on this computer.
 */
export function MeasuredChecks({ agent }: { agent: AgentSummary }) {
  const run = agent.checksRun;
  const own = hasOwnWorktree(agent);
  const { info, reload } = useProjectChecks(own ? agent.projectId : undefined);
  const changed = useChangedSinceRun(agent, run);
  // Main says the list changed (or was accepted elsewhere) while this run waits: show the list as it is now.
  const waitsForAccept = run?.state === 'queued' && run.waiting === 'accept';
  const wasWaiting = useRef(waitsForAccept);
  useEffect(() => {
    if (wasWaiting.current === waitsForAccept) return;
    wasWaiting.current = waitsForAccept;
    void reload();
  }, [waitsForAccept, reload]);
  const [busy, setBusy] = useState<'run' | 'cancel' | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  if (agent.artifactId) return null;

  const heading = (
    <h2 ref={headingRef} className={`m-0 ${SECTION_LABEL}`}>
      Checks oIDE ran
    </h2>
  );
  if (!own)
    return (
      <div className="flex flex-col gap-2">
        {heading}
        <span className={NOTE}>oIDE runs the project's checks in agent worktrees only; this agent works in the project folder.</span>
      </div>
    );

  const active = runActive(run);
  const working = agentWorking(agent);
  const declared = info?.trusted ? info.checks.length : 0;
  const ready = Boolean(info?.trusted && info.accepted && declared > 0);
  const reason = working ? `${agent.title} is still working. Run the checks once it stops or submits for review.` : undefined;

  const start = async () => {
    setBusy('run');
    try {
      await oide.invoke('checks.run', { agentId: agent.id });
    } catch (err) {
      toast(`Couldn't run the checks: ${ipcErrorMessage(err)}`, 'error');
      void reload();
    } finally {
      setBusy(null);
    }
  };
  const cancel = async () => {
    setBusy('cancel');
    try {
      await oide.invoke('checks.cancel', { agentId: agent.id });
    } catch (err) {
      toast(`Couldn't cancel the checks: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {heading}
      <OnceTip id="review.checks" anchorRef={headingRef} when={Boolean(run?.checks.some(checkFinished))} placement="left" title="Checked by oIDE">
        oIDE ran your project's check commands on this worktree itself. These are real exit codes, not the agent's report.
      </OnceTip>
      {info && !info.trusted && (
        <span className={NOTE}>
          Checks never run in untrusted projects. Trust this project in{' '}
          <button type="button" className={LINK} onClick={() => openProjectSettings(agent.projectId, 'project')}>
            Settings › Projects
          </button>{' '}
          to run them.
        </span>
      )}
      {info?.trusted && declared === 0 && !run && (
        <EmptyState
          size="compact"
          icon="check"
          title="No checks declared"
          description="Declare your check commands and oIDE runs them on every submit."
          action={
            <Button size={28} variant="secondary" onClick={() => openProjectSettings(agent.projectId, 'checks')}>
              Declare checks…
            </Button>
          }
        />
      )}
      {info && info.errors.length > 0 && (
        <ul className="list-none m-0 p-0 flex flex-col gap-0.5 text-[12px] text-warn">
          {info.errors.map((e, i) => (
            <li key={i}>
              <span className="font-mono">.oide/checks.json</span>: {e}
            </li>
          ))}
        </ul>
      )}
      {info && <ChecksAcceptBanner projectId={agent.projectId} info={info} onAccepted={reload} />}

      {run && (
        <>
          {run.state === 'queued' &&
            (run.waiting === 'accept' ? (
              <span className="text-[12.5px] text-warn leading-[1.45]">
                {run.firstAccept
                  ? "The project's checks are not accepted yet: accept them above. This run then starts on its own with the list below."
                  : "The project's checks changed: accept them above. This run then starts on its own with the new list below."}
              </span>
            ) : run.failedBatch || run.waiting === 'batch' ? null : run.waiting === 'machine' ? (
              <span className={NOTE}>Checks waiting for the machine: the CPU is busy, or agents are working, so oIDE runs one check run at a time. They start on their own.</span>
            ) : (
              <span className={NOTE}>Waiting for a free slot (oIDE runs checks for at most 2 agents at once).</span>
            ))}
          <GateBatchNote agent={agent} run={run} />
          {run.state === 'cancelled' && <span className={NOTE}>This run was cancelled.</span>}
          {run.state === 'done' && run.environment === 'setup' ? (
            <span className={NOTE}>
              oIDE could not install this worktree's dependencies again before the checks, so none ran. That looks like the machine, not the code: the gate runs them again later.
            </span>
          ) : run.state === 'done' && run.environment && (
            <span className={NOTE}>
              These failures look like an overloaded machine, not the code ({run.environment === 'timeout' ? 'a check hit its timeout' : run.environment === 'slow' ? 'it took more than twice its usual time' : 'only timeouts, locked files or test workers that could not start'}).
            </span>
          )}
          <ul className="list-none m-0 p-0 flex flex-col gap-2" aria-label="Checks oIDE ran">
            {run.setup && <RunRow key={`${run.startedAt}-setup`} agentId={agent.id} check={setupRow(run.setup)} load={() => oide.invoke('checks.setupOutput', { agentId: agent.id })} />}
            {run.checks.map((c) => (
              <RunRow key={`${run.startedAt}-${c.id}`} agentId={agent.id} check={c} />
            ))}
          </ul>
          {changed && !active && (
            <span className="flex items-start gap-1.5 text-[12px] text-warn leading-[1.45]">
              <Icon name="info" size={14} className="mt-px shrink-0" />
              Changed since these checks ran. Run them again to check the current work.
            </span>
          )}
        </>
      )}

      {active ? (
        <Button variant="danger" size={28} className="self-start" icon="stop" loading={busy === 'cancel'} onClick={() => void cancel()}>
          Cancel
        </Button>
      ) : (
        ready && (
          <>
            <Button
              variant="secondary"
              size={28}
              className="self-start"
              icon={run ? 'refresh' : 'play'}
              loading={busy === 'run'}
              disabled={working}
              {...(reason ? { 'aria-describedby': `checks-run-reason-${agent.id}` } : {})}
              onClick={() => void start()}
            >
              {run ? 'Run again' : 'Run checks'}
            </Button>
            {reason && (
              <span id={`checks-run-reason-${agent.id}`} className="text-[11.5px] text-ink-3 leading-[1.45]">
                {reason}
              </span>
            )}
          </>
        )
      )}
    </div>
  );
}

/**
 * Whether the worktree changed since the last finished run (`checks.changed`): asked when a finished
 * run shows, and again when the diff or the run changes.
 */
function useChangedSinceRun(agent: AgentSummary, run: ChecksRun | undefined): boolean {
  // Keyed by the run it answers for: a newer run never shows the previous run's answer.
  const [changed, setChanged] = useState<{ run: string; changed: boolean } | null>(null);
  const finished = run && !runActive(run) ? `${agent.id}:${run.startedAt}:${run.finishedAt ?? ''}:${run.state}` : '';
  const diffKey = agent.diff ? `${agent.diff.files}:${agent.diff.additions}:${agent.diff.deletions}` : '';
  useEffect(() => {
    if (!finished) return;
    let live = true;
    invokeOr('checks.changed', { agentId: agent.id }, { changed: false }).then(
      (r) => live && setChanged({ run: finished, changed: r.changed }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [agent.id, finished, diffKey]);
  return Boolean(finished) && changed?.run === finished && changed.changed;
}

const STATUS: Record<ChecksRunCheck['status'], { label: string; className: string }> = {
  pending: { label: 'Waiting', className: 'text-ink-3' },
  running: { label: 'Running', className: 'text-ink-2' },
  passed: { label: 'Passed', className: 'text-ink' },
  flaky: { label: 'Flaky', className: 'text-ink' },
  failed: { label: 'Failed', className: 'text-bad' },
  'timed-out': { label: 'Timed out', className: 'text-bad' },
  cancelled: { label: 'Cancelled', className: 'text-ink-3' },
};

function StatusIcon({ status }: { status: ChecksRunCheck['status'] }) {
  const label = STATUS[status].label;
  switch (status) {
    case 'passed':
      return <Icon name="check" size={16} className="text-ok shrink-0" title={label} />;
    case 'flaky':
      return <Icon name="check" size={16} className="text-warn shrink-0" title={label} />;
    case 'failed':
      return <Icon name="close" size={16} className="shrink-0" title={label} />;
    case 'timed-out':
      return <Icon name="alert-circle" size={16} className="shrink-0" title={label} />;
    case 'running':
      return <Spinner size={14} label={label} className="w-4 justify-center shrink-0" />;
    case 'cancelled':
      return <Icon name="stop" size={16} className="shrink-0" title={label} />;
    case 'pending':
      return <Icon name="more" size={16} className="shrink-0" title={label} />;
  }
}

type Output = { text: string; truncated: boolean };

/** Dependencies before checks: the setup oIDE ran first, shown as a row above the checks. */
function setupRow(s: NonNullable<ChecksRun['setup']>): ChecksRunCheck {
  return {
    id: 'setup',
    name: s.why === 'modules' ? 'Updating dependencies (node_modules missing)' : 'Updating dependencies (lockfile changed)',
    status: s.status,
    ...(s.exitCode !== undefined ? { exitCode: s.exitCode } : {}),
    ...(s.durationMs !== undefined ? { durationMs: s.durationMs } : {}),
  };
}

/**
 * What the gate's rerun of a failed check showed ("Failed, then passed on a rerun"), when it ran one;
 * a rerun of only the failing test files says how many ("Failed, then its 3 failing files passed on their own").
 */
function rerunNote(c: ChecksRunCheck): string | undefined {
  if (!c.firstTry) return undefined;
  const n = c.rerunFiles?.length ?? 0;
  const what = n ? `its ${n} failing ${n === 1 ? 'file' : 'files'}` : undefined;
  const own = n === 1 ? 'on its own' : 'on their own';
  if (c.status === 'flaky') return what ? `Failed, then ${what} passed ${own}` : 'Failed, then passed on a rerun';
  if (c.status === 'running') return what ? `failed, running ${what} again…` : 'failed, running it again…';
  if (c.status === 'failed' || c.status === 'timed-out') return what ? `failed again when ${what} ran ${own}` : 'failed again on a rerun';
  return undefined;
}

/**
 * Why a carried check did not run: a fix round's "Passed in round N, not run again", or a delta round's (a resubmit after a
 * review send-back or a conflict round) "Passed on 1a2b3c4, not affected by this change".
 */
function carriedNote(c: NonNullable<ChecksRunCheck['carried']>): string {
  if (!c.unaffected) return `Passed in round ${c.round}, not run again`;
  return c.on ? `Passed on ${c.on.slice(0, 7)}, not affected by this change` : `Passed in round ${c.round}, not affected by this change`;
}

/**
 * One check of the run: icon, name, result detail and duration; View output for finished ones. A check
 * the gate ran a second time shows both outputs (first try, then rerun); a flaky one has a Flaky chip. A check a
 * fix round carried says "Passed in round N, not run again" beside that run's duration, and its output is that run's. A
 * check that ran only its related tests on a recheck after main was merged in says "14 related files (main merged in)".
 */
function RunRow({ agentId, check: c, load }: { agentId: string; check: ChecksRunCheck; load?: () => Promise<Output> }) {
  const [output, setOutput] = useState<{ state: 'loading' } | { state: 'error'; message: string } | ({ state: 'ok'; first?: Output } & Output) | null>(null);
  const finished = checkFinished(c);
  const detail = [
    c.status === 'pending' ? 'waiting' : c.status === 'running' ? (c.firstTry ? undefined : 'running…') : c.status === 'timed-out' ? 'timed out' : c.status === 'cancelled' ? 'cancelled' : undefined,
    rerunNote(c),
    c.related?.why === 'merged-in' ? `${c.related.files} related ${c.related.files === 1 ? 'file' : 'files'} (main merged in)` : undefined,
    c.status === 'failed' && c.exitCode !== undefined ? `exit code ${c.exitCode}` : undefined,
    c.durationMs !== undefined && c.status !== 'running' && c.status !== 'pending' && !c.carried ? formatDuration(c.durationMs) : undefined,
  ].filter(Boolean);
  // A fix round reran only the failed checks, or a delta round only what its change affects: this one kept its earlier
  // pass (on its own line, so the name keeps its room).
  const carried = c.carried ? [carriedNote(c.carried), ...(c.durationMs !== undefined ? [formatDuration(c.durationMs)] : [])].join(' · ') : undefined;
  const related = c.related?.why === 'delta' ? `Ran only on the ${c.related.files} file${c.related.files === 1 ? '' : 's'} changed since the checks last passed` : undefined;
  const outputId = `check-output-${agentId}-${load ? 'setup-step' : c.id}`;

  const toggle = async () => {
    if (output) {
      setOutput(null);
      return;
    }
    setOutput({ state: 'loading' });
    try {
      const r: Output & { first?: Output } = load ? await load() : await oide.invoke('checks.output', { agentId, checkId: c.id });
      setOutput({ state: 'ok', text: r.text, truncated: r.truncated, ...(r.first ? { first: r.first } : {}) });
    } catch (err) {
      setOutput({ state: 'error', message: ipcErrorMessage(err) });
    }
  };

  return (
    <li className="flex flex-col gap-1.5 min-w-0">
      <div className={`flex phone:flex-wrap gap-2 phone:gap-y-0 items-center min-w-0 ${STATUS[c.status].className}`}>
        <StatusIcon status={c.status} />
        <span className="min-w-0 truncate" title={c.name}>
          {c.name}
        </span>
        {c.status === 'flaky' && (
          <Badge tone="warn" title="It failed, then passed when oIDE ran it once more on the same work. It counts as passed.">
            Flaky
          </Badge>
        )}
        {detail.length > 0 && <span className="text-ink-3 text-[12px] whitespace-nowrap phone:whitespace-normal">· {detail.join(' · ')}</span>}
        {finished && (
          <button
            type="button"
            className="ml-auto shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline text-[12px] cursor-pointer touch:min-h-11"
            aria-expanded={output !== null}
            aria-controls={outputId}
            aria-label={`${output ? 'Hide' : 'View'} output of ${c.name}`}
            onClick={() => void toggle()}
          >
            {output ? 'Hide output' : 'View output'}
          </button>
        )}
      </div>
      {carried && <span className="pl-6 text-[12px] text-ink-3">{carried}</span>}
      {related && <span className="pl-6 text-[12px] text-ink-3">{related}</span>}
      {c.firstTry && c.rerunFiles && c.rerunFiles.length > 0 && (
        <div className="pl-6 flex flex-col gap-0.5 min-w-0 text-[12px] text-ink-3">
          <span>Ran again on their own, one at a time:</span>
          <ul aria-label={`Files ${c.name} ran again`} className="m-0 p-0 list-none flex flex-col gap-0.5 min-w-0">
            {c.rerunFiles.map((f) => (
              <li key={f} className="font-mono text-[11.5px] text-ink-2 truncate" title={f}>
                {f}
              </li>
            ))}
          </ul>
        </div>
      )}
      {output && (
        <div id={outputId} className="flex flex-col gap-1">
          {output.state === 'loading' && <span className="text-[12px] text-ink-3">Loading the output…</span>}
          {output.state === 'error' && <span className="text-[12px] text-bad">Couldn't load the output: {output.message}</span>}
          {output.state === 'ok' &&
            (output.first ? (
              <>
                <OutputBlock name={c.name} heading={c.firstTry?.status === 'timed-out' ? 'First try (timed out)' : 'First try (failed)'} out={output.first} />
                <OutputBlock name={c.name} heading={`${c.rerunFiles?.length ? 'Rerun of the failing files' : 'Rerun'}${c.status === 'flaky' ? ' (passed)' : ''}`} out={output} />
              </>
            ) : (
              <OutputBlock name={c.name} out={output} />
            ))}
        </div>
      )}
    </li>
  );
}

/** One output, as plain text: whatever the command printed, never HTML or markdown. */
function OutputBlock({ name, heading, out }: { name: string; heading?: string; out: Output }) {
  return (
    <>
      {heading && <span className="text-[11.5px] font-semibold text-ink-2">{heading}</span>}
      {out.truncated && <span className="text-[11.5px] text-ink-3">Showing the last 64 KB</span>}
      <pre
        tabIndex={0}
        aria-label={heading ? `Output of ${name}, ${heading.toLowerCase()}` : `Output of ${name}`}
        className="m-0 p-2.5 rounded-md bg-chrome border border-line-2 font-mono text-[11.5px] leading-[1.5] text-ink-2 whitespace-pre-wrap break-all max-h-[320px] phone:max-h-[calc(var(--app-height)*0.4)] overflow-auto"
      >
        {out.text || '(no output)'}
      </pre>
    </>
  );
}
