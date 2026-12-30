import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PROJECT_CHECK_LIMITS, type Project, type ProjectCheck, type ProjectScript } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, isDeclined, oide } from '../../lib/bridge';
import { trackChecksSuggestion } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import { EXAMPLE_CHECK, checkIdFromName, rerunFilesErrors, slowCheckHint, suggestChecks } from '../Review/checks';
import { ChecksAcceptBanner, type useProjectChecks } from '../Review/ProjectChecks';
import { GroupHeading, Rd, fullOnPhone, inpSm, inpInvalid, outlineBtn, primaryBtn } from './ui';

/** What `useProjectChecks` returns: the panel reads it (for its "3 checks" chip) and hands it down. */
export type ProjectChecksState = ReturnType<typeof useProjectChecks>;

interface Draft {
  /** React key, stable while the row moves. */
  key: number;
  /** The id on disk; new rows get one from their name when saved. */
  id?: string;
  name: string;
  command: string;
  timeout: string;
  /** `rerunFiles` (wiki verification.md › Rerun only the failing test files): both empty means none. */
  rerunCommand: string;
  rerunReport: string;
  /** Kept as on disk: the editor has no field for it (related tests only after main was merged in, wiki verification.md › Local landing). */
  relatedFiles?: ProjectCheck['relatedFiles'];
}

const L = PROJECT_CHECK_LIMITS;
let nextKey = 1;
const toDraft = (c: ProjectCheck): Draft => ({
  key: nextKey++,
  id: c.id,
  name: c.name,
  command: c.command,
  timeout: String(c.timeoutSec),
  rerunCommand: c.rerunFiles?.command ?? '',
  rerunReport: c.rerunFiles?.report ?? '',
  ...(c.relatedFiles ? { relatedFiles: c.relatedFiles } : {}),
});

/** A new row, with no id until it is saved. */
const newDraft = (c: { name: string; command: string }): Draft => ({ key: nextKey++, name: c.name, command: c.command, timeout: String(L.defaultTimeoutSec), rerunCommand: '', rerunReport: '' });

/** The draft's rerun of failing test files, or none when both fields are empty. */
const hasRerun = (d: Draft) => !!(d.rerunCommand.trim() || d.rerunReport.trim());

/** What keeps a row's rerun part open across a reload: its check id, or its key while it has none. */
const openKey = (d: Draft) => d.id ?? `new-${d.key}`;

/** Why a row cannot be saved, per field (undefined when fine). */
function rowErrors(d: Draft): { name?: string; command?: string; timeout?: string; rerunCommand?: string; rerunReport?: string } {
  const t = Number(d.timeout);
  const rerun = rerunFilesErrors(d.rerunCommand, d.rerunReport);
  return {
    name: !d.name.trim() ? 'Enter a name' : d.name.trim().length > L.maxName ? `At most ${L.maxName} characters` : undefined,
    command: !d.command.trim() ? 'Enter a command' : d.command.length > L.maxCommand ? `At most ${L.maxCommand} characters` : /[\r\n\0]/.test(d.command) ? 'One line only' : undefined,
    timeout: d.timeout.trim() === '' || !Number.isInteger(t) || t < 1 || t > L.maxTimeoutSec ? `1 to ${L.maxTimeoutSec} seconds` : undefined,
    rerunCommand: rerun.command,
    rerunReport: rerun.report,
  };
}

/** The drafts as checks: existing rows keep their id, new rows get a unique one from their name. */
function toChecks(drafts: Draft[]): ProjectCheck[] {
  const taken = new Set(drafts.flatMap((d) => (d.id ? [d.id] : [])));
  return drafts.map((d) => {
    let id = d.id;
    if (!id) {
      id = checkIdFromName(d.name, taken);
      taken.add(id);
    }
    return { id, name: d.name.trim(), command: d.command, timeoutSec: Number(d.timeout), ...(hasRerun(d) ? { rerunFiles: { command: d.rerunCommand, report: d.rerunReport } } : {}), ...(d.relatedFiles ? { relatedFiles: d.relatedFiles } : {}) };
  });
}

const same = (a: Draft[], b: Draft[]) =>
  a.length === b.length &&
  a.every((d, i) => {
    const o = b[i]!;
    return d.id === o.id && d.name === o.name && d.command === o.command && d.timeout === o.timeout && d.rerunCommand === o.rerunCommand && d.rerunReport === o.rerunReport;
  });

/**
 * The person's unsaved rows when another list lands on disk (Add all in the setup list, another window): theirs stay, and
 * the checks that are new there come first, so that saving the edits does not drop them. `before` is the list they edited.
 */
function keepEdits(edits: Draft[], before: Draft[], fresh: Draft[]): Draft[] {
  const like = (a: Draft, b: Draft) => (a.id !== undefined && a.id === b.id) || (a.name.trim() === b.name.trim() && a.command.trim() === b.command.trim());
  const added = fresh.filter((f) => !before.some((b) => like(b, f)) && !edits.some((e) => e.id !== undefined && e.id === f.id));
  // A row they had added but not saved, now on disk: one row, the saved one.
  return [...added, ...edits.filter((e) => e.id !== undefined || !added.some((a) => like(a, e)))];
}

/**
 * Settings › Projects › Checks (ADR 0033): the commands oIDE runs on an agent's worktree, kept in the
 * project's `.oide/checks.json` (main checkout). Trusted projects only. Save writes the file and
 * accepts it (main confirms in a native dialog). The project's own typecheck, lint, test and build
 * scripts are suggested at once while it declares no checks (or an example when it has none of them),
 * and on Suggest from scripts otherwise; adding them only fills the editor. `checks` comes from the
 * project's panel, which shows the count; `onDirtyChange` tells it about unsaved edits, which keep the panel open.
 */
export function ProjectChecksEditor({ project, checks, onDirtyChange }: { project: Project; checks: ProjectChecksState; onDirtyChange?: (dirty: boolean) => void }) {
  const { info, error, reload } = checks;
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const saved = useRef<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [scripts, setScripts] = useState<ProjectScript[] | null>(null);
  const [scriptsError, setScriptsError] = useState<string>();
  /** Suggest from scripts was clicked: its answer shows, also when there is nothing to add. */
  const [asked, setAsked] = useState(false);
  const [loadingScripts, setLoadingScripts] = useState(false);
  const headingId = useId();
  /** Rows whose "Rerun only the failing test files" part is open (collapsed by default), by check id (a new row: its key), so a reload keeps it. */
  const [rerunOpen, setRerunOpen] = useState<ReadonlySet<string>>(() => new Set());

  // A new list from disk replaces the drafts; unsaved edits stay, beside what is new.
  const hash = info?.hash;
  useEffect(() => {
    if (!info) return;
    const fresh = info.checks.map(toDraft);
    const before = saved.current;
    saved.current = fresh;
    setDrafts((cur) => (same(cur, before) ? fresh : keepEdits(cur, before, fresh)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the list on disk changes
  }, [hash]);

  const dirty = !!info && !same(drafts, saved.current);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const readScripts = useCallback(async () => {
    setLoadingScripts(true);
    try {
      setScripts(await invokeOr('scripts.list', { root: project.path }, [] as ProjectScript[]));
      setScriptsError(undefined);
    } catch (err) {
      setScriptsError(ipcErrorMessage(err));
    } finally {
      setLoadingScripts(false);
    }
  }, [project.path]);
  // No checks declared (a file that can't be read is not that): suggest without a click.
  const none = project.trusted && !!info?.trusted && info.checks.length === 0 && info.errors.length === 0;
  useEffect(() => {
    setAsked(false);
    if (none) void readScripts();
  }, [none, readScripts]);

  if (!project.trusted) return <Rd className="block mt-1.5">Checks need a trusted project: oIDE never runs commands from an untrusted one.</Rd>;
  if (error) return <Rd className="block mt-1.5 text-bad">Couldn't read the project's checks: {error}</Rd>;
  if (!info) return null;

  const errors = drafts.map(rowErrors);
  const invalid = errors.some((e) => e.name || e.command || e.timeout || e.rerunCommand || e.rerunReport);
  const toggleRerun = (key: string) =>
    setRerunOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const full = drafts.length >= L.maxChecks;
  const update = (key: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const move = (i: number, by: -1 | 1) =>
    setDrafts((ds) => {
      const j = i + by;
      if (j < 0 || j >= ds.length) return ds;
      const next = [...ds];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const add = (...rows: Array<{ name: string; command: string }>) => setDrafts((ds) => [...ds, ...rows.map(newDraft)].slice(0, L.maxChecks));

  const save = async () => {
    setBusy(true);
    try {
      await oide.invoke('checks.save', { projectId: project.id, checks: toChecks(drafts) });
      // The new list from disk replaces the drafts.
      saved.current = drafts;
      await reload();
      toast(`Saved the checks for ${project.name}`, 'success');
    } catch (err) {
      // Cancel in main's question: the edits stay here, unsaved.
      if (!isDeclined(err)) toast(`Couldn't save the checks: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const suggested = scripts && (none || asked) ? suggestChecks(scripts, drafts) : null;
  const addSuggested = (how: 'one' | 'all', rows: Array<{ name: string; command: string }>) => {
    add(...rows);
    trackChecksSuggestion(how, rows.length, none);
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <GroupHeading
        id={headingId}
        infoLabel="About checks"
        info={
          <>
            Commands oIDE runs in an agent's worktree when it submits for review, or when you click Run checks in Review. Saved in <span className="font-mono">.oide/checks.json</span>. Each runs
            from the worktree's root and is stopped after its timeout.
          </>
        }
      >
        Checks
      </GroupHeading>
      <Rd>
        Commands oIDE runs on an agent's work before review, from <span className="font-mono">.oide/checks.json</span>.
      </Rd>
      {info.fromRef && (
        <Rd>
          The project folder has no <span className="font-mono">.oide/checks.json</span>, so oIDE uses the one committed on <span className="font-mono">{info.fromRef}</span>. Saving here writes it into
          the project folder.
        </Rd>
      )}
      {info.errors.length > 0 && (
        <ul className="list-none m-0 p-0 flex flex-col gap-0.5 text-[12px] text-warn">
          {info.errors.map((e, i) => (
            <li key={i}>
              <span className="font-mono">.oide/checks.json</span>: {e}
            </li>
          ))}
        </ul>
      )}
      <ChecksAcceptBanner projectId={project.id} info={info} onAccepted={reload} />
      {drafts.length === 0 ? (
        <Rd className="text-ink-3">No checks declared for this project.</Rd>
      ) : (
        <ol aria-label={`Checks for ${project.name}`} className="m-0 p-0 list-none flex flex-col gap-2">
          {drafts.map((d, i) => {
            const e = errors[i]!;
            const label = d.name.trim() || `check ${i + 1}`;
            const open = rerunOpen.has(openKey(d));
            const rerunId = `${headingId}-rerun-${d.key}`;
            const rerunErrorId = `${rerunId}-error`;
            const rerunError = dirty && (e.rerunCommand || e.rerunReport) ? [e.rerunCommand && `Rerun command: ${e.rerunCommand}`, e.rerunReport && `Report file: ${e.rerunReport}`].filter(Boolean).join(' · ') : undefined;
            // Only a check whose typical duration is known (a saved one, by id) and whose rerun is not set.
            const slow = slowCheckHint(hasRerun(d) ? { rerunFiles: { command: d.rerunCommand, report: d.rerunReport } } : {}, d.id ? info.typicalMs?.[d.id] : undefined);
            return (
              <li key={d.key} className="flex flex-col gap-1 p-2.5 rounded-md border border-line-3 bg-panel">
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    aria-label={`Name of ${label}`}
                    aria-invalid={e.name ? true : undefined}
                    placeholder="Name (Tests)"
                    maxLength={L.maxName}
                    className={cn(inpSm, 'w-[160px]', fullOnPhone, e.name && dirty && inpInvalid)}
                    value={d.name}
                    onChange={(ev) => update(d.key, { name: ev.target.value })}
                  />
                  <input
                    aria-label={`Command of ${label}`}
                    aria-invalid={e.command ? true : undefined}
                    placeholder="pnpm test"
                    spellCheck={false}
                    maxLength={L.maxCommand}
                    className={cn(inpSm, 'flex-1 min-w-[200px] phone:basis-full font-mono', e.command && dirty && inpInvalid)}
                    value={d.command}
                    onChange={(ev) => update(d.key, { command: ev.target.value.replace(/[\r\n]+/g, ' ') })}
                  />
                  <span className="flex items-center gap-1.5">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={L.maxTimeoutSec}
                      aria-label={`Timeout of ${label} in seconds`}
                      aria-invalid={e.timeout ? true : undefined}
                      className={cn(inpSm, 'w-[76px]', e.timeout && inpInvalid)}
                      value={d.timeout}
                      onChange={(ev) => update(d.key, { timeout: ev.target.value })}
                    />
                    <span className="text-[12px] text-ink-3">s</span>
                  </span>
                  <span className="flex items-center gap-1 phone:ml-auto">
                    <IconBtn icon="arrow-up" label={`Move ${label} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                    <IconBtn icon="arrow-down" label={`Move ${label} down`} disabled={i === drafts.length - 1} onClick={() => move(i, 1)} />
                    <IconBtn icon="trash" label={`Remove ${label}`} onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))} />
                  </span>
                </div>
                {dirty && (e.name || e.command || e.timeout) && <span className="text-[12px] text-bad">{[e.name, e.command, e.timeout && `Timeout: ${e.timeout}`].filter(Boolean).join(' · ')}</span>}
                {slow && <span className="text-[12px] text-warn">{slow}.</span>}
                <div className="flex items-center gap-1.5 min-w-0 phone:flex-wrap">
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={rerunId}
                    aria-label={`Rerun only the failing test files of ${label}`}
                    onClick={() => toggleRerun(openKey(d))}
                    className="inline-flex items-center gap-1 h-[24px] touch:min-h-11 px-1 -ml-1 rounded-[6px] bg-transparent border-0 text-[12px] text-ink-2 hover:text-ink hover:bg-raised"
                  >
                    <Icon name="chevron-right" size={12} className={cn('transition-transform', open && 'rotate-90')} />
                    Rerun only the failing test files
                  </button>
                  {!open && <span className="font-mono text-[11.5px] text-ink-3 truncate phone:whitespace-normal phone:break-all">{hasRerun(d) ? d.rerunCommand : 'not set'}</span>}
                </div>
                {!open && rerunError && <span className="text-[12px] text-bad">{rerunError}</span>}
                {open && (
                  <div id={rerunId} className="flex flex-col gap-1.5 pl-4 phone:pl-0">
                    <Rd>
                      When a test fails, oIDE reruns only the failing test files, one at a time, with this command instead of the whole check. The check's own command writes the report (Vitest JSON
                      or JUnit XML). Clear both to remove it.
                    </Rd>
                    <label className="flex items-center gap-2 phone:flex-wrap phone:gap-y-1 text-[12px] text-ink-3">
                      <span className="w-[96px] phone:w-full shrink-0">Rerun command</span>
                      <input
                        aria-label={`Rerun command of ${label}`}
                        aria-invalid={e.rerunCommand ? true : undefined}
                        aria-describedby={rerunError ? rerunErrorId : undefined}
                        placeholder="pnpm vitest run {files}"
                        spellCheck={false}
                        maxLength={L.maxCommand}
                        className={cn(inpSm, 'flex-1 min-w-[200px] phone:basis-full font-mono', e.rerunCommand && dirty && inpInvalid)}
                        value={d.rerunCommand}
                        onChange={(ev) => update(d.key, { rerunCommand: ev.target.value.replace(/[\r\n]+/g, ' ') })}
                      />
                    </label>
                    <label className="flex items-center gap-2 phone:flex-wrap phone:gap-y-1 text-[12px] text-ink-3">
                      <span className="w-[96px] phone:w-full shrink-0">Report file</span>
                      <input
                        aria-label={`Report file of ${label}`}
                        aria-invalid={e.rerunReport ? true : undefined}
                        aria-describedby={rerunError ? rerunErrorId : undefined}
                        placeholder="test-report.json"
                        spellCheck={false}
                        className={cn(inpSm, 'flex-1 min-w-[200px] phone:basis-full font-mono', e.rerunReport && dirty && inpInvalid)}
                        value={d.rerunReport}
                        onChange={(ev) => update(d.key, { rerunReport: ev.target.value.replace(/[\r\n]+/g, '') })}
                      />
                    </label>
                    {rerunError && (
                      <span id={rerunErrorId} className="text-[12px] text-bad">
                        {rerunError}
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {scriptsError && (none || asked) && <Rd className="text-bad">Couldn't read the project's scripts: {scriptsError}</Rd>}
      {suggested && suggested.length > 0 && <SuggestedChecks checks={suggested} room={L.maxChecks - drafts.length} onAdd={(c) => addSuggested('one', [c])} onAddAll={() => addSuggested('all', suggested)} />}
      {suggested?.length === 0 && asked && !none && <Rd>No typecheck, lint, test or build scripts to add: none found at the project's root, or they are already in the list.</Rd>}
      {suggested?.length === 0 && none && drafts.length === 0 && (
        <div role="group" aria-label="Example of a check" className="flex flex-col gap-1.5 p-2.5 rounded-md border border-dashed border-line-3">
          <Rd>oIDE found no typecheck, lint, test or build scripts at the project's root. Add a check with the command you run yourself, for example:</Rd>
          <span className="flex items-baseline gap-2 flex-wrap text-[12px]">
            <span className="text-ink">{EXAMPLE_CHECK.name}</span>
            <code className="font-mono text-[11.5px] text-ink-2 break-all">{EXAMPLE_CHECK.command}</code>
            <span className="text-ink-3">stopped after {L.defaultTimeoutSec} s</span>
          </span>
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" className={outlineBtn} disabled={full} onClick={() => add({ name: '', command: '' })}>
          Add check
        </button>
        {(!none || scriptsError) && (
          <button
            type="button"
            className={outlineBtn}
            disabled={loadingScripts || full}
            onClick={() => {
              setAsked(true);
              void readScripts();
            }}
          >
            {loadingScripts ? 'Reading scripts…' : 'Suggest from scripts'}
          </button>
        )}
        <button type="button" className={cn(outlineBtn, 'ml-auto')} disabled={!dirty || busy} onClick={() => setDrafts(saved.current)}>
          Discard
        </button>
        <button
          type="button"
          className={primaryBtn}
          disabled={!dirty || invalid || busy}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save checks'}
        </button>
      </div>
      {full && <Rd>A project can declare at most {L.maxChecks} checks.</Rd>}
    </section>
  );
}

/** The project's own scripts as checks to add. Adding only fills the editor: Save asks before anything may run. */
function SuggestedChecks({ checks, room, onAdd, onAddAll }: { checks: Array<{ name: string; command: string }>; room: number; onAdd(c: { name: string; command: string }): void; onAddAll(): void }) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-col gap-2 p-2.5 rounded-md border border-line-3 bg-panel">
      <div className="flex items-center gap-2">
        <span className="flex-1 min-w-0 flex flex-col">
          <span id={titleId} className="text-[12.5px] font-semibold text-ink">
            oIDE found these in your project
          </span>
          <Rd>Nothing runs until you save them and confirm the commands.</Rd>
        </span>
        <button type="button" className={outlineBtn} disabled={room < checks.length} onClick={onAddAll}>
          Add all
        </button>
      </div>
      <ul aria-label="Suggested checks" className="list-none m-0 p-0 flex flex-col gap-1">
        {checks.map((c) => (
          <li key={c.name} className="flex items-center gap-2">
            <span className="w-[80px] shrink-0 text-[12.5px] text-ink">{c.name}</span>
            <code className="flex-1 min-w-0 font-mono text-[11.5px] text-ink-2 break-all">{c.command}</code>
            <button type="button" className={outlineBtn} disabled={room < 1} aria-label={`Add ${c.name}: ${c.command}`} onClick={() => onAdd(c)}>
              Add
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function IconBtn({ icon, label, disabled, onClick }: { icon: 'arrow-up' | 'arrow-down' | 'trash'; label: string; disabled?: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="w-[30px] h-[30px] touch:w-11 touch:h-11 inline-flex items-center justify-center rounded-[7px] border border-line-3 bg-transparent text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-40"
    >
      <Icon name={icon} size={14} />
    </button>
  );
}
