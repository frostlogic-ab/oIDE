import { folderNameProblem, type CommandInput, type CommandName, type CommandOutput, type EventName, type EventPayload, type Project } from '@oide/protocol';

type NewProjectHandlers = { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> };

const HOME = '/Users/you/code';

/**
 * dev:web's New project (wiki new-project.md), with `?folder=`: the folder picker then answers with a folder instead of
 * nothing, `git` one that is a repository, `plain` one that is not. A clone takes some seconds, and can be cancelled.
 */
export function newProjectMock(search: string, emit: <E extends EventName>(event: E, payload: EventPayload<E>) => void, add: (p: Project) => void): NewProjectHandlers {
  const folder = new URLSearchParams(search).get('folder');
  if (!folder) return {};
  let cancelled = false;
  const make = (path: string, trusted: boolean): Project => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const project = { id: name, name, path, trusted, createdAt: Date.now() };
    add(project);
    return project;
  };
  return {
    'dialog.pickFolder': ({ title }) => (title === 'Open a project folder' ? `${HOME}/acme-shop` : HOME),
    'projects.open': ({ path }) => {
      if (folder === 'plain') throw new Error(`[not_a_repo] ${path} is not a git repository`);
      return make(path ?? `${HOME}/acme-shop`, true);
    },
    'projects.initFolder': ({ path }) => make(path, true),
    'projects.create': ({ parent, name }) => {
      const problem = folderNameProblem(name);
      if (problem) throw new Error(`[invalid_input] ${problem}`);
      return make(`${parent}/${name}`, true);
    },
    'projects.clone': async ({ parent, name }) => {
      cancelled = false;
      for (let percent = 0; percent <= 100; percent += 4) {
        emit('projects.cloneProgress', { phase: 'Receiving objects', percent });
        await new Promise((r) => setTimeout(r, 300));
        if (cancelled) return null;
      }
      return make(`${parent}/${name}`, false);
    },
    'projects.cancelClone': () => {
      cancelled = true;
      return { ok: true };
    },
  };
}
