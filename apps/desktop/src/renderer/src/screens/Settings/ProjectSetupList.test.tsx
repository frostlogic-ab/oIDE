// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultBoard, SetupState, type CommandOutput, type ProjectCheck, type ProjectScript } from '@oide/protocol';
import { openProjectSettings } from '../../lib/projectSettings';
import { usePrAvailabilityStore } from '../../stores/prAvailability';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useSetup } from '../../stores/setup';
import { useUi } from '../../stores/ui';
import { useNewArtifact } from '../Artifacts/newArtifactStore';
import { setupMockApp } from '../SourceControl/testing';
import SettingsScreen from './index';
import { ProjectsSection } from './OtherSections';
import { useProjectPanels } from './ProjectPanels';
import { useSetupListHidden } from './ProjectSetupList';

const ID = 'docs-site';
const HIDDEN_KEY = 'oide.settings.projectSetupHidden';
const CHECKS: ProjectCheck[] = [
  { id: 'typecheck', name: 'Typecheck', command: 'pnpm run typecheck', timeoutSec: 900 },
  { id: 'lint', name: 'Lint', command: 'pnpm run lint', timeoutSec: 900 },
  { id: 'test', name: 'Test', command: 'pnpm run test', timeoutSec: 900 },
  { id: 'build', name: 'Build', command: 'pnpm run build', timeoutSec: 900 },
];
const LOCKFILE = { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' } as const;

afterEach(() => {
  cleanup();
  localStorage.clear();
  useProjectPanels.setState({ expanded: {} });
  useSetupListHidden.setState({ hidden: {} });
  useSetup.setState({ state: null });
  useNewArtifact.setState({ request: null });
  usePrAvailabilityStore.setState({ byProject: {} });
});

type Info = CommandOutput<'checks.forProject'>;
interface World {
  trusted?: boolean;
  checks?: ProjectCheck[];
  accepted?: boolean;
  setup?: Info['setup'];
  errors?: string[];
  scripts?: ProjectScript[];
  landing?: 'manual' | 'pull_request' | 'merge_main';
  said?: 'manual' | 'pull_request' | 'merge_main';
  board?: 'queue' | 'no-queue';
  noPr?: CommandOutput<'git.prAvailable'>;
  /** Commands that fail, with main's error. */
  refuse?: Record<string, string>;
}

/** docs-site alone in Settings › Projects, with main's answers from `world`, which the commands change. */
async function open(world: World = {}, { screen: whole = false } = {}) {
  const w: World = { trusted: true, ...world };
  const { invoke, real } = await setupMockApp();
  useProjects.setState({ list: useProjects.getState().list.filter((p) => p.id === ID).map((p) => ({ ...p, trusted: w.trusted! })) });
  await useSettings.getState().load();
  if (w.landing) await useSettings.getState().update({ agents: { landing: { mode: { [ID]: w.landing } } } });
  if (w.said) useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, answers: { land: w.said } }) });
  useUi.setState({ toasts: [] });
  const project = () => useProjects.getState().list[0]!;
  const content = () => {
    const board = defaultBoard();
    return JSON.stringify(w.board === 'queue' ? board : { ...board, columns: board.columns.slice(0, 1), roles: {} });
  };
  const meta = (await real('artifacts.list', { kind: 'board' }))[0]!;
  invoke.mockImplementation(async (command, input) => {
    const refusal = w.refuse?.[command];
    if (refusal) throw new Error(refusal);
    const answer = (): unknown => {
      switch (command) {
        case 'checks.forProject': {
          const checks = project().trusted ? (w.checks ?? []) : [];
          return { checks, trusted: project().trusted, accepted: !checks.length || !!w.accepted, hash: String(checks.length).padStart(64, '0'), exists: !!checks.length, errors: w.errors ?? [], ...(project().trusted ? { setup: w.setup ?? LOCKFILE } : {}) };
        }
        case 'checks.save':
          Object.assign(w, { checks: (input as { checks: ProjectCheck[] }).checks, accepted: true });
          return { hash: '1'.repeat(64) };
        case 'checks.accept':
          w.accepted = true;
          return { ok: true };
        case 'projects.trust':
          return { ...project(), trusted: true };
        case 'artifacts.list':
          return w.board ? [{ ...meta, id: 'art-docs', title: 'Docs board', projectId: ID }] : [];
        case 'artifacts.get':
          return { meta: { ...meta, id: 'art-docs' }, content: content() };
        case 'git.prAvailable':
          return w.noPr ?? { available: true };
        case 'scripts.list':
          return w.scripts;
        default:
          return undefined;
      }
    };
    return (answer() ?? (await real(command, input))) as never;
  });
  function Live() {
    return <ProjectsSection projects={useProjects((s) => s.list)} errors={[]} settings={useSettings((s) => s.settings)} />;
  }
  render(whole ? <SettingsScreen /> : <Live />);
  const sent = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);
  return { invoke, sent, world: w };
}

const list = () => screen.findByRole('region', { name: /^(Set up docs-site|docs-site is ready for Autopilot)$/ });
const part = async (id: string) => (await list()).querySelector<HTMLElement>(`[data-setup-part="${id}"]`)!;
const doneParts = async () => [...(await list()).querySelectorAll<HTMLElement>('[data-done="true"]')].map((el) => el.dataset.setupPart);
const button = async (name: string | RegExp) => within(await list()).findByRole<HTMLButtonElement>('button', { name });
const click = async (name: string | RegExp) => {
  const b = await button(name);
  await act(async () => void fireEvent.click(b));
};
const count = async (n: number) => waitFor(async () => expect(within(await list()).getByRole('status').textContent).toBe(`${n} of 5 done`));
const errors = () => useUi.getState().toasts.filter((t) => t.level === 'error');

describe("a project's setup list: the design's five states", () => {
  it('Just added: trusted, with a lockfile, and three parts left', async () => {
    await open({ said: 'pull_request' });
    await count(2);
    expect(screen.getByRole('heading', { name: 'Set up docs-site' })).toBeTruthy();
    expect(await doneParts()).toEqual(['trust', 'dependencies']);
    expect((await part('dependencies')).textContent).toContain('New worktrees install from pnpm-lock.yaml by themselves.');
    await button('Add all 4…');
    // Each command is there to read before the question.
    expect(within(await part('checks')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(CHECKS.map((c) => c.name + c.command));
    expect((await part('landing')).textContent).toContain('Manual now. In setup you said pull request.');
    await button('Use Pull request');
    await button('Keep Manual');
    await button('Create a board…');
  });

  it('Not trusted: Trust first, and what needs it says so', async () => {
    await open({ trusted: false });
    await count(0);
    await button('Trust this project…');
    for (const id of ['dependencies', 'checks', 'landing']) {
      expect((await part(id)).textContent).toContain('After Trust.');
      expect(within(await part(id)).queryByRole('button')).toBeNull();
    }
    await button('Create a board…');
  });

  it('Accepting checks: the question is open in main, and the button waits', async () => {
    const { invoke } = await open();
    await button('Add all 4…');
    const answer = invoke.getMockImplementation()!;
    let yes = () => {};
    invoke.mockImplementation(async (command, input) => {
      if (command === 'checks.save') await new Promise<void>((r) => (yes = r));
      return answer(command, input) as never;
    });
    await click('Add all 4…');
    expect((await button('Add all 4…')).disabled).toBe(true);
    expect(await doneParts()).toEqual(['trust', 'dependencies']);
    await act(async () => yes());
    await waitFor(async () => expect((await part('checks')).textContent).toContain('4 checks accepted: Typecheck, Lint, Test, Build.'));
  });

  it('Partly done: the checks are accepted, landing and the board are left', async () => {
    await open({ checks: CHECKS, accepted: true });
    await count(3);
    expect(await doneParts()).toEqual(['trust', 'dependencies', 'checks']);
    expect((await part('landing')).textContent).toContain('Manual now: you open pull requests or merge by hand.');
    expect(within(await part('landing')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Keep Manual']);
  });

  it('All set: ready for Autopilot, and the board opens', async () => {
    await open({ checks: CHECKS, accepted: true, landing: 'pull_request', board: 'queue' });
    await count(5);
    expect(screen.getByRole('heading', { name: 'docs-site is ready for Autopilot' })).toBeTruthy();
    expect((await part('landing')).textContent).toContain('Pull request.');
    await click('Open the board');
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-docs', open: true } });
  });
});

describe('what each button does', () => {
  it('Trust this project asks the trust question; "Not now" changes nothing and is no error', async () => {
    const { sent, world } = await open({ trusted: false, refuse: { 'projects.trust': '[declined] The project was not trusted.' } });
    await click('Trust this project…');
    expect(sent('projects.trust')).toEqual([{ projectId: ID, trusted: true, ask: true }]);
    expect(useUi.getState().toasts).toEqual([]);
    await count(0);
    world.refuse = {};
    await click('Trust this project…');
    await count(2);
  });

  it('Add all adds, saves and accepts with one checks.save and no checks.accept', async () => {
    const { sent } = await open();
    await click('Add all 4…');
    await count(3);
    expect(sent('checks.save')).toEqual([{ projectId: ID, checks: CHECKS }]);
    expect(sent('checks.accept')).toEqual([]);
    // The editor below shows them as saved.
    const editor = await screen.findByRole('list', { name: 'Checks for docs-site' });
    expect(within(editor).getAllByRole('textbox', { name: /^Command of/ })).toHaveLength(4);
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('cancelling the checks question saves nothing and is no error; a real failure says so', async () => {
    const { world } = await open({ refuse: { 'checks.save': '[declined] The checks were not accepted.' } });
    await click('Add all 4…');
    expect((await button('Add all 4…')).disabled).toBe(false);
    expect(useUi.getState().toasts).toEqual([]);
    world.refuse = { 'checks.save': '[internal] Disk full' };
    await click('Add all 4…');
    expect(errors().map((t) => t.message)).toEqual(["Couldn't save the checks: Disk full"]);
  });

  it('Add all keeps the unsaved edits of the checks editor, beside the checks it saved', async () => {
    const { sent } = await open();
    await button('Add all 4…');
    // One of their own, and one of the found ones already added there.
    fireEvent.click(screen.getByRole('button', { name: 'Add Lint: pnpm run lint' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add check' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of check 2' }), { target: { value: 'Links' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Command of Links' }), { target: { value: 'pnpm links' } });
    await click('Add all 4…');
    const editor = await screen.findByRole('list', { name: 'Checks for docs-site' });
    await waitFor(() => expect(within(editor).getAllByRole<HTMLInputElement>('textbox', { name: /^Name of/ }).map((i) => i.value)).toEqual(['Typecheck', 'Lint', 'Test', 'Build', 'Links']));
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    // Saving them drops none of the four.
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save checks' })));
    expect(sent('checks.save').at(-1)).toEqual({ projectId: ID, checks: [...CHECKS, { id: 'links', name: 'Links', command: 'pnpm links', timeoutSec: 900 }] });
  });

  it('checks the project already declares are accepted as they are: nothing is written', async () => {
    const { sent } = await open({ checks: CHECKS.slice(0, 2), accepted: false });
    await click('Accept all 2…');
    await count(3);
    expect(sent('checks.accept')).toEqual([{ projectId: ID, hash: '2'.padStart(64, '0') }]);
    expect(sent('checks.save')).toEqual([]);
  });

  it('with no scripts found it says so and opens the checks editor', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    await open({ scripts: [] });
    await click('Open the checks editor');
    expect((await part('checks')).textContent).toContain('oIDE found no typecheck, lint, test or build script');
    await waitFor(() => expect(scrolled).toEqual([`settings-checks-${ID}`]));
    expect(document.activeElement?.id).toBe(`settings-checks-${ID}`);
  });

  it('a checks.json that cannot be read is never written over', async () => {
    await open({ errors: ['Unexpected end of JSON input'] });
    await button('Open the checks editor');
    expect(within(await part('checks')).queryByRole('button', { name: /^Add/ })).toBeNull();
  });

  it('no lockfile and no command: dependencies are not done, with a way to Setup command', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    await open({ setup: { kind: 'none', reason: 'no-lockfile' } });
    await count(1);
    await click('Setup command');
    await waitFor(() => expect(scrolled).toEqual([`settings-setup-${ID}`]));
  });

  it('Keep Manual saves manual, so it counts as chosen', async () => {
    const { sent } = await open();
    await click('Keep Manual');
    expect(sent('settings.update')).toEqual([{ patch: { agents: { landing: { mode: { [ID]: 'manual' } } } } }]);
    await count(3);
    expect((await part('landing')).textContent).toContain('Manual.');
  });

  it('what they said in setup is offered, and says when this project cannot open pull requests', async () => {
    const { sent } = await open({ said: 'pull_request', noPr: { available: false, missing: 'remote' } });
    await waitFor(async () => expect((await part('landing')).textContent).toContain('This project has no git remote to open a pull request against.'));
    await click('Use Pull request');
    expect(sent('settings.update')).toEqual([{ patch: { agents: { landing: { mode: { [ID]: 'pull_request' } } } } }]);
  });

  it('Merge into main is off until the checks are accepted, then saves what Landing saves', async () => {
    const { sent } = await open({ said: 'merge_main', checks: CHECKS, accepted: false });
    const merge = await button('Use Merge into main');
    expect(merge.disabled).toBe(true);
    expect(document.getElementById(merge.getAttribute('aria-describedby')!)!.textContent).toBe('Accept the checks first: oIDE merges only after they pass.');
    await click('Accept all 4…');
    await waitFor(() => expect(merge.disabled).toBe(false));
    await click('Use Merge into main');
    expect(sent('settings.update')).toEqual([{ patch: { agents: { landing: { mode: { [ID]: 'merge_main' }, localMerge: { [ID]: { push: true } } } } } }]);
  });

  it('Create a board opens New board for this project, with a title; a board without a queue is not enough', async () => {
    await open({ board: 'no-queue' });
    await click('Create a board…');
    expect(useNewArtifact.getState().request).toEqual({ kind: 'board', projectId: ID, title: 'docs-site board' });
  });
});

describe('Hide and the project-setup link', () => {
  it('Hide puts the list away on this computer, and the panel takes the focus', async () => {
    await open();
    await click('Hide the setup list of docs-site');
    expect(screen.queryByRole('region', { name: 'Set up docs-site' })).toBeNull();
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY)!)).toEqual({ [ID]: true });
    expect(document.activeElement?.id).toBe(`settings-project-${ID}`);
    // The settings below it stay.
    expect(screen.getByRole('heading', { name: 'Landing' })).toBeTruthy();
  });

  it('a link to project-setup opens the panel, shows a hidden list again and scrolls to it', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    useSetupListHidden.getState().setHidden(ID, true);
    openProjectSettings(ID, 'project-setup');
    const route = useRouter.getState().route;
    await open({}, { screen: true });
    useRouter.setState({ route });
    await list();
    await waitFor(() => expect(scrolled).toEqual([`settings-project-setup-${ID}`]));
    expect(document.activeElement?.id).toBe(`settings-project-setup-${ID}`);
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY)!)).toEqual({});
    // It stays once the link is used.
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects' } }));
    expect(await list()).toBeTruthy();
  });
});

it('sends project_setup_part once for a part that becomes done, and nothing for those that were', async () => {
  const { sent } = await open();
  await useSettings.getState().update({ privacy: { usageAnalytics: true } });
  await count(2);
  await click('Keep Manual');
  await count(3);
  const events = sent('telemetry.track').filter((e) => (e as { name?: string }).name === 'project_setup_part');
  expect(events).toEqual([{ type: 'event', name: 'project_setup_part', props: { part: 'landing' } }]);
});
