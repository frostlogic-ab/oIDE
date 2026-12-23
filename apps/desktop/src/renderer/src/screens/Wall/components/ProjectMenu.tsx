import { useEffect, useRef, useState } from 'react';
import type { Project, SyncState } from '@oide/protocol';
import { Button, Dialog, TextField, type ContextMenuEntry } from '@oide/ui';
import { deployResultText, opensSettings, type ProjectMenuCommandRef } from '../../../extensions/model';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { useScope } from '../../../stores/scope';
import { isInside, useTerminals } from '../../../stores/terminals';
import { toast } from '../../../stores/ui';
import { FILES_TERMINALS } from '../../Files/TerminalDock';
import { revealFolder, runSync } from '../../SourceControl/actions';

/** A dialog the Projects sidebar's right-click menu opens for one project. */
export type ProjectDialog = { kind: 'commit' | 'remove' | 'delete'; project: Project };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Reveal in File Explorer" / "Reveal in Finder" / "Open containing folder". */
function revealLabel(): string {
  const p = oide.platform;
  return p === 'win32' ? 'Reveal in File Explorer' : p === 'darwin' ? 'Reveal in Finder' : 'Open containing folder';
}

/** Where Remove & delete puts the folder: the Recycle Bin on Windows, the Trash elsewhere. */
export function trashName(): string {
  return oide.platform === 'win32' ? 'Recycle Bin' : 'Trash';
}

const agentIdsOf = (projectId: string) => {
  const s = useAgents.getState();
  return s.order.filter((id) => s.byId[id]?.projectId === projectId);
};

/**
 * The project's right-click menu (Projects sidebar): new agent, git (Fetch, Pull, Commit…, Push, Source
 * control), the folder (terminal, reveal, copy path) and Remove / Remove & delete. Git items read the
 * sync state from the background `git.sync`; Commit is off while nothing is uncommitted. Commands extensions
 * put on this menu (`contributes.menus`, from `projectMenuCommandsFor`) follow under their own separator.
 */
export function projectMenuItems(
  project: Project,
  sync: SyncState | undefined,
  open: (d: ProjectDialog) => void,
  extensionCommands: readonly ProjectMenuCommandRef[] = [],
): ContextMenuEntry[] {
  const dirty = sync?.dirtyFiles.length ?? 0;
  const behind = sync?.behind ?? 0;
  const ahead = sync?.ahead ?? 0;
  return [
    { id: 'spawn', label: 'New agent…', icon: 'plus', onSelect: () => navigate('spawn', { projectId: project.id }) },
    { id: 'sep-git', separator: true },
    { id: 'fetch', label: 'Fetch', icon: 'refresh', onSelect: () => void runSync(project.id, 'Fetch', 'sidebar') },
    {
      id: 'pull',
      label: 'Pull',
      icon: 'arrow-down',
      hint: behind > 0 ? String(behind) : undefined,
      title: behind > 0 ? `${plural(behind, 'new commit')} on ${sync?.upstream ?? 'the upstream'}` : undefined,
      onSelect: () => void runSync(project.id, 'Pull', 'sidebar'),
    },
    {
      id: 'commit',
      label: 'Commit…',
      icon: 'check',
      hint: dirty > 0 ? String(dirty) : undefined,
      disabled: dirty === 0,
      title: dirty > 0 ? `${plural(dirty, 'uncommitted file')} on ${sync?.branch ?? 'the main checkout'}` : 'Nothing to commit in the main checkout',
      onSelect: () => open({ kind: 'commit', project }),
    },
    {
      id: 'push',
      label: 'Push',
      icon: 'arrow-up',
      hint: ahead > 0 ? String(ahead) : undefined,
      title: !sync?.upstream ? 'Not on a remote yet: Push publishes the branch' : ahead > 0 ? `${plural(ahead, 'commit')} to push` : undefined,
      onSelect: () => void runSync(project.id, 'Push', 'sidebar'),
    },
    {
      id: 'scm',
      label: 'Open in Source control',
      icon: 'source-control',
      onSelect: () => {
        void useScope.getState().setScope(project.id);
        navigate('source-control', {});
      },
    },
    { id: 'sep-folder', separator: true },
    {
      id: 'terminal',
      label: 'Open terminal',
      icon: 'terminal',
      onSelect: () => {
        // A shell in the main checkout, in the Files terminal panel (as Files › Open terminal here).
        navigate('files', { root: project.path });
        useTerminals.getState().openShell(FILES_TERMINALS, project.path, { context: project.name });
      },
    },
    { id: 'reveal', label: revealLabel(), icon: 'folder', onSelect: () => void revealFolder(project.path) },
    {
      id: 'copy-path',
      label: 'Copy path',
      icon: 'copy',
      onSelect: () =>
        void navigator.clipboard
          ?.writeText(project.path)
          .then(() => toast('Path copied', 'info'))
          .catch(() => toast("Couldn't copy the path", 'error')),
    },
    ...(extensionCommands.length
      ? [
          { id: 'sep-extensions', separator: true } as const,
          ...extensionCommands.map((c) => ({
            id: `ext:${c.extension}:${c.commandId}`,
            label: c.title,
            danger: c.danger,
            onSelect: () => void runProjectCommand(project, c),
          })),
        ]
      : []),
    { id: 'sep-remove', separator: true },
    {
      id: 'remove',
      label: 'Remove from oIDE…',
      icon: 'close',
      title: 'Removes the project from oIDE only; the folder stays on disk',
      onSelect: () => {
        // Nothing to lose without agents: no confirm. With agents, say what goes with the project.
        if (agentIdsOf(project.id).length) open({ kind: 'remove', project });
        else void removeProject(project);
      },
    },
    {
      id: 'delete',
      label: 'Remove & delete folder…',
      icon: 'trash',
      danger: true,
      title: `Removes the project and moves its folder to the ${trashName()}`,
      onSelect: () => open({ kind: 'delete', project }),
    },
  ];
}

/** Run an extension's project-menu command in its host code; main supplies the project's path. Toasts the result, or opens the extension's settings. */
async function runProjectCommand(project: Project, c: ProjectMenuCommandRef): Promise<void> {
  try {
    const result = await oide.invoke('extensions.runProjectCommand', { commandId: c.commandId, projectId: project.id });
    if (opensSettings(result)) return navigate('settings', { section: 'ext', extension: c.extension });
    const { text, url } = deployResultText(c.title, result);
    toast(
      text,
      'success',
      url
        ? {
            action: {
              label: 'Open',
              run: () => void oide.invoke('shell.openExternal', { url }).catch((err: unknown) => toast(`Could not open ${url}: ${ipcErrorMessage(err)}`, 'error')),
            },
          }
        : undefined,
    );
  } catch (err) {
    toast(`${c.title} failed: ${ipcErrorMessage(err)}`, 'error');
  }
}

async function removeProject(project: Project): Promise<boolean> {
  try {
    await useProjects.getState().remove(project.id);
    toast(`Removed ${project.name} from oIDE. The folder is still on disk.`, 'success');
    return true;
  } catch (err) {
    toast(`Couldn't remove ${project.name}: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

/** "Remove from oIDE" when the project has agents: they are removed with it (worktree folders stay). */
export function RemoveProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const agents = agentIdsOf(project.id).length;
  const remove = async () => {
    setBusy(true);
    const ok = await removeProject(project);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      dismissOnScrim={!busy}
      title={`Remove ${project.name} from oIDE?`}
      description="The folder and its files stay on disk. You can add it again from New project › Open folder."
      footer={
        <>
          <Button variant="secondary" size={32} disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size={32} disabled={busy} onClick={() => void remove()}>
            {busy ? 'Removing…' : 'Remove'}
          </Button>
        </>
      }
    >
      <p className="m-0 text-[13px] text-ink-2">
        Its {plural(agents, 'agent')} {agents === 1 ? 'is' : 'are'} removed too, and running ones are stopped. Their worktree folders and branches stay on disk.
      </p>
    </Dialog>
  );
}

/**
 * "Remove & delete folder": the user types the project's name to confirm (main checks it again). Lists
 * what is lost: agents and their worktrees, uncommitted files and commits not on a remote.
 */
export function DeleteProjectDialog({ project, sync, onClose }: { project: Project; sync: SyncState | undefined; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const agents = agentIdsOf(project.id).length;
  const dirty = sync?.dirtyFiles.length ?? 0;
  const unpushed = sync ? (sync.upstream ? sync.ahead : undefined) : undefined;
  const matches = typed === project.name;

  useEffect(() => setError(undefined), [typed]);

  const confirm = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(undefined);
    // Shells in the folder or an agent worktree would hold it open (Windows can't delete it then).
    const worktrees = agentIdsOf(project.id)
      .map((id) => useAgents.getState().byId[id]?.worktreePath)
      .filter((p): p is string => !!p);
    useTerminals.getState().closeWhere((s) => isInside(s.cwd, project.path) || worktrees.some((w) => isInside(s.cwd, w)));
    try {
      const r = await useProjects.getState().delete(project.id, typed);
      if (r.deleted) toast(`Deleted ${project.name}: its folder is in the ${trashName()}`, 'success');
      else toast(`Removed ${project.name} from oIDE, but couldn't delete its folder: ${r.error ?? 'unknown error'}. Delete it yourself when no program is using it.`, 'warning');
      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      dismissOnScrim={!busy}
      width={480}
      title={`Delete ${project.name}?`}
      description={`Removes the project from oIDE and moves its folder to the ${trashName()}.`}
      initialFocus={input}
      footer={
        <>
          <Button variant="secondary" size={32} disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" size={32} disabled={busy || !matches} onClick={() => void confirm()}>
            {busy ? 'Deleting…' : 'Delete folder'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <p className="m-0 font-mono text-[12px] text-ink-2 break-all px-2.5 py-2 rounded-md border border-line-2 bg-ground">{project.path}</p>
        <ul className="m-0 pl-5 flex flex-col gap-1 text-[13px] text-ink-2">
          <li>Everything in this folder, including its git history.</li>
          {agents > 0 && <li>{plural(agents, 'agent')} and {agents === 1 ? 'its worktree' : 'their worktrees'}; running ones are stopped.</li>}
          {dirty > 0 && <li className="text-warn">{plural(dirty, 'uncommitted file')}.</li>}
          {unpushed !== undefined && unpushed > 0 && <li className="text-warn">{plural(unpushed, 'commit')} not pushed to {sync?.upstream}.</li>}
          {sync && !sync.upstream && <li className="text-warn">{sync.branch} is not on a remote.</li>}
        </ul>
        <TextField
          ref={input}
          label={`Type ${project.name} to confirm`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          mono
          error={error}
        />
      </form>
    </Dialog>
  );
}
