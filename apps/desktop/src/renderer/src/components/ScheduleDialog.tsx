/**
 * The time rule of a schedule (ADR 0039, Schedules): daily at HH:MM, on chosen weekdays at HH:MM, or
 * every N hours. Opened from Spawn (Save as schedule…) and from Settings › Agents › Schedules (Edit,
 * which also edits the goal and the mode). Main validates again and refuses Bypass. Page:
 * docs/wiki/pages/schedules.md.
 */
import { useEffect, useId, useState } from 'react';
import {
  describeRule,
  nextRunAfter,
  PERMISSION_MODE_LABELS,
  ScheduleRule,
  type PermissionMode,
  type ScheduleRuleInput,
} from '@oide/protocol';
import { Button, Dialog, SegmentedControl, cn } from '@oide/ui';
import { ipcErrorMessage } from '../lib/bridge';

type Kind = ScheduleRule['kind'];

/** Monday first, as people read a week; values are `Date.getDay()` numbers. */
const DAYS: Array<{ day: number; short: string; long: string }> = [
  { day: 1, short: 'Mon', long: 'Monday' },
  { day: 2, short: 'Tue', long: 'Tuesday' },
  { day: 3, short: 'Wed', long: 'Wednesday' },
  { day: 4, short: 'Thu', long: 'Thursday' },
  { day: 5, short: 'Fri', long: 'Friday' },
  { day: 6, short: 'Sat', long: 'Saturday' },
  { day: 0, short: 'Sun', long: 'Sunday' },
];

const KIND_OPTIONS: Array<{ value: Kind; label: string }> = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'On chosen days' },
  { value: 'hours', label: 'Every N hours' },
];

const SCHEDULE_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto'];

const inp =
  'h-[34px] px-2.5 rounded-md border border-line-3 bg-card text-ink text-[13px] outline-none focus:border-accent box-border min-w-0 touch:min-h-11';
const LBL = 'text-[12px] font-semibold text-ink-2';

export interface ScheduleEdit {
  goal: string;
  mode: PermissionMode;
}

/** When the next run would be, in words ("Tue 3 Mar, 02:00"). */
export function formatWhen(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const sameDay = new Date(now).toDateString() === d.toDateString();
  if (sameDay) return `Today, ${time}`;
  if (new Date(now + 86_400_000).toDateString() === d.toDateString()) return `Tomorrow, ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

export function ScheduleDialog({
  open,
  onClose,
  title,
  initial,
  edit,
  onSave,
  saveLabel = 'Save schedule',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  initial?: ScheduleRuleInput;
  /** Edit also changes the goal and the mode (Settings). */
  edit?: ScheduleEdit;
  onSave: (rule: ScheduleRule, edit?: ScheduleEdit) => Promise<void>;
  saveLabel?: string;
}) {
  const [kind, setKind] = useState<Kind>(initial?.kind ?? 'weekdays');
  const [time, setTime] = useState(initial && initial.kind !== 'hours' ? initial.time : '02:00');
  const [days, setDays] = useState<number[]>(initial?.kind === 'weekdays' ? initial.days : [1, 2, 3, 4, 5]);
  const [every, setEvery] = useState(initial?.kind === 'hours' ? String(initial.every) : '6');
  const [goal, setGoal] = useState(edit?.goal ?? '');
  const [mode, setMode] = useState<PermissionMode>(edit?.mode ?? 'auto');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const timeId = useId();
  const everyId = useId();
  const daysId = useId();
  const goalId = useId();
  const modeId = useId();
  const noteId = useId();
  const formId = useId();

  useEffect(() => {
    if (!open) return;
    setKind(initial?.kind ?? 'weekdays');
    setTime(initial && initial.kind !== 'hours' ? initial.time : '02:00');
    setDays(initial?.kind === 'weekdays' ? initial.days : [1, 2, 3, 4, 5]);
    setEvery(initial?.kind === 'hours' ? String(initial.every) : '6');
    setGoal(edit?.goal ?? '');
    setMode(edit?.mode ?? 'auto');
    setError(undefined);
    setBusy(false);
    // Only when it opens: a draft the person is editing is theirs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const raw: ScheduleRuleInput =
    kind === 'hours'
      ? { kind, every: Number(every) }
      : kind === 'daily'
        ? { kind, time }
        : { kind, days, time };
  const parsed = ScheduleRule.safeParse(raw);
  const ruleError = parsed.success ? undefined : (parsed.error.issues[0]?.message ?? 'Not a valid time rule');
  const goalError = edit && !goal.trim() ? 'Describe what the agent should do.' : undefined;
  const now = Date.now();
  const preview = parsed.success
    ? `${describeRule(parsed.data)} · next ${formatWhen(nextRunAfter(parsed.data, now, now), now)}`
    : undefined;

  const save = async () => {
    if (!parsed.success || goalError || busy) {
      setError(ruleError ?? goalError);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await onSave(parsed.data, edit ? { goal: goal.trim(), mode } : undefined);
      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title={title}
      width={480}
      position="center"
      showClose
      description={<span id={noteId}>Each run is a new agent in its own worktree, on your plan.</span>}
      footer={
        // The actions stay in view above the keyboard while the form scrolls. The padding lines them up with it.
        <div className="flex justify-end gap-2 flex-1 px-5 pt-1.5 pb-4 phone:p-0 phone:*:flex-1">
          <Button size={32} onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="primary" type="submit" form={formId} disabled={busy || !!ruleError || !!goalError}>
            {busy ? 'Saving…' : saveLabel}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        // The dialog has a padding of its own: on a phone that one is enough.
        className="flex flex-col gap-4 px-5 pt-4 phone:p-0"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {edit && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={goalId} className={LBL}>
              Goal
            </label>
            <textarea
              id={goalId}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              rows={4}
              className={cn(inp, 'h-auto py-2 resize-y font-[inherit]')}
            />
          </div>
        )}
        {edit && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={modeId} className={LBL}>
              Mode
            </label>
            <select
              id={modeId}
              value={mode}
              onChange={(e) => setMode(e.target.value as PermissionMode)}
              className={cn(inp, 'w-56 phone:w-full')}
            >
              {SCHEDULE_MODES.map((m) => (
                <option key={m} value={m}>
                  {PERMISSION_MODE_LABELS[m]}
                </option>
              ))}
            </select>
          </div>
        )}
        <SegmentedControl
          label="When it runs"
          variant="inset"
          size={28}
          // The three share a phone's width, so none has to be scrolled to.
          className="phone:flex phone:*:flex-auto phone:*:px-1.5"
          options={KIND_OPTIONS}
          value={kind}
          onChange={setKind}
        />
        {kind === 'weekdays' && (
          <fieldset className="m-0 p-0 border-0 flex flex-col gap-1.5">
            <legend id={daysId} className={cn(LBL, 'mb-1.5')}>
              Days
            </legend>
            <div className="flex flex-wrap gap-1.5 phone:grid phone:grid-cols-4">
              {DAYS.map((d) => {
                const on = days.includes(d.day);
                return (
                  <button
                    key={d.day}
                    type="button"
                    aria-pressed={on}
                    aria-label={d.long}
                    onClick={() => setDays(on ? days.filter((x) => x !== d.day) : [...days, d.day])}
                    className={cn(
                      'h-[30px] min-w-[44px] px-2 rounded-md border text-[12.5px] touch:min-h-11',
                      on
                        ? 'border-accent bg-selected text-ink'
                        : 'border-line-3 bg-transparent text-ink-3 hover:text-ink',
                    )}
                  >
                    {d.short}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        {kind !== 'hours' ? (
          <div className="flex items-center gap-2.5">
            <label htmlFor={timeId} className={LBL}>
              At
            </label>
            <input
              id={timeId}
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className={cn(inp, 'w-28 touch:w-36 font-mono')}
              required
            />
            <span className="text-[12px] text-ink-3">local time</span>
          </div>
        ) : (
          <div className="flex items-center gap-2.5">
            <label htmlFor={everyId} className={LBL}>
              Every
            </label>
            <input
              id={everyId}
              type="number"
              inputMode="numeric"
              min={1}
              max={168}
              value={every}
              onChange={(e) => setEvery(e.target.value)}
              className={cn(inp, 'w-20')}
            />
            <span className="text-[12px] text-ink-3">hours, counted from now</span>
          </div>
        )}
        {preview && <span className="text-[12.5px] text-ink-2">{preview}</span>}
        <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
          The same limits as Autopilot hold it back. It runs only while oIDE is open: a time missed while oIDE
          is closed or the computer asleep is skipped, not caught up. For always-on, run oIDE in web mode on a
          server.
        </p>
        {error && (
          <p role="alert" className="m-0 text-[12.5px] text-bad">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
