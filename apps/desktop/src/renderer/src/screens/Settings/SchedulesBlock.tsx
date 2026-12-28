/**
 * Settings › Agents › Schedules (ADR 0039, Schedules): every saved schedule on this computer with its
 * project, the goal's first line, the rule in words, the next run, the last run (with a link to its
 * agent), an on/off switch, Run now, Edit and Delete. Page: docs/wiki/pages/schedules.md.
 */
import { useState } from 'react';
import {
  describeRule,
  governorHoldText,
  scheduleLabel,
  scheduleOutcomeText,
  type ScheduleView,
} from '@oide/protocol';
import { Button, Dialog, Toggle } from '@oide/ui';
import { formatWhen, ScheduleDialog } from '../../components/ScheduleDialog';
import { ipcErrorMessage } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { useSchedules } from '../../stores/schedules';
import { toast } from '../../stores/ui';
import { Rd, Sec } from './ui';

export function SchedulesBlock() {
  const list = useSchedules((s) => s.list);
  const [editing, setEditing] = useState<ScheduleView | null>(null);
  const [deleting, setDeleting] = useState<ScheduleView | null>(null);

  return (
    <>
      <Sec>Schedules</Sec>
      <Rd className="block mt-1.5">
        A schedule starts a saved Spawn at set times, as a new agent in its own worktree, on your plan, with
        the same limits as Autopilot. Trusted projects only, never Bypass. Schedules run only while oIDE is
        open: a time missed while oIDE is closed or the computer asleep is skipped, not caught up. For
        always-on, run oIDE in web mode on a server.
      </Rd>
      {list.length === 0 ? (
        <Rd className="block mt-3">
          No schedules yet. In Spawn, describe the work and choose Save as schedule….
        </Rd>
      ) : (
        <ul aria-label="Schedules" className="list-none m-0 mt-3 p-0 flex flex-col gap-2">
          {list.map((s) => (
            <ScheduleRow key={s.id} s={s} onEdit={() => setEditing(s)} onDelete={() => setDeleting(s)} />
          ))}
        </ul>
      )}
      <ScheduleDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title="Edit schedule"
        {...(editing
          ? { initial: editing.rule, edit: { goal: editing.spec.goal, mode: editing.spec.mode } }
          : {})}
        onSave={async (rule, edit) => {
          if (!editing) return;
          const goal = edit?.goal ?? editing.spec.goal;
          // A stand-in title (from the goal) follows the goal; a title of its own stays.
          const title = goal !== editing.spec.goal && editing.spec.autoTitle ? scheduleLabel(goal, 80) : editing.spec.title;
          await useSchedules
            .getState()
            .save({
              id: editing.id,
              spec: { ...editing.spec, goal, title, ...(edit ? { mode: edit.mode } : {}) },
              rule,
              enabled: editing.enabled,
            });
        }}
      />
      {deleting && (
        <ConfirmDelete
          s={deleting}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await useSchedules.getState().remove(deleting.id);
            setDeleting(null);
          }}
        />
      )}
    </>
  );
}

function ScheduleRow({ s, onEdit, onDelete }: { s: ScheduleView; onEdit: () => void; onDelete: () => void }) {
  const project = useProjects((st) => st.list.find((p) => p.id === s.spec.projectId));
  const lastAgent = useAgents((st) => (s.lastRun?.agentId ? st.byId[s.lastRun.agentId] : undefined));
  const [busy, setBusy] = useState(false);
  const label = scheduleLabel(s.spec.goal);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast(ipcErrorMessage(err), 'warning');
    } finally {
      setBusy(false);
    }
  };
  const last = s.lastRun;
  return (
    <li className="rounded-lg border border-line-2 bg-card px-3.5 py-3 flex flex-col gap-1.5">
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex flex-col min-w-0 flex-1">
          <span className="text-[13px] text-ink truncate phone:whitespace-normal phone:wrap-anywhere" title={s.spec.goal.slice(0, 500)}>
            {label}
          </span>
          <span className="text-[12px] text-ink-3 truncate phone:whitespace-normal phone:wrap-anywhere">
            <span className="font-mono">{project?.name ?? 'Project not open'}</span> · {describeRule(s.rule)}
          </span>
        </div>
        <Toggle
          checked={s.enabled}
          disabled={busy}
          aria-label={`${s.enabled ? 'Switch off' : 'Switch on'} the schedule ${label}`}
          onChange={(on) => void run(() => useSchedules.getState().setEnabled(s.id, on))}
        />
      </div>
      <div className="text-[12px] text-ink-2 flex flex-wrap gap-x-4 gap-y-1">
        <span>
          Next: {s.enabled && s.nextRunAt !== undefined ? formatWhen(s.nextRunAt) : 'off'}
          {s.holding && <span className="text-warn"> · waiting: {governorHoldText(s.holding)}</span>}
        </span>
        {last && (
          <span>
            Last:{' '}
            {last.outcome === 'missed' ? null : (
              <>
                {formatWhen(last.at)}
                {last.manual ? ' (Run now)' : ''} ·{' '}
              </>
            )}
            <span className={last.outcome === 'started' ? '' : 'text-warn'} title={last.outcome === 'missed' ? scheduleOutcomeText(last) : undefined}>
              {last.outcome === 'missed' ? `Missed ${formatWhen(last.at)}` : scheduleOutcomeText(last)}
            </span>
            {last.agentId &&
              (lastAgent ? (
                <>
                  {' · '}
                  <a
                    href={`#agent-${last.agentId}`}
                    className="text-link"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('focus', { agentId: last.agentId! });
                    }}
                  >
                    Open its agent
                  </a>
                </>
              ) : (
                ' · its agent is archived'
              ))}
          </span>
        )}
      </div>
      <div className="flex gap-2 pt-0.5">
        <Button
          size={28}
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const agentId = await useSchedules.getState().runNow(s.id);
              toast('The schedule started its agent.', 'info', { agentId });
            })
          }
        >
          Run now
        </Button>
        <Button size={28} disabled={busy} onClick={onEdit}>
          Edit
        </Button>
        <Button size={28} variant="ghost" disabled={busy} onClick={onDelete}>
          Delete
        </Button>
      </div>
    </li>
  );
}

function ConfirmDelete({
  s,
  onClose,
  onConfirm,
}: {
  s: ScheduleView;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [error, setError] = useState<string>();
  return (
    <Dialog
      open
      onClose={onClose}
      title="Delete this schedule?"
      description={`"${scheduleLabel(s.spec.goal, 60)}" will not run again. Agents it started stay on the Agents screen.`}
      width={440}
      footer={
        <>
          <Button size={32} onClick={onClose}>
            Keep it
          </Button>
          <Button
            size={32}
            variant="danger"
            onClick={() => void onConfirm().catch((err) => setError(ipcErrorMessage(err)))}
          >
            Delete
          </Button>
        </>
      }
    >
      {error && (
        <p role="alert" className="m-0 px-5 py-3 text-[12.5px] text-bad">
          {error}
        </p>
      )}
    </Dialog>
  );
}
