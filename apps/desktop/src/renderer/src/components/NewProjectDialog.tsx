import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cloneUrlProblem, folderNameProblem, normalizeCloneInput, repoNameFromUrl, type CloneProgress, type GithubRepo, type Project } from '@oide/protocol';
import { Badge, Button, Checkbox, Dialog, Icon, Spinner, Tabs, TextField, cn, isTouch, tabPanelProps } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../lib/bridge';
import { openProjectSettings } from '../lib/projectSettings';
import { recheckPrAvailability } from '../stores/prAvailability';
import { useProjects } from '../stores/projects';
import { defaultParent, joinPath, rememberParent, useNewProject, type NewProjectTab } from '../stores/newProject';
import { useRouter } from '../stores/router';
import { useSpawnDock } from '../stores/spawnDock';
import { toast } from '../stores/ui';

const TABS: ReadonlyArray<{ id: NewProjectTab; label: string }> = [
  { id: 'open', label: 'Open folder' },
  { id: 'clone', label: 'Clone repository' },
  { id: 'create', label: 'New repository' },
];
const ID = 'new-project';

/**
 * A project was added: on to its settings, with the setup list on top. Not from Spawn, whose half-written goal would be
 * lost: there the toast offers it, and the draft then waits in the status bar.
 */
function added(p: Project, message: string): void {
  useProjects.getState().add(p);
  const { route } = useRouter.getState();
  if (route.screen !== 'spawn') {
    toast(message, 'success');
    const from = route.screen === 'setup' ? 'setup' : route.screen === 'settings' ? route.params.from : undefined;
    openProjectSettings(p.id, 'project-setup', from);
    return;
  }
  const setUp = () => {
    const { dock } = useSpawnDock.getState();
    if (useRouter.getState().route.screen === 'spawn' && dock && !dock()) return;
    openProjectSettings(p.id, 'project-setup');
  };
  toast(message, 'success', { action: { label: 'Set it up', run: setUp }, duration: 10000, overDialog: true });
}

/**
 * New project: the ways a project starts. Open folder (a git repository, or a plain folder oIDE
 * initialises), Clone repository (a URL, `owner/repo`, or one of your GitHub repositories through
 * your own `gh`), New repository (git init with a first commit). Main does the git work and asks
 * for trust where the code is not the user's own (see projects.ts in main).
 */
export function NewProjectDialog() {
  const open = useNewProject((s) => s.open);
  const tab = useNewProject((s) => s.tab);
  const [busy, setBusyNow] = useState(false);
  /** The projects from before the running command: `projects.changed` lists a new one before the command answers. */
  const before = useRef<readonly Project[]>([]);
  const setBusy = (b: boolean) => {
    if (b) before.current = useProjects.getState().list;
    setBusyNow(b);
  };
  const hide = () => {
    if (!busy) useNewProject.getState().hide();
  };
  const done = (p: Project, verb: string) => {
    const message = `${verb} ${p.name}`;
    useNewProject.getState().hide();
    // One that was open already is not new.
    if (before.current.some((x) => x.id === p.id)) toast(message, 'success');
    else added(p, message);
  };
  return (
    <Dialog
      open={open}
      onClose={hide}
      title="New project"
      position="top"
      width={620}
      dismissOnScrim={!busy}
      description="A project is a git repository. Every agent you spawn in it gets its own worktree and branch."
    >
      <div className="flex flex-col">
        <Tabs
          tabs={TABS.map((t) => ({ ...t, disabled: busy && t.id !== tab }))}
          value={tab}
          onChange={(t) => useNewProject.getState().setTab(t)}
          label="How to start the project"
          idPrefix={ID}
          className="mt-2 px-5 gap-5 phone:px-3 phone:gap-0 phone:justify-between border-b border-line"
        />
        <div {...tabPanelProps(ID, tab)} className="px-5 pt-5 pb-5 phone:pt-4 phone:pb-0 outline-none phone:[&_input]:scroll-mb-28">
          {tab === 'open' && <OpenFolder busy={busy} setBusy={setBusy} onDone={(p) => done(p, 'Opened')} onCancel={hide} />}
          {tab === 'clone' && <CloneRepo busy={busy} setBusy={setBusy} onDone={(p) => done(p, 'Cloned')} onCancel={hide} />}
          {tab === 'create' && <CreateRepo busy={busy} setBusy={setBusy} onDone={(p) => done(p, 'Created')} onCancel={hide} />}
        </div>
      </div>
    </Dialog>
  );
}

interface PaneProps {
  busy: boolean;
  setBusy: (b: boolean) => void;
  onDone: (p: Project) => void;
  onCancel: () => void;
}

/**
 * The pane's last lines: what runs (progress) and its buttons. On a phone they stay in view at the bottom of the
 * dialog while the form scrolls, over the edges of the pane (its `px-5`).
 */
function Footer({ children, above }: { children: ReactNode; above?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3.5 phone:gap-2.5 phone:sticky phone:bottom-0 phone:z-10 phone:-mx-5 phone:px-5 phone:py-2.5 phone:border-t phone:border-line phone:bg-card">
      {above}
      <div className="flex items-center justify-end gap-2 pt-4 mt-4 border-t border-line phone:flex-wrap phone:pt-0 phone:mt-0 phone:border-t-0">{children}</div>
    </div>
  );
}

/** A line that comes at the end of a form is scrolled into view: in a short window the form may stand elsewhere. */
const show = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });

function ErrorLine({ children }: { children?: string }) {
  if (!children) return null;
  return (
    <div ref={show} role="alert" className="flex items-start gap-2 phone:scroll-mb-28 px-3 py-2.5 rounded-lg border border-bad-line bg-bad-bg text-[12.5px] text-ink-2 leading-[1.45]">
      <Icon name="alert-circle" className="text-bad shrink-0 mt-px" />
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

const GIT_DOWNLOAD_URL = 'https://git-scm.com/downloads';
const isGitMissing = (err: unknown) => ipcErrorCode(err) === 'git_missing';

/** Main could not start git at all (`git_missing`), so it cannot tell what the folder is or initialize it. */
function GitMissing() {
  const download = () =>
    void oide.invoke('shell.openExternal', { url: GIT_DOWNLOAD_URL }).catch((err: unknown) => toast(`Could not open ${GIT_DOWNLOAD_URL}: ${ipcErrorMessage(err)}`, 'error'));
  return (
    <div ref={show} role="alert" className="flex items-start gap-2 phone:scroll-mb-28 p-3.5 rounded-[10px] border border-warn-line bg-warn-bg text-[12.5px] text-ink-2 leading-[1.45]">
      <Icon name="warning" className="text-warn shrink-0 mt-px" />
      <span className="min-w-0">
        <span className="text-ink">oIDE needs git, and it is not installed on this computer.</span>{' '}
        <button type="button" onClick={download} className="bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12.5px]">
          Download git
        </button>
        , install it, then try again. You do not need to restart oIDE.
      </span>
    </div>
  );
}

// ------------------------------------------------------------------------------- open folder

function OpenFolder({ busy, setBusy, onDone, onCancel }: PaneProps) {
  const [notRepo, setNotRepo] = useState<string>();
  /** The folder to try again once git is installed. */
  const [gitMissing, setGitMissing] = useState<string>();
  const [commitFiles, setCommitFiles] = useState(true);
  const [error, setError] = useState<string>();

  const failed = (err: unknown, path: string) => {
    setGitMissing(isGitMissing(err) ? path : undefined);
    // Never both: Initialize git cannot work without git.
    if (isGitMissing(err)) setNotRepo(undefined);
    else if (ipcErrorCode(err) === 'not_a_repo') setNotRepo(path);
    else setError(ipcErrorMessage(err));
  };

  const openAt = async (path: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const p = await useProjects.getState().open(path);
      if (p) onDone(p);
    } catch (err) {
      failed(err, path);
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    setError(undefined);
    setNotRepo(undefined);
    setGitMissing(undefined);
    const path = await oide.invoke('dialog.pickFolder', { title: 'Open a project folder' }).catch(() => null);
    if (path) await openAt(path);
  };

  const init = async () => {
    if (!notRepo) return;
    setBusy(true);
    setError(undefined);
    try {
      const p = await oide.invoke('projects.initFolder', { path: notRepo, commitFiles });
      onDone(p);
    } catch (err) {
      failed(err, notRepo);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      <p className="m-0 text-[13px] text-ink-2 leading-[1.5]">
        Choose a folder on this computer. A git repository opens as it is; a folder without git can be initialized here, so agents can branch from it.
      </p>
      {notRepo && (
        <div ref={show} className="flex flex-col gap-3 phone:scroll-mb-28 p-3.5 rounded-[10px] border border-warn-line bg-warn-bg">
          <div className="flex items-start gap-2 text-[12.5px] text-ink-2 leading-[1.45]">
            <Icon name="warning" className="text-warn shrink-0 mt-px" />
            <span className="min-w-0">
              <span className="font-mono text-ink break-all">{notRepo}</span> is not a git repository yet. Initialize git there to use it as a project.
            </span>
          </div>
          <Checkbox
            checked={commitFiles}
            onChange={setCommitFiles}
            label="Commit its files as the first commit"
            description="Files your .gitignore lists stay out. Unchecked: an empty first commit, and the files stay uncommitted."
          />
        </div>
      )}
      {gitMissing && <GitMissing />}
      <ErrorLine>{error}</ErrorLine>
      <Footer>
        <Button variant="secondary" size={32} onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        {(notRepo || gitMissing) && (
          <Button variant="secondary" size={32} onClick={() => void choose()} disabled={busy}>
            Choose another…
          </Button>
        )}
        {gitMissing ? (
          <Button variant="primary" size={32} icon="refresh" onClick={() => void openAt(gitMissing)} disabled={busy}>
            {busy ? 'Trying…' : 'Try again'}
          </Button>
        ) : notRepo ? (
          <Button variant="primary" size={32} icon="branch" onClick={() => void init()} disabled={busy}>
            {busy ? 'Initializing…' : 'Initialize git'}
          </Button>
        ) : (
          <Button variant="primary" size={32} icon="folder" onClick={() => void choose()} disabled={busy}>
            {busy ? 'Opening…' : 'Choose folder…'}
          </Button>
        )}
      </Footer>
    </div>
  );
}

// ------------------------------------------------------------------------------- location

function useLocation() {
  const projects = useProjects((s) => s.list);
  const [parent, setParent] = useState(() => defaultParent(projects));
  const choose = async () => {
    const p = await oide.invoke('dialog.pickFolder', { title: 'Choose where the project folder goes' }).catch(() => null);
    if (p) {
      setParent(p);
      rememberParent(p);
    }
    return p;
  };
  return { parent, choose };
}

function LocationField({ parent, onChoose, disabled }: { parent: string; onChoose: () => void; disabled: boolean }) {
  return (
    <div className="flex flex-col gap-2 min-w-0">
      <span id={`${ID}-location`} className="text-[12px] font-semibold text-ink-2">
        Location
      </span>
      <div className="flex items-center gap-2 min-w-0">
        <span
          aria-labelledby={`${ID}-location`}
          className={cn(
            'flex-1 min-w-0 h-[34px] touch:h-11 phone:h-auto! phone:min-h-[34px] phone:py-1.5 px-2.5 flex items-center rounded-md border border-line-3 bg-chrome font-mono text-[12.5px]',
            parent ? 'text-ink-2' : 'text-ink-3',
          )}
          title={parent || undefined}
        >
          <span className="min-w-0 truncate phone:whitespace-normal phone:wrap-anywhere">{parent || 'No folder chosen'}</span>
        </span>
        <Button size={32} icon="folder" onClick={onChoose} disabled={disabled} className="h-[34px] shrink-0">
          Choose…
        </Button>
      </div>
    </div>
  );
}

/** Location refused by main (not picked this session): ask for it again instead of failing. */
async function withLocation<T>(run: () => Promise<T>, choose: () => Promise<string | null>, retry: (parent: string) => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (err) {
    if (ipcErrorCode(err) !== 'forbidden_path') throw err;
    const picked = await choose();
    return picked ? retry(picked) : undefined;
  }
}

// ------------------------------------------------------------------------------- clone

function CloneRepo({ busy, setBusy, onDone, onCancel }: PaneProps) {
  const [input, setInput] = useState('');
  const [source, setSource] = useState<'url' | 'github'>('url');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [showUrlError, setShowUrlError] = useState(false);
  const [error, setError] = useState<string>();
  const [gitMissing, setGitMissing] = useState(false);
  const [progress, setProgress] = useState<CloneProgress>();
  const { parent, choose } = useLocation();
  const urlRef = useRef<HTMLInputElement>(null);

  const url = normalizeCloneInput(input);
  const urlProblem = cloneUrlProblem(url);
  const finalName = nameTouched ? name : repoNameFromUrl(url);
  const nameProblem = finalName ? folderNameProblem(finalName) : 'Enter a folder name.';
  const ready = !urlProblem && !nameProblem && !!parent;
  /** Why Clone is greyed out, shown as its tooltip. */
  const blocker = urlProblem ?? nameProblem ?? (parent ? undefined : 'Choose a location first.');

  useEffect(() => {
    if (!busy) return;
    return oide.on('projects.cloneProgress', setProgress);
  }, [busy]);

  const pickRepo = (r: GithubRepo) => {
    setInput(r.cloneUrl);
    setSource('github');
    setNameTouched(false);
    setShowUrlError(false);
  };

  const clone = async () => {
    setShowUrlError(true);
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    setGitMissing(false);
    setProgress({ phase: 'Connecting' });
    const run = (at: string) => oide.invoke('projects.clone', { url, parent: at, name: finalName, source });
    try {
      const p = await withLocation(() => run(parent), choose, run);
      if (p) onDone(p);
      else if (p === null) setError('Clone cancelled. Nothing was left behind.');
    } catch (err) {
      if (isGitMissing(err)) setGitMissing(true);
      else setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
      setProgress(undefined);
    }
  };

  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        void clone();
      }}
    >
      <TextField
        ref={urlRef}
        label="Repository"
        mono
        // By touch the focus would open the keyboard over the repositories below.
        autoFocus={!isTouch()}
        inputMode="url"
        autoCapitalize="none"
        autoCorrect="off"
        value={input}
        disabled={busy}
        onChange={(e) => {
          setInput(e.target.value);
          setSource('url');
        }}
        onBlur={() => setShowUrlError(!!input.trim())}
        placeholder="https://github.com/owner/repo.git or owner/repo"
        error={showUrlError && input.trim() ? urlProblem : undefined}
        hint={
          url !== input.trim() && !urlProblem
            ? `Clones ${url}`
            : 'HTTPS or SSH URL, or owner/repo for GitHub. Uses your own git sign-in (credential manager, SSH keys, gh); oIDE never asks for or stores passwords.'
        }
        spellCheck={false}
        autoComplete="off"
      />
      <GithubRepos onPick={pickRepo} disabled={busy} selected={source === 'github' ? url : undefined} />
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,180px)] phone:grid-cols-1 items-start gap-3 phone:gap-3.5">
        <LocationField parent={parent} onChoose={() => void choose()} disabled={busy} />
        <TextField
          label="Folder name"
          autoCapitalize="none"
          autoCorrect="off"
          containerClassName="min-w-0"
          mono
          value={finalName}
          disabled={busy}
          onChange={(e) => {
            setName(e.target.value);
            setNameTouched(true);
          }}
          error={nameTouched && finalName ? nameProblem : undefined}
          spellCheck={false}
          autoComplete="off"
        />
      </div>
      {parent && finalName && !nameProblem && (
        <span className="text-[12px] text-ink-3 leading-[1.45] -mt-1">
          Clones into <span className="font-mono text-ink-2 break-all">{joinPath(parent, finalName)}</span>. You will be asked whether to trust it.
        </span>
      )}
      {gitMissing && <GitMissing />}
      <ErrorLine>{error}</ErrorLine>
      <Footer above={busy && progress && <ProgressBar progress={progress} />}>
        {busy ? (
          <Button variant="secondary" size={32} icon="stop" onClick={() => void oide.invoke('projects.cancelClone', undefined).catch(() => {})}>
            Cancel clone
          </Button>
        ) : (
          <Button variant="secondary" size={32} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" size={32} icon="branch" disabled={busy || !ready} title={busy ? undefined : blocker}>
          {busy ? 'Cloning…' : 'Clone'}
        </Button>
      </Footer>
    </form>
  );
}

function ProgressBar({ progress }: { progress: CloneProgress }) {
  const pct = progress.percent;
  return (
    <div className="flex flex-col gap-1.5" aria-live="polite">
      <div className="flex items-center gap-2 text-[12.5px] text-ink-2">
        <Spinner size={14} label="Cloning" />
        <span className="flex-1">{progress.phase}…</span>
        {pct !== undefined && <span className="font-mono text-ink-3">{pct}%</span>}
      </div>
      <div
        role="progressbar"
        aria-label={progress.phase}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 rounded-full bg-raised overflow-hidden"
      >
        <div className={cn('h-full bg-accent transition-[width] duration-200', pct === undefined && 'w-1/3 animate-pulse')} style={pct !== undefined ? { width: `${pct}%` } : undefined} />
      </div>
    </div>
  );
}

type GhState = { status: 'loading' } | { status: 'ready'; repos: GithubRepo[] } | { status: 'unavailable'; reason?: string };

/** Your GitHub repositories (through your own `gh` login). Hidden behind a short note when gh is missing. */
function GithubRepos({ onPick, disabled, selected }: { onPick: (r: GithubRepo) => void; disabled: boolean; selected?: string }) {
  const [state, setState] = useState<GhState>({ status: 'loading' });
  const [filter, setFilter] = useState('');
  useEffect(() => {
    let live = true;
    oide
      .invoke('projects.githubRepos', undefined)
      .then((r) => {
        // gh works: a project whose Open PR was hidden for a missing sign-in may show it now.
        if (r.available) recheckPrAvailability();
        if (live) setState(r.available ? { status: 'ready', repos: r.repos } : { status: 'unavailable', ...(r.reason ? { reason: r.reason } : {}) });
      })
      .catch(() => live && setState({ status: 'unavailable' }));
    return () => {
      live = false;
    };
  }, []);
  const shown = useMemo(() => {
    if (state.status !== 'ready') return [];
    const q = filter.trim().toLowerCase();
    return q ? state.repos.filter((r) => r.nameWithOwner.toLowerCase().includes(q) || r.description?.toLowerCase().includes(q)) : state.repos;
  }, [state, filter]);

  if (state.status === 'loading') {
    return (
      <div className="flex items-center gap-2 text-[12px] text-ink-3">
        <Spinner size={12} label="Loading your GitHub repositories" /> Looking for your GitHub repositories…
      </div>
    );
  }
  if (state.status === 'unavailable') {
    return <span className="text-[12px] text-ink-3 leading-[1.45]">{state.reason ?? 'Sign in to the GitHub CLI (gh auth login) to pick from your repositories.'}</span>;
  }
  return (
    <fieldset className="m-0 p-0 border-0 flex flex-col gap-2.5 min-w-0">
      <legend className="text-[12px] font-semibold text-ink-2 mb-2.5 p-0">Or pick one of your GitHub repositories</legend>
      <TextField label="Filter your repositories" hideLabel size={34} placeholder={`Filter ${state.repos.length} repositories`} value={filter} onChange={(e) => setFilter(e.target.value)} disabled={disabled} />
      <ul className="m-0 list-none flex flex-col gap-px max-h-[188px] phone:max-h-[calc(var(--app-height)*0.4)] overflow-y-auto overflow-x-hidden rounded-lg border border-line-2 bg-chrome p-1.5">
        {shown.length === 0 && <li className="px-2.5 py-2 text-[12px] text-ink-3">{state.repos.length ? 'No repository matches.' : 'No repositories on this account.'}</li>}
        {shown.map((r) => (
          <li key={r.nameWithOwner}>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={selected === r.cloneUrl}
              onClick={() => onPick(r)}
              className={cn(
                'w-full min-w-0 flex items-center gap-2.5 phone:flex-wrap phone:gap-y-0.5 px-2.5 py-[7px] touch:min-h-11 rounded-md border-0 text-left text-[12.5px]',
                selected === r.cloneUrl ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised',
              )}
            >
              <span className="font-mono shrink-0 max-w-[60%] truncate phone:shrink phone:max-w-full phone:whitespace-normal phone:wrap-anywhere">{r.nameWithOwner}</span>
              {r.isPrivate && <Badge>Private</Badge>}
              {r.description && <span className="text-ink-3 truncate min-w-0 flex-1 phone:basis-full">{r.description}</span>}
            </button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

// ------------------------------------------------------------------------------- create

function CreateRepo({ busy, setBusy, onDone, onCancel }: PaneProps) {
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const [readme, setReadme] = useState(true);
  const [error, setError] = useState<string>();
  const [gitMissing, setGitMissing] = useState(false);
  const { parent, choose } = useLocation();
  const problem = folderNameProblem(name);
  const ready = !problem && !!parent;
  const blocker = problem ?? (parent ? undefined : 'Choose a location first.');

  const create = async () => {
    setTouched(true);
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    setGitMissing(false);
    const run = (at: string) => oide.invoke('projects.create', { parent: at, name, readme });
    try {
      const p = await withLocation(() => run(parent), choose, run);
      if (p) onDone(p);
    } catch (err) {
      if (isGitMissing(err)) setGitMissing(true);
      else setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <TextField
        label="Name"
        mono
        autoFocus={!isTouch()}
        autoCapitalize="none"
        autoCorrect="off"
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => setTouched(!!name)}
        placeholder="my-project"
        error={touched ? problem : undefined}
        hint="The folder's name. Letters, numbers, dashes and dots work everywhere."
        spellCheck={false}
        autoComplete="off"
      />
      <LocationField parent={parent} onChoose={() => void choose()} disabled={busy} />
      <Checkbox checked={readme} onChange={setReadme} label="Add a README.md" description="Unchecked: an empty first commit. Either way agents have a base to branch from." />
      {parent && name && !problem && (
        <span className="text-[12px] text-ink-3 leading-[1.45]">
          Creates <span className="font-mono text-ink-2 break-all">{joinPath(parent, name)}</span> with git on <span className="font-mono">main</span> and a first commit.
        </span>
      )}
      {gitMissing && <GitMissing />}
      <ErrorLine>{error}</ErrorLine>
      <Footer>
        <Button variant="secondary" size={32} onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size={32} icon="plus" disabled={busy || !ready} title={busy ? undefined : blocker}>
          {busy ? 'Creating…' : 'Create repository'}
        </Button>
      </Footer>
    </form>
  );
}
