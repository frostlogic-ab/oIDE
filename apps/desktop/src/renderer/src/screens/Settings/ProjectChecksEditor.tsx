import { useEffect, useId, useRef, useState } from 'react';
import { PROJECT_CHECK_LIMITS, type Project, type ProjectCheck, type ProjectScript } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { checkIdFromName, suggestChecks } from '../Review/checks';
import { ChecksAcceptBanner, type useProjectChecks } from '../Review/ProjectChecks';
import { GroupHeading, Rd, inpSm, inpInvalid, outlineBtn } from './ui';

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
  /** Kept as on disk: the editor has no field for it (wiki verification.md). */
  rerunFiles?: ProjectCheck['rerunFiles'];
  /** Kept as on disk too (related tests only after main was merged in, wiki verification.md › Local landing). */
  relatedFiles?: ProjectCheck['relatedFiles'];
}

const L = PROJECT_CHECK_LIMITS;
let nextKey = 1;
const toDraft = (c: ProjectCheck): Draft => ({ key: nextKey++, id: c.id, name: c.name, command: c.command, timeout: String(c.timeoutSec), ...(c.rerunFiles ? { rerunFiles: c.rerunFiles } : {}), ...(c.relatedFiles ? { relatedFiles: c.relatedFiles } : {}) });

/** Why a row cannot be saved, per field (undefined when fine). */
function rowErrors(d: Draft): { name?: string; command?: string; timeout?: string } {
  const t = Number(d.timeout);
  return {
    name: !d.name.trim() ? 'Enter a name' : d.name.trim().length > L.maxName ? `At most ${L.maxName} characters` : undefined,
    command: !d.command.trim() ? 'Enter a command' : d.command.length > L.maxCommand ? `At most ${L.maxCommand} characters` : /[\r\n\0]/.test(d.command) ? 'One line only' : undefined,
    timeout: d.timeout.trim() === '' || !Number.isInteger(t) || t < 1 || t > L.maxTimeoutSec ? `1 to ${L.maxTimeoutSec} seconds` : undefined,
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
    return { id, name: d.name.trim(), command: d.command, timeoutSec: Number(d.timeout), ...(d.rerunFiles ? { rerunFiles: d.rerunFiles } : {}), ...(d.relatedFiles ? { relatedFiles: d.relatedFiles } : {}) };
  });
}

const same = (a: Draft[], b: Draft[]) =>
  a.length === b.length && a.every((d, i) => d.id === b[i]!.id && d.name === b[i]!.name && d.command === b[i]!.command && d.timeout === b[i]!.timeout);

/**
 * Settings › Projects › Checks (ADR 0033): the commands oIDE runs on an agent's worktree, kept in the
 * project's `.oide/checks.json` (main checkout). Trusted projects only. Save writes the file and
 * accepts it (main confirms in a native dialog); Suggest from scripts offers the project's own
 * typecheck, lint, test and build scripts. `checks` comes from the project's panel, which shows the count;
 * `onDirtyChange` tells it about unsaved edits, which keep the panel open.
 */
export function ProjectChecksEditor({ project, checks, onDirtyChange }: { project: Project; checks: ProjectChecksState; onDirtyChange?: (dirty: boolean) => void }) {
  const { info, error, reload } = checks;
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const saved = useRef<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<Array<{ name: string; command: string }> | null>(null);
  const [loadingScripts, setLoadingScripts] = useState(false);
  const headingId = useId();

  // A new list from disk replaces the drafts unless the person has unsaved edits.
  const hash = info?.hash;
  useEffect(() => {
    if (!info) return;
    const fresh = info.checks.map(toDraft);
    const before = saved.current;
    saved.current = fresh;
    setDrafts((cur) => (same(cur, before) ? fresh : cur));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the list on disk changes
  }, [hash]);

  const dirty = !!info && !same(drafts, saved.current);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  if (!project.trusted) return <Rd className="block mt-1.5">Checks need a trusted project: oIDE never runs commands from an untrusted one.</Rd>;
  if (error) return <Rd className="block mt-1.5 text-bad">Couldn't read the project's checks: {error}</Rd>;
  if (!info) return null;

  const errors = drafts.map(rowErrors);
  const invalid = errors.some((e) => e.name || e.command || e.timeout);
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
  const add = (c: { name: string; command: string } = { name: '', command: '' }) =>
    setDrafts((ds) => (ds.length >= L.maxChecks ? ds : [...ds, { key: nextKey++, name: c.name, command: c.command, timeout: String(L.defaultTimeoutSec) }]));

  const save = async () => {
    setBusy(true);
    try {
      await oide.invoke('checks.save', { projectId: project.id, checks: toChecks(drafts) });
      // The new list from disk replaces the drafts.
      saved.current = drafts;
      await reload();
      toast(`Saved the checks for ${project.name}`, 'success');
    } catch (err) {
      toast(`Couldn't save the checks: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const suggest = async () => {
    setLoadingScripts(true);
    try {
      const scripts = await invokeOr('scripts.list', { root: project.path }, [] as ProjectScript[]);
      setSuggestions(suggestChecks(scripts, drafts));
    } catch (err) {
      toast(`Couldn't read the project's scripts: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setLoadingScripts(false);
    }
  };
  const shown = suggestions?.filter((s) => !drafts.some((d) => d.name.trim().toLowerCase() === s.name.toLowerCase() || d.command.trim() === s.command.trim())) ?? null;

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
        <Rd className="text-ink-4">No checks declared for this project.</Rd>
      ) : (
        <ol aria-label={`Checks for ${project.name}`} className="m-0 p-0 list-none flex flex-col gap-2">
          {drafts.map((d, i) => {
            const e = errors[i]!;
            const label = d.name.trim() || `check ${i + 1}`;
            return (
              <li key={d.key} className="flex flex-col gap-1 p-2.5 rounded-md border border-line-3 bg-panel">
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    aria-label={`Name of ${label}`}
                    aria-invalid={e.name ? true : undefined}
                    placeholder="Name (Tests)"
                    maxLength={L.maxName}
                    className={cn(inpSm, 'w-[160px]', e.name && dirty && inpInvalid)}
                    value={d.name}
                    onChange={(ev) => update(d.key, { name: ev.target.value })}
                  />
                  <input
                    aria-label={`Command of ${label}`}
                    aria-invalid={e.command ? true : undefined}
                    placeholder="pnpm test"
                    spellCheck={false}
                    maxLength={L.maxCommand}
                    className={cn(inpSm, 'flex-1 min-w-[200px] font-mono', e.command && dirty && inpInvalid)}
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
                  <span className="flex items-center gap-1">
                    <IconBtn icon="arrow-up" label={`Move ${label} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                    <IconBtn icon="arrow-down" label={`Move ${label} down`} disabled={i === drafts.length - 1} onClick={() => move(i, 1)} />
                    <IconBtn icon="trash" label={`Remove ${label}`} onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))} />
                  </span>
                </div>
                {dirty && (e.name || e.command || e.timeout) && <span className="text-[12px] text-bad">{[e.name, e.command, e.timeout && `Timeout: ${e.timeout}`].filter(Boolean).join(' · ')}</span>}
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" className={outlineBtn} disabled={full} onClick={() => add()}>
          Add check
        </button>
        <button type="button" className={outlineBtn} disabled={loadingScripts || full} onClick={() => void suggest()}>
          {loadingScripts ? 'Reading scripts…' : 'Suggest from scripts'}
        </button>
        <button type="button" className={cn(outlineBtn, 'ml-auto')} disabled={!dirty || busy} onClick={() => setDrafts(saved.current)}>
          Discard
        </button>
        <button
          type="button"
          className="inline-flex items-center justify-center h-[30px] px-3 rounded-[7px] border border-transparent bg-accent text-on-accent font-semibold text-[12.5px] hover:brightness-110 disabled:opacity-50"
          disabled={!dirty || invalid || busy}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save checks'}
        </button>
      </div>
      {full && <Rd>A project can declare at most {L.maxChecks} checks.</Rd>}
      {shown &&
        (shown.length === 0 ? (
          <Rd>No typecheck, lint, test or build scripts to add: none found at the project's root, or they are already in the list.</Rd>
        ) : (
          <ul aria-label="Suggested checks" className="list-none m-0 p-0 flex flex-col gap-1">
            {shown.map((s) => (
              <li key={s.name} className="flex items-center gap-2">
                <button type="button" className={outlineBtn} disabled={full} aria-label={`Add ${s.name}: ${s.command}`} onClick={() => add(s)}>
                  <Icon name="plus" size={14} className="mr-1" />
                  {s.name}
                </button>
                <span className="font-mono text-[11.5px] text-ink-3 break-all">{s.command}</span>
              </li>
            ))}
          </ul>
        ))}
    </section>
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
      className="w-[30px] h-[30px] inline-flex items-center justify-center rounded-[7px] border border-line-3 bg-transparent text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-40"
    >
      <Icon name={icon} size={14} />
    </button>
  );
}
