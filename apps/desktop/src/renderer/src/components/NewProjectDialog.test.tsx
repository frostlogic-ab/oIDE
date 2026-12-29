// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { GithubRepo, OideBridge, Project } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { useNewProject } from '../stores/newProject';
import { useProjects } from '../stores/projects';
import { useRouter, type Route } from '../stores/router';
import { useSpawnDock } from '../stores/spawnDock';
import { useUi } from '../stores/ui';
import { NewProjectDialog } from './NewProjectDialog';

/**
 * New project dialog: the three tabs (Open folder, Clone repository, New repository) against a fake
 * bridge. Nothing here touches git or the network; main's side is covered in main/projects tests.
 */

const PARENT = '/code';
const project = (name: string): Project => ({ id: name, name, path: `${PARENT}/${name}`, trusted: false, createdAt: 0 });
const NO_GH = { available: false, repos: [], reason: 'gh is not signed in.' };

type Handler = (input: unknown) => unknown;
let handlers: Record<string, Handler>;
let invoke: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  useNewProject.setState({ open: false, tab: 'open' });
  useProjects.setState({ list: [], loaded: false });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  useSpawnDock.setState({ docked: null, dock: null });
  useUi.setState({ toasts: [] });
  handlers = { 'projects.githubRepos': () => NO_GH };
  invoke = vi.fn(async (command: string, input: unknown) => {
    const h = handlers[command];
    if (!h) throw new Error(`[not_implemented] ${command}`);
    return h(input);
  });
  installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
});

afterEach(cleanup);

function show(tab: 'open' | 'clone' | 'create') {
  render(<NewProjectDialog />);
  act(() => useNewProject.getState().show(tab));
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, input]) => input);

describe('New project dialog', () => {
  it('show("clone") opens the dialog on the Clone repository tab', async () => {
    show('clone');
    const tab = await screen.findByRole('tab', { name: 'Clone repository' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Open folder' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tab', { name: 'New repository' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByLabelText('Repository')).toBeTruthy();
  });

  it('new repository: the Name field keeps focus (not the header ×), and the disabled Create says why', async () => {
    show('create');
    const name = await screen.findByLabelText('Name');
    await new Promise((r) => setTimeout(r, 10));
    expect(document.activeElement).toBe(name);
    expect(button('Create repository').title).toBe('Enter a folder name.');
    fireEvent.change(name, { target: { value: 'fresh' } });
    expect(button('Create repository').title).toBe('Choose a location first.');
  });

  it('clone: owner/repo expands to a GitHub URL, fills the folder name, and a resolved clone closes the dialog', async () => {
    localStorage.setItem('oide.newProject.parent', PARENT);
    handlers['projects.clone'] = () => project('repo');
    show('clone');

    fireEvent.change(await screen.findByLabelText('Repository'), { target: { value: 'octo/repo' } });
    expect(screen.getByText('Clones https://github.com/octo/repo.git')).toBeTruthy();
    expect(field('Folder name').value).toBe('repo');
    expect(screen.getByText(PARENT)).toBeTruthy();

    fireEvent.click(button('Clone'));
    await waitFor(() => expect(useNewProject.getState().open).toBe(false));
    expect(calls('projects.clone')).toEqual([{ url: 'https://github.com/octo/repo.git', parent: PARENT, name: 'repo', source: 'url' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clone: a remote-helper URL shows an error after blur and keeps Clone disabled', async () => {
    localStorage.setItem('oide.newProject.parent', PARENT);
    show('clone');

    const repo = await screen.findByLabelText('Repository');
    fireEvent.change(repo, { target: { value: 'ext::sh -c touch' } });
    fireEvent.blur(repo);

    await waitFor(() => expect(screen.getByText(/cannot contain spaces|Remote helpers/)).toBeTruthy());
    expect(button('Clone').disabled).toBe(true);
    fireEvent.submit(repo.closest('form')!);
    expect(calls('projects.clone')).toEqual([]);
  });

  it('clone: picking one of your GitHub repositories fills the field and clones with source "github"', async () => {
    localStorage.setItem('oide.newProject.parent', PARENT);
    const repos: GithubRepo[] = [
      { nameWithOwner: 'octo/alpha', description: 'First', isPrivate: false, cloneUrl: 'https://github.com/octo/alpha.git' },
      { nameWithOwner: 'octo/beta', isPrivate: true, cloneUrl: 'git@github.com:octo/beta.git' },
    ];
    handlers['projects.githubRepos'] = () => ({ available: true, repos });
    handlers['projects.clone'] = () => project('beta');
    show('clone');

    fireEvent.click(await screen.findByRole('button', { name: /octo\/alpha/ }));
    expect(field('Repository').value).toBe('https://github.com/octo/alpha.git');
    fireEvent.click(screen.getByRole('button', { name: /octo\/beta/ }));
    expect(field('Repository').value).toBe('git@github.com:octo/beta.git');
    expect(field('Folder name').value).toBe('beta');

    fireEvent.click(button('Clone'));
    await waitFor(() => expect(calls('projects.clone')).toHaveLength(1));
    expect(calls('projects.clone')[0]).toEqual({ url: 'git@github.com:octo/beta.git', parent: PARENT, name: 'beta', source: 'github' });
    await waitFor(() => expect(useNewProject.getState().open).toBe(false));
  });

  it('open folder: a folder that is not a repository offers "Initialize git", which sends initFolder with commitFiles', async () => {
    const path = `${PARENT}/plain`;
    handlers['dialog.pickFolder'] = () => path;
    handlers['projects.open'] = () => {
      throw new Error(`[not_a_repo] ${path} is not a git repository`);
    };
    handlers['projects.initFolder'] = () => project('plain');
    show('open');

    fireEvent.click(await screen.findByRole('button', { name: 'Choose folder…' }));
    const init = await screen.findByRole('button', { name: 'Initialize git' });
    expect(calls('projects.open')).toEqual([{ path }]);
    expect(screen.getByText(/is not a git repository yet/)).toBeTruthy();

    fireEvent.click(init);
    await waitFor(() => expect(calls('projects.initFolder')).toEqual([{ path, commitFiles: true }]));
    await waitFor(() => expect(useNewProject.getState().open).toBe(false));
  });

  it('open folder without git: says git is not installed, never offers Initialize, and Try again opens the same folder', async () => {
    const path = `${PARENT}/repo`;
    let installed = false;
    handlers['dialog.pickFolder'] = () => path;
    handlers['shell.openExternal'] = () => ({ ok: true });
    handlers['projects.open'] = () => {
      if (!installed) throw new Error('[git_missing] oIDE needs git');
      return project('repo');
    };
    show('open');

    fireEvent.click(await screen.findByRole('button', { name: 'Choose folder…' }));
    expect(await screen.findByText('oIDE needs git, and it is not installed on this computer.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Initialize git' })).toBeNull();
    expect(screen.queryByText(/is not a git repository/)).toBeNull();
    fireEvent.click(button('Download git'));
    expect(calls('shell.openExternal')).toEqual([{ url: 'https://git-scm.com/downloads' }]);

    // Still not installed: the same answer.
    fireEvent.click(button('Try again'));
    await waitFor(() => expect(calls('projects.open')).toHaveLength(2));
    await waitFor(() => expect(button('Try again').disabled).toBe(false));
    expect(useNewProject.getState().open).toBe(true);

    installed = true;
    fireEvent.click(button('Try again'));
    await waitFor(() => expect(useNewProject.getState().open).toBe(false));
    expect(calls('projects.open')).toEqual([{ path }, { path }, { path }]);
    expect(calls('dialog.pickFolder')).toHaveLength(1);
  });

  it('open folder: after git was installed, Try again on a plain folder offers Initialize git', async () => {
    const path = `${PARENT}/plain`;
    let code = 'git_missing';
    handlers['dialog.pickFolder'] = () => path;
    handlers['projects.open'] = () => {
      throw new Error(`[${code}] no`);
    };
    show('open');
    fireEvent.click(await screen.findByRole('button', { name: 'Choose folder…' }));
    await screen.findByRole('button', { name: 'Try again' });
    code = 'not_a_repo';
    fireEvent.click(button('Try again'));
    expect(await screen.findByRole('button', { name: 'Initialize git' })).toBeTruthy();
    expect(screen.queryByText(/it is not installed/)).toBeNull();
  });

  it.each([
    ['clone', 'Repository', 'octo/repo', 'Clone'],
    ['create', 'Name', 'fresh', 'Create repository'],
  ] as const)('%s without git says so too', async (tab, label, value, submit) => {
    localStorage.setItem('oide.newProject.parent', PARENT);
    handlers[`projects.${tab}`] = () => {
      throw new Error('[git_missing] oIDE needs git');
    };
    show(tab);
    fireEvent.change(await screen.findByLabelText(label), { target: { value } });
    fireEvent.click(button(submit));
    expect(await screen.findByText('oIDE needs git, and it is not installed on this computer.')).toBeTruthy();
    expect(button('Download git')).toBeTruthy();
  });

  it('new repository: ".git" is refused; a valid name calls projects.create with a README', async () => {
    localStorage.setItem('oide.newProject.parent', PARENT);
    handlers['projects.create'] = () => project('fresh');
    show('create');

    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: '.git' } });
    fireEvent.blur(name);
    await waitFor(() => expect(screen.getByText('A project folder cannot be named .git.')).toBeTruthy());
    expect(button('Create repository').disabled).toBe(true);

    fireEvent.change(name, { target: { value: 'fresh' } });
    expect(button('Create repository').disabled).toBe(false);
    fireEvent.click(button('Create repository'));
    await waitFor(() => expect(calls('projects.create')).toEqual([{ parent: PARENT, name: 'fresh', readme: true }]));
    await waitFor(() => expect(useNewProject.getState().open).toBe(false));
  });

  it('clone: a location main refuses (forbidden_path) is asked for with the folder picker, then the clone is retried there', async () => {
    localStorage.setItem('oide.newProject.parent', PARENT);
    const picked = '/elsewhere';
    handlers['dialog.pickFolder'] = () => picked;
    handlers['projects.clone'] = (input) => {
      if ((input as { parent: string }).parent === PARENT) throw new Error(`[forbidden_path] ${PARENT} is not a location you chose`);
      return project('repo');
    };
    show('clone');

    fireEvent.change(await screen.findByLabelText('Repository'), { target: { value: 'octo/repo' } });
    fireEvent.click(button('Clone'));

    await waitFor(() => expect(calls('projects.clone')).toHaveLength(2));
    expect(calls('dialog.pickFolder')).toHaveLength(1);
    expect(calls('projects.clone')[1]).toEqual({ url: 'https://github.com/octo/repo.git', parent: picked, name: 'repo', source: 'url' });
    await waitFor(() => expect(useNewProject.getState().open).toBe(false));
    expect(localStorage.getItem('oide.newProject.parent')).toBe(picked);
  });

  it('by touch no field takes the focus, so the on-screen keyboard stays shut over the repositories', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', addEventListener: () => undefined, removeEventListener: () => undefined }));
    show('clone');
    const repo = await screen.findByLabelText('Repository');
    await new Promise((r) => setTimeout(r, 10));
    expect(document.activeElement).not.toBe(repo);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('after a project was added', () => {
  const setupList = (id: string, from?: 'setup'): Route => ({ screen: 'settings', params: { section: 'projects', anchor: 'project-setup', projectId: id, ...(from ? { from } : {}) } });
  const route = () => useRouter.getState().route;
  const toasts = () => useUi.getState().toasts;
  /** Main lists the project (`projects.changed`) before its command answers. */
  const adds = (p: Project) => () => {
    useProjects.getState().set([...useProjects.getState().list.filter((x) => x.id !== p.id), p]);
    return p;
  };
  const run = {
    open: async (p: Project) => {
      handlers['dialog.pickFolder'] = () => p.path;
      handlers['projects.open'] = adds(p);
      show('open');
      fireEvent.click(await screen.findByRole('button', { name: 'Choose folder…' }));
    },
    clone: async (p: Project) => {
      handlers['projects.clone'] = adds(p);
      show('clone');
      fireEvent.change(await screen.findByLabelText('Repository'), { target: { value: `octo/${p.name}` } });
      fireEvent.click(button('Clone'));
    },
    create: async (p: Project) => {
      handlers['projects.create'] = adds(p);
      show('create');
      fireEvent.change(await screen.findByLabelText('Name'), { target: { value: p.name } });
      fireEvent.click(button('Create repository'));
    },
  };
  const closed = () => waitFor(() => expect(useNewProject.getState().open).toBe(false));
  beforeEach(() => localStorage.setItem('oide.newProject.parent', PARENT));

  it.each([
    ['open', true, 'Opened shop'],
    ['open', false, 'Opened shop'],
    ['clone', true, 'Cloned shop'],
    ['clone', false, 'Cloned shop'],
    ['create', true, 'Created shop'],
  ] as const)('%s, trusted %s: goes on to its setup list', async (way, trusted, message) => {
    await run[way]({ ...project('shop'), trusted });
    await closed();
    expect(route()).toEqual(setupList('shop'));
    expect(toasts()).toMatchObject([{ message, level: 'success' }]);
    expect(toasts()[0]!.action).toBeUndefined();
  });

  it('a plain folder that was initialized goes on there too, also when its projects.changed is late', async () => {
    handlers['dialog.pickFolder'] = () => `${PARENT}/plain`;
    handlers['projects.open'] = () => {
      throw new Error('[not_a_repo] no');
    };
    handlers['projects.initFolder'] = () => project('plain');
    show('open');
    fireEvent.click(await screen.findByRole('button', { name: 'Choose folder…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Initialize git' }));
    await closed();
    expect(route()).toEqual(setupList('plain'));
    expect(useProjects.getState().list.map((p) => p.id)).toEqual(['plain']);
  });

  it('a project that was open already is only named', async () => {
    useProjects.setState({ list: [project('shop')], loaded: true });
    await run.open(project('shop'));
    await closed();
    expect(route()).toEqual({ screen: 'wall', params: {} });
    expect(toasts()).toMatchObject([{ message: 'Opened shop' }]);
  });

  it('during setup its settings know the way back', async () => {
    useRouter.setState({ route: { screen: 'setup', params: { step: 'project' } } });
    await run.create(project('shop'));
    await closed();
    expect(route()).toEqual(setupList('shop', 'setup'));
  });

  it('from Spawn it stays there; the toast opens the list once the draft is kept', async () => {
    const spawn: Route = { screen: 'spawn', params: {} };
    useRouter.setState({ route: spawn });
    let keeps = false;
    useSpawnDock.setState({ dock: () => keeps });
    await run.open(project('shop'));
    await closed();
    expect(route()).toEqual(spawn);
    expect(toasts()).toMatchObject([{ message: 'Opened shop', action: { label: 'Set it up' } }]);

    // Spawn cannot be left just now (an agent is being started).
    toasts()[0]!.action!.run();
    expect(route()).toEqual(spawn);
    keeps = true;
    toasts()[0]!.action!.run();
    expect(route()).toEqual(setupList('shop'));
  });
});
