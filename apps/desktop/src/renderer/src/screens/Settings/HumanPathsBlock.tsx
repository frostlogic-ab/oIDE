import { useEffect, useState } from 'react';
import { BUILTIN_HUMAN_PATHS, humanPathPatternProblem, type Project, type Settings } from '@oide/protocol';
import { IconButton, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { settingsAnchorId } from '../../stores/router';
import { toast } from '../../stores/ui';
import { Rd, Sec, inpInvalid, inpSm, savePatch, savedToProjectText } from './ui';

type ProjectLists = { project: string[]; trusted: boolean; error?: string };

/**
 * Settings › Permissions › Paths that always need a person (ADR 0035): the built-ins (read-only), the
 * global list (Settings), and the selected project's list (its `.oide/config.json`, trusted projects only).
 */
export function HumanPathsBlock({
  settings,
  project,
  onSaved,
}: {
  settings: Settings;
  project: Project | undefined;
  /** A list was saved (the Autopilot screen counts it). */
  onSaved?: () => void;
}) {
  const global = settings.permissions.humanPaths;
  const projectId = project?.id;
  const [lists, setLists] = useState<ProjectLists | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [builtIn, setBuiltIn] = useState<readonly string[]>(BUILTIN_HUMAN_PATHS);

  useEffect(() => {
    let live = true;
    setLists(null);
    setLoadError(null);
    void invokeOr('settings.humanPaths', projectId ? { projectId } : {}, null).then(
      (r) => {
        if (!live) return;
        if (r) setBuiltIn(r.builtIn);
        if (projectId) setLists({ project: r?.project ?? [], trusted: r?.projectTrusted ?? project?.trusted ?? false, ...(r?.projectError ? { error: r.projectError } : {}) });
      },
      (err: unknown) => live && setLoadError(ipcErrorMessage(err)),
    );
    return () => {
      live = false;
    };
    // `project?.trusted` only seeds the fallback; the answer from main decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const saveGlobal = (next: string[]) => void savePatch({ permissions: { humanPaths: next } }).then((saved) => saved && onSaved?.());
  const saveProject = async (next: string[]) => {
    if (!projectId || !lists) return;
    const prev = lists;
    setLists({ ...lists, project: next });
    try {
      await oide.invoke('settings.saveProjectConfig', { projectId, humanPaths: next });
      onSaved?.();
    } catch (err) {
      setLists(prev);
      toast(`Could not save the paths for ${project?.name ?? projectId}: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  return (
    <>
      <Sec id={settingsAnchorId('human-paths')}>Paths that always need a person</Sec>
      <Rd className="block mt-1.5">
        Changes that touch these paths never end Verified and are never opened or merged on their own; a person reviews them. A package.json whose "scripts" change counts too.
      </Rd>

      <PatternList title="Built in" patterns={builtIn} />
      <div data-setting="permissions.humanPaths" className="flex flex-col">
        <PatternList title="Your list (all projects)" patterns={global} onChange={saveGlobal} emptyText="No paths of your own yet." />
      </div>

      {project && (
        <>
          {loadError && !lists ? (
            <Rd className="block mt-3 text-bad">
              Couldn't load the list for {project.name}: {loadError}
            </Rd>
          ) : !lists ? (
            <Rd className="block mt-3">Loading…</Rd>
          ) : (
            <>
              {lists.error && (
                <p role="alert" className="m-0 mt-3 text-[12.5px] text-bad leading-[1.45]">
                  {lists.error}
                </p>
              )}
              <PatternList
                title={`In ${project.name}`}
                patterns={lists.project}
                onChange={lists.trusted ? (next) => void saveProject(next) : undefined}
                emptyText="No paths of its own yet."
                note={lists.trusted ? savedToProjectText('config.json') : 'Trust this project to change its list here (Settings › Projects). Its patterns apply either way: a list can only add paths.'}
              />
            </>
          )}
        </>
      )}
    </>
  );
}

/** A titled list of patterns. Without `onChange` it is read-only (no remove buttons, no add input). */
function PatternList({
  title,
  patterns,
  onChange,
  emptyText,
  note,
}: {
  title: string;
  patterns: readonly string[];
  onChange?: ((next: string[]) => void) | undefined;
  emptyText?: string;
  note?: string | undefined;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string>();
  const inputId = `human-paths-${title.replace(/\W+/g, '-')}`;
  const add = () => {
    if (!onChange) return;
    const v = draft.trim();
    const problem = humanPathPatternProblem(v);
    if (problem) return setError(problem);
    if (patterns.includes(v)) return setError('That pattern is already in the list');
    setError(undefined);
    setDraft('');
    onChange([...patterns, v]);
  };
  return (
    <>
      <h3 className="m-0 mt-4 text-[12.5px] font-semibold text-ink-2">{title}</h3>
      {note && <Rd className="block mt-1">{note}</Rd>}
      <ul className="list-none m-0 p-0 flex flex-col gap-1.5 mt-2" aria-label={title}>
        {patterns.length === 0 && emptyText && <li className="text-[12.5px] text-ink-3">{emptyText}</li>}
        {patterns.map((p) => (
          <li key={p} className="flex items-center justify-between gap-2 pl-3 pr-1.5 py-1.5 rounded-md bg-card border border-line-2 text-[12px]">
            <span className="font-mono min-w-0 break-all" title={p}>
              {p}
            </span>
            {onChange ? (
              <IconButton icon="trash" size={28} aria-label={`Remove ${p}`} onClick={() => onChange(patterns.filter((x) => x !== p))} />
            ) : (
              <span className="text-[11px] text-ink-3 shrink-0 pr-1.5">{title === 'Built in' ? 'Built in' : 'Read-only'}</span>
            )}
          </li>
        ))}
      </ul>
      {onChange && (
        <div className="flex items-start gap-2 mt-2">
          <div className="flex flex-col gap-1 flex-1 max-w-[420px]">
            <label htmlFor={inputId} className="sr-only">
              Add a path pattern to {title}
            </label>
            <input
              id={inputId}
              type="text"
              className={cn(inpSm, 'font-mono h-8', error && inpInvalid)}
              placeholder="src/billing/**"
              value={draft}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${inputId}-err` : undefined}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(undefined);
              }}
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
            {error && (
              <span id={`${inputId}-err`} role="alert" className="text-[12px] text-bad">
                {error}
              </span>
            )}
          </div>
          <button type="button" aria-label={`Add to ${title}`} onClick={add} className="h-8 touch:min-h-11 touch:min-w-11 px-3 rounded-md border border-line-3 bg-transparent text-ink text-[12.5px] hover:bg-raised">
            Add
          </button>
        </div>
      )}
    </>
  );
}
