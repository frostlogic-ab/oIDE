// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SetupState, defaultBoard, type AgentSummary, type Project, type ProjectCheck } from '@oide/protocol';
import { useAgents } from '../../../stores/agents';
import { useCloning } from '../../../stores/cloning';
import { useProjects } from '../../../stores/projects';
import { useRouter, type Route } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { useUi } from '../../../stores/ui';
import { useSetupListHidden } from '../../Settings/ProjectSetupList';
import SettingsScreen from '../../Settings';
import { setupMockApp } from '../../SourceControl/testing';
import SetupScreen from '../index';

/** Setup's First project step in the setup screen, with Settings beside it, against the dev mock and a small main for the four commands. */

// jsdom has no layout: Settings scrolls to the block a link names.
Element.prototype.scrollIntoView = () => {};

const PARENT = '/code';
const CHECK: ProjectCheck = { id: 'test', name: 'Test', command: 'pnpm run test', timeoutSec: 900 };
const project = (name: string, over: Partial<Project> = {}): Project => ({ id: name, name, path: `${PARENT}/${name}`, trusted: true, createdAt: 1, ...over });

type Mock = Awaited<ReturnType<typeof setupMockApp>>;
interface World {
  projects?: Project[];
  /** `projects.*` and `dialog.*`, by command. */
  main?: Record<string, (input: never) => unknown>;
  checks?: ProjectCheck[];
  accepted?: boolean;
  setup?: 'lockfile' | 'none';
  landing?: Record<string, 'manual' | 'pull_request'>;
  board?: boolean;
}

function Frame() {
  const at = useRouter((s) => s.route.screen);
  return at === 'setup' ? <SetupScreen /> : at === 'settings' ? <SettingsScreen /> : <p>Another screen</p>;
}

let mock: Mock;
async function open(w: World = {}) {
  mock = await setupMockApp();
  link = undefined;
  const { invoke, real } = mock;
  await useSettings.getState().load();
  if (w.landing) await useSettings.getState().update({ agents: { landing: { mode: w.landing } } });
  const meta = (await real('artifacts.list', { kind: 'board' }))[0]!;
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true }) });
  useProjects.setState({ list: w.projects ?? [], loaded: true });
  useUi.setState({ toasts: [] });
  invoke.mockImplementation(async (command, input) => {
    const own = w.main?.[command];
    if (own) return (await own(input as never)) as never;
    const answer = (): unknown => {
      switch (command) {
        case 'projects.githubRepos':
          return { available: false, repos: [] };
        case 'checks.forProject': {
          const trusted = useProjects.getState().list.find((p) => p.id === (input as { projectId: string }).projectId)?.trusted ?? false;
          const checks = trusted ? (w.checks ?? []) : [];
          const setup = w.setup === 'none' ? { kind: 'none', reason: 'no-lockfile' } : { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' };
          return { checks, trusted, accepted: !checks.length || !!w.accepted, hash: '0'.repeat(64), exists: !!checks.length, errors: [], ...(trusted ? { setup } : {}) };
        }
        case 'artifacts.list':
          return w.board ? [{ ...meta, id: 'art-board', title: 'Board' }] : [];
        case 'artifacts.get':
          return { meta: { ...meta, id: 'art-board' }, content: JSON.stringify(defaultBoard()) };
        default:
          return undefined;
      }
    };
    return (answer() ?? (await real(command, input))) as never;
  });
  useRouter.setState({ route: { screen: 'setup', params: { step: 'project' } }, back: [], forward: [] });
  // As in development, where every effect runs twice.
  render(<Frame />, { wrapper: StrictMode });
}

/** Main lists the project (`projects.changed`) before its command answers. */
const adds = (p: Project) => async () => {
  await act(async () => useProjects.getState().set([p, ...useProjects.getState().list]));
  return p;
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const way = (name: string) => act(async () => void fireEvent.click(screen.getByRole('tab', { name })));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (command: string) => mock.invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);
const route = () => useRouter.getState().route;
/** The first Settings route: Settings takes the block's name out of it once it scrolled there. */
let link: Route | undefined;
useRouter.subscribe(({ route: r }) => {
  if (r.screen === 'settings') link ??= r;
});
const toasts = () => useUi.getState().toasts.map((t) => t.message);
const setupList = (projectId: string) => ({ screen: 'settings', params: { section: 'projects', anchor: 'project-setup', projectId, from: 'setup' } });
const onItsList = (name: string) => waitFor(() => expect(link).toEqual(setupList(name)));

beforeEach(() => localStorage.setItem('oide.newProject.parent', PARENT));
afterEach(() => {
  cleanup();
  localStorage.clear();
  useAgents.setState({ byId: {}, order: [] });
  useCloning.setState({ running: null });
  useSetup.setState({ state: null });
  useSetupListHidden.setState({ hidden: {} });
});

describe('the ways in, on the page', () => {
  it('has the three of the dialog, without its Cancel, and says what comes next', async () => {
    await open();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Open folder', 'Clone repository', 'New repository']);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Add your first project' }));
    for (const [name, field] of [['Open folder'], ['Clone repository', 'Repository'], ['New repository', 'Name']] as const) {
      await way(name);
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      // On a page the person is still at the tabs.
      if (field) expect(document.activeElement).not.toBe(screen.getByLabelText(field));
    }
    expect(screen.getAllByRole('term').map((t) => t.textContent)).toEqual(['Checks', 'Dependencies', 'How work lands', 'A board']);
  });

  it('Open folder goes on to its setup list, and Go on with setup there opens Ready', async () => {
    const shop = project('shop');
    await open({ main: { 'dialog.pickFolder': () => shop.path, 'projects.open': adds(shop) } });
    await press('Choose folder…');
    await onItsList('shop');
    expect(sent('projects.open')).toEqual([{ path: shop.path }]);
    expect(toasts()).toEqual(['Opened shop']);
    expect(await screen.findByRole('heading', { name: 'Set up shop' })).toBeTruthy();

    await press('Go on with setup');
    expect(route()).toEqual({ screen: 'setup', params: { step: 'finish' } });
    expect(screen.getByRole('button', { name: 'First project, done' })).toBeTruthy();
  });

  it('a folder without git can be initialized there, or another one chosen', async () => {
    const path = `${PARENT}/plain`;
    await open({
      main: {
        'dialog.pickFolder': () => path,
        'projects.open': () => Promise.reject(new Error(`[not_a_repo] ${path} is not a git repository`)),
        'projects.initFolder': adds(project('plain')),
      },
    });
    await press('Choose folder…');
    expect(screen.getByText(/is not a git repository yet/).textContent).toContain(path);
    expect(button('Choose another…').disabled).toBe(false);
    await press('Initialize git');
    await onItsList('plain');
    expect(sent('projects.initFolder')).toEqual([{ path, commitFiles: true }]);
  });

  it('Clone shows its progress and can be cancelled; the page says so', async () => {
    let end: (p: Project | null) => void = () => {};
    await open({ main: { 'projects.clone': () => new Promise((r) => (end = r)), 'projects.cancelClone': () => (end(null), { ok: true }) } });
    await way('Clone repository');
    type('Repository', 'octo/shop');
    await press('Clone');
    act(() => mock.bridge.emit('projects.cloneProgress', { phase: 'Receiving objects', percent: 42 }));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
    expect(screen.getByRole<HTMLButtonElement>('tab', { name: 'Open folder' }).disabled).toBe(true);
    await press('Cancel clone');
    expect(screen.getByRole('alert').textContent).toBe('Clone cancelled. Nothing was left behind.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(route().screen).toBe('setup');
    expect(toasts()).toEqual([]);
  });

  it('a clone whose trust question got Not now goes on too: its list starts with Trust', async () => {
    await open({ main: { 'projects.clone': adds(project('shop', { trusted: false })) } });
    await way('Clone repository');
    type('Repository', 'octo/shop');
    await press('Clone');
    await onItsList('shop');
    expect(sent('projects.clone')).toEqual([{ url: 'https://github.com/octo/shop.git', parent: PARENT, name: 'shop', source: 'url' }]);
    expect(await screen.findByRole('button', { name: 'Trust this project…' })).toBeTruthy();
    expect(button('Go on with setup')).toBeTruthy();
  });

  it('New repository goes on to its setup list', async () => {
    await open({ main: { 'projects.create': adds(project('fresh')) } });
    await way('New repository');
    type('Name', 'fresh');
    await press('Create repository');
    await onItsList('fresh');
    expect(sent('projects.create')).toEqual([{ parent: PARENT, name: 'fresh', readme: true }]);
  });

  it('nothing is asked before main said which projects there are', async () => {
    await open();
    act(() => useProjects.setState({ list: [], loaded: false }));
    expect(screen.queryByRole('tablist')).toBeNull();
    act(() => useProjects.setState({ loaded: true }));
    expect(screen.getByRole('tablist')).toBeTruthy();
  });
});

describe('leaving while a clone runs', () => {
  let end: { ok(p: Project | null): void; fail(err: Error): void };
  const start = async () => {
    await open({ main: { 'projects.clone': () => new Promise((ok, fail) => (end = { ok, fail })), 'projects.cancelClone': () => (end.ok(null), { ok: true }) } });
    await way('Clone repository');
    type('Repository', 'octo/shop');
    await press('Clone');
    await press(/^(Skip this step|Continue)$/);
    expect(route()).toEqual({ screen: 'setup', params: { step: 'finish' } });
    expect(toasts()).toEqual(['Still cloning shop. oIDE tells you when it is done.']);
  };

  it('it goes on; when it is done a message says so and leads to its list, and nobody is moved', async () => {
    await start();
    await act(async () => end.ok(await adds(project('shop'))()));
    expect(route()).toEqual({ screen: 'setup', params: { step: 'finish' } });
    const said = useUi.getState().toasts.at(-1)!;
    expect(said).toMatchObject({ message: 'Cloned shop', level: 'success', action: { label: 'Set it up' } });
    act(() => said.action!.run());
    expect(link).toEqual(setupList('shop'));
  });

  it('back on the step it is still there, with its progress and Cancel clone', async () => {
    await start();
    await press('Back');
    act(() => mock.bridge.emit('projects.cloneProgress', { phase: 'Receiving objects', percent: 60 }));
    expect(screen.getByRole('tab', { name: 'Clone repository' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('60');
    await press('Cancel clone');
    expect(toasts().at(-1)).toBe('Clone of shop cancelled. Nothing was left behind.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByLabelText('Repository')).toBeTruthy();
  });

  it('one that fails says so', async () => {
    await start();
    await act(async () => end.fail(new Error('[clone_failed] Repository not found.')));
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ level: 'error', message: "Couldn't clone shop: Repository not found." });
  });
});

describe('with a project', () => {
  it('partly set up: how far it is, and Go on setting it up', async () => {
    await open({ projects: [project('shop')] });
    expect(await screen.findByText('2 of 5 parts set up')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    await press('Go on setting it up');
    expect(link).toEqual(setupList('shop'));
  });

  it('not trusted: nothing that needs trust counts', async () => {
    await open({ projects: [project('shop', { trusted: false })] });
    expect(await screen.findByText('0 of 5 parts set up')).toBeTruthy();
  });

  it('fully set up: Open its settings, which leaves a hidden list hidden', async () => {
    await open({ projects: [project('shop')], checks: [CHECK], accepted: true, landing: { shop: 'pull_request' }, board: true });
    expect(await screen.findByText('5 of 5 parts set up')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Go on setting it up' })).toBeNull();
    useSetupListHidden.getState().setHidden('shop', true);
    await press('Open its settings');
    expect(link).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project', projectId: 'shop', from: 'setup' } });
    expect(button('Go on with setup')).toBeTruthy();
    expect(useSetupListHidden.getState().hidden).toEqual({ shop: true });
  });

  it('with several, the one used last: by its agents, or because it was added since', async () => {
    const agent = (projectId: string, updatedAt: number) => ({ id: `a-${projectId}`, projectId, updatedAt }) as AgentSummary;
    await open({ projects: [project('docs'), project('shop'), project('api', { createdAt: 5 })] });
    expect(screen.getByRole('region', { name: 'api' })).toBeTruthy();
    act(() => useAgents.setState({ byId: { a: agent('docs', 10), b: agent('shop', 20) } }));
    expect(screen.getByRole('region', { name: 'shop' })).toBeTruthy();
    act(() => useProjects.setState({ list: [...useProjects.getState().list, project('late', { createdAt: 30 })] }));
    expect(screen.getByRole('region', { name: 'late' })).toBeTruthy();
  });
});
