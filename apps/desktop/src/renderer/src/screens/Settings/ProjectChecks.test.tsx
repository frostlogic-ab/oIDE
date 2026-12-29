// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setupMockApp } from '../SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { settingsAnchorId, useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import { AgentsSection } from './AgentsSection';
import { ProjectsSection } from './OtherSections';
import { useProjectPanels } from './ProjectPanels';

afterEach(() => {
  cleanup();
  localStorage.clear();
  useProjectPanels.setState({ expanded: {} });
});

const projectsSection = () => render(<ProjectsSection projects={useProjects.getState().list} errors={[]} settings={useSettings.getState().settings} />);
/** The project's checks, once its panel (collapsed by default) is opened. */
const checksOf = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name, expanded: false }));
  return screen.findByRole('list', { name: `Checks for ${name}` });
};

describe('Settings › Projects › Checks', () => {
  it('edits, reorders and saves a project’s checks with ids made from their names', async () => {
    const { invoke } = await setupMockApp();
    projectsSection();
    const list = await checksOf('billing-api');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    const section = list.closest('section')!;
    const save = within(section).getByRole('button', { name: 'Save checks' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.click(within(section).getByRole('button', { name: 'Add check' }));
    // An empty row cannot be saved.
    expect(save.disabled).toBe(true);
    fireEvent.change(within(section).getByRole('textbox', { name: 'Name of check 3' }), { target: { value: 'Unit tests (fast)' } });
    fireEvent.change(within(section).getByRole('textbox', { name: 'Command of Unit tests (fast)' }), { target: { value: 'pnpm vitest run' } });
    fireEvent.change(within(section).getByRole('spinbutton', { name: 'Timeout of Unit tests (fast) in seconds' }), { target: { value: '120' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Move Unit tests (fast) up' }));
    fireEvent.click(within(section).getByRole('button', { name: 'Remove Typecheck' }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('checks.save', {
        projectId: 'billing-api',
        checks: [
          { id: 'unit-tests-fast', name: 'Unit tests (fast)', command: 'pnpm vitest run', timeoutSec: 120 },
          { id: 'tests', name: 'Tests', command: 'pnpm run test', timeoutSec: 900 },
        ],
      }),
    );
    await waitFor(() => expect(save.disabled).toBe(true));
  });

  it.each([
    ['Cancel in main: no error', '[declined] The checks were not accepted.', []],
    ['a file that cannot be written: the error says so', '[internal] The disk is full.', ["Couldn't save the checks: The disk is full."]],
  ])('a list that was not saved keeps its edits, and Save can be pressed again. %s', async (_name, refusal, errors) => {
    const { invoke, real } = await setupMockApp();
    useUi.setState({ toasts: [] });
    invoke.mockImplementation(async (command, input) => {
      if (command === 'checks.save') throw new Error(refusal);
      return (await real(command, input)) as never;
    });
    projectsSection();
    const section = (await checksOf('billing-api')).closest('section')!;
    const save = within(section).getByRole('button', { name: 'Save checks' }) as HTMLButtonElement;
    fireEvent.click(within(section).getByRole('button', { name: 'Remove Typecheck' }));
    fireEvent.click(save);
    expect(save.disabled).toBe(true);
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(invoke).toHaveBeenCalledWith('checks.save', expect.anything());
    expect(within(section).queryByRole('button', { name: 'Remove Typecheck' })).toBeNull();
    expect(useUi.getState().toasts.map((t) => [t.level, t.message])).toEqual(errors.map((e) => ['error', e]));
  });

  it('adds, keeps, changes and removes a check’s rerun of failing test files, and flags a slow check without one', async () => {
    const { invoke } = await setupMockApp();
    projectsSection();
    const list = await checksOf('oide');
    const section = list.closest('section')!;
    const save = within(section).getByRole('button', { name: 'Save checks' }) as HTMLButtonElement;
    const saved = () => invoke.mock.calls.filter(([c]) => c === 'checks.save').at(-1)![1] as { checks: Array<{ id: string; rerunFiles?: unknown }> };
    const rerunOf = (id: string) => saved().checks.find((c) => c.id === id)!.rerunFiles;
    const hint = /^A flaky test reruns this whole check \(about 5 min\)/;

    // Tests typically take 5 min and have no rerun: the hint. Typecheck and Lint are quick: none.
    expect(within(list).getAllByText(hint)).toHaveLength(1);
    expect(within(within(list).getAllByRole('listitem')[2]!).getByText(hint)).toBeTruthy();

    // Collapsed by default; a real button opens it.
    const toggle = within(section).getByRole('button', { name: 'Rerun only the failing test files of Tests' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(section).queryByRole('textbox', { name: 'Rerun command of Tests' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const command = within(section).getByRole('textbox', { name: 'Rerun command of Tests' });
    const report = within(section).getByRole('textbox', { name: 'Report file of Tests' });
    expect(command.closest('label')!.textContent).toContain('Rerun command');
    expect(report.closest('label')!.textContent).toContain('Report file');

    // No {files}: cannot be saved, and the field says why.
    fireEvent.change(command, { target: { value: 'pnpm vitest run' } });
    expect(save.disabled).toBe(true);
    expect(command.getAttribute('aria-invalid')).toBe('true');
    expect(within(section).getByText(/Rerun command: Must contain \{files\}/)).toBeTruthy();
    expect(within(section).getByText(/Report file: Enter the report file/)).toBeTruthy();
    fireEvent.change(command, { target: { value: 'pnpm vitest run {files}' } });
    // A report outside the worktree, or too long.
    fireEvent.change(report, { target: { value: '../report.json' } });
    expect(save.disabled).toBe(true);
    expect(report.getAttribute('aria-invalid')).toBe('true');
    expect(within(section).getByText('Report file: Must stay inside the worktree: no ..')).toBeTruthy();
    fireEvent.change(report, { target: { value: 'r'.repeat(301) } });
    expect(save.disabled).toBe(true);
    expect(within(section).getByText('Report file: At most 300 characters')).toBeTruthy();
    fireEvent.change(report, { target: { value: 'test-results/vitest.json' } });
    expect(save.disabled).toBe(false);
    // Set: no hint any more.
    expect(within(list).queryByText(hint)).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(rerunOf('tests')).toEqual({ command: 'pnpm vitest run {files}', report: 'test-results/vitest.json' }));
    expect(rerunOf('lint')).toBeUndefined();
    await waitFor(() => expect(save.disabled).toBe(true));

    // Loaded with it and left untouched: another row's edit keeps it.
    fireEvent.change(within(section).getByRole('textbox', { name: 'Name of Lint' }), { target: { value: 'ESLint' } });
    fireEvent.click(save);
    await waitFor(() => expect(saved().checks.find((c) => c.id === 'lint')).toMatchObject({ name: 'ESLint' }));
    expect(rerunOf('tests')).toEqual({ command: 'pnpm vitest run {files}', report: 'test-results/vitest.json' });
    await waitFor(() => expect(save.disabled).toBe(true));

    // Changed: an edit marks the editor dirty.
    const command2 = () => within(section).getByRole('textbox', { name: 'Rerun command of Tests' });
    // Still open after the saves; collapsed, the command shows beside the toggle.
    const toggleTests = () => within(section).getByRole('button', { name: 'Rerun only the failing test files of Tests' });
    expect(toggleTests().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggleTests());
    expect(within(section).queryByRole('textbox', { name: 'Rerun command of Tests' })).toBeNull();
    expect(within(list).getByText('pnpm vitest run {files}')).toBeTruthy();
    fireEvent.click(toggleTests());
    fireEvent.change(command2(), { target: { value: 'npx vitest run {files}' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(rerunOf('tests')).toEqual({ command: 'npx vitest run {files}', report: 'test-results/vitest.json' }));
    await waitFor(() => expect(save.disabled).toBe(true));

    // Cleared both: removed, and the hint is back.
    fireEvent.change(command2(), { target: { value: '' } });
    fireEvent.change(within(section).getByRole('textbox', { name: 'Report file of Tests' }), { target: { value: '' } });
    expect(save.disabled).toBe(false);
    expect(within(list).getByText(hint)).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(saved().checks.find((c) => c.id === 'tests')).not.toHaveProperty('rerunFiles'));
  });

  it('on a phone every text field of a check has a line of its own, also those of its rerun', async () => {
    await setupMockApp();
    projectsSection();
    const list = await checksOf('billing-api');
    const [first] = within(list).getAllByRole('listitem');
    fireEvent.click(within(first!).getByRole('button', { name: /^Rerun only the failing test files/ }));
    const fields = within(first!).getAllByRole('textbox');
    expect(fields).toHaveLength(4);
    for (const field of fields) expect(['phone:w-full', 'phone:basis-full'].some((c) => field.classList.contains(c)), field.getAttribute('aria-label')!).toBe(true);
    for (const name of [/^Rerun command/, /^Report file/]) expect(within(first!).getByRole('textbox', { name }).closest('label')!.classList.contains('phone:flex-wrap')).toBe(true);
  });

  it('refuses a timeout out of range', async () => {
    await setupMockApp();
    projectsSection();
    const section = (await checksOf('oide')).closest('section')!;
    fireEvent.change(within(section).getByRole('spinbutton', { name: 'Timeout of Tests in seconds' }), { target: { value: '5000' } });
    expect((within(section).getByRole('button', { name: 'Save checks' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(section).getByText('Timeout: 1 to 3600 seconds')).toBeTruthy();
  });

  it('suggests the project’s own scripts that are not in the list yet', async () => {
    const { invoke } = await setupMockApp();
    projectsSection();
    const section = (await checksOf('billing-api')).closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: 'Suggest from scripts' }));
    const suggested = await within(section).findByRole('list', { name: 'Suggested checks' });
    expect(invoke).toHaveBeenCalledWith('scripts.list', { root: '/Users/you/code/billing-api' });
    // typecheck and test are already there (same command).
    expect(within(suggested).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Add Lint: pnpm run lint', 'Add Build: pnpm run build']);
    fireEvent.click(within(suggested).getByRole('button', { name: 'Add Lint: pnpm run lint' }));
    expect((within(section).getByRole('textbox', { name: 'Command of Lint' }) as HTMLInputElement).value).toBe('pnpm run lint');
    expect(within(suggested).queryByRole('button', { name: /Add Lint/ })).toBeNull();
  });

  describe('a project with no checks', () => {
    /** billing-api starts with none (what `checks.save` writes is kept), and has these scripts. */
    const withNoChecks = async (scripts: string[] | Error, errors: string[] = []) => {
      const { invoke, real } = await setupMockApp();
      let saved = false;
      invoke.mockImplementation(async (command, input) => {
        if (command === 'scripts.list') {
          if (scripts instanceof Error) throw scripts;
          return scripts.map((name) => ({ id: `pnpm:package.json:${name}`, name, runner: 'pnpm', command: `pnpm run ${name}`, file: 'package.json' })) as never;
        }
        const out = await real(command, input);
        if (command === 'checks.save') saved = true;
        return (command === 'checks.forProject' && !saved ? { ...(out as object), checks: [], hash: 'none', accepted: true, exists: false, errors } : out) as never;
      });
      projectsSection();
      fireEvent.click(screen.getByRole('button', { name: 'billing-api', expanded: false }));
      const section = await screen.findByRole('region', { name: 'Checks' });
      return { invoke, section };
    };
    const calls = (invoke: { mock: { calls: unknown[][] } }, command: string) => invoke.mock.calls.filter(([c]) => c === command);

    it('shows its scripts as suggestions without a click; Add all fills the editor, unsaved, and Save sends every command', async () => {
      const { invoke, section } = await withNoChecks(['dev', 'test', 'typecheck', 'lint']);
      const box = await within(section).findByRole('group', { name: 'oIDE found these in your project' });
      const rows = within(within(box).getByRole('list', { name: 'Suggested checks' })).getAllByRole('listitem');
      expect(rows.map((r) => r.textContent)).toEqual(['Typecheckpnpm run typecheckAdd', 'Lintpnpm run lintAdd', 'Testpnpm run testAdd']);
      expect(within(section).queryByRole('button', { name: 'Suggest from scripts' })).toBeNull();

      fireEvent.click(within(box).getByRole('button', { name: 'Add all' }));
      expect(within(section).getAllByRole('textbox', { name: /^Command of/ }).map((i) => (i as HTMLInputElement).value)).toEqual(['pnpm run typecheck', 'pnpm run lint', 'pnpm run test']);
      expect(within(section).queryByRole('group', { name: 'oIDE found these in your project' })).toBeNull();
      // Only the editor changed: nothing is written or accepted before Save.
      expect(calls(invoke, 'checks.save')).toHaveLength(0);
      expect(calls(invoke, 'checks.accept')).toHaveLength(0);

      const save = within(section).getByRole('button', { name: 'Save checks' }) as HTMLButtonElement;
      expect(save.disabled).toBe(false);
      fireEvent.click(save);
      // `checks.save` is what opens the native confirmation in main, with the commands it is given.
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('checks.save', {
          projectId: 'billing-api',
          checks: [
            { id: 'typecheck', name: 'Typecheck', command: 'pnpm run typecheck', timeoutSec: 900 },
            { id: 'lint', name: 'Lint', command: 'pnpm run lint', timeoutSec: 900 },
            { id: 'test', name: 'Test', command: 'pnpm run test', timeoutSec: 900 },
          ],
        }),
      );
      // Saved: the project has checks now, so suggestions are behind the button again.
      expect(await within(section).findByRole('button', { name: 'Suggest from scripts' })).toBeTruthy();
      expect(within(section).queryByRole('list', { name: 'Suggested checks' })).toBeNull();
    });

    it('stops suggesting one that is added, and suggests it again after Discard', async () => {
      const { section } = await withNoChecks(['test', 'lint']);
      fireEvent.click(await within(section).findByRole('button', { name: 'Add Lint: pnpm run lint' }));
      expect(within(section).queryByRole('button', { name: 'Add Lint: pnpm run lint' })).toBeNull();
      expect(within(section).getByRole('button', { name: 'Add Test: pnpm run test' })).toBeTruthy();
      fireEvent.click(within(section).getByRole('button', { name: 'Discard' }));
      expect(within(section).getByRole('button', { name: 'Add Lint: pnpm run lint' })).toBeTruthy();
    });

    it('with no scripts, says so and shows an example', async () => {
      const { section } = await withNoChecks(['dev']);
      const example = await within(section).findByRole('group', { name: 'Example of a check' });
      expect(example.textContent).toMatch(/oIDE found no typecheck, lint, test or build scripts/);
      expect(within(example).getByText('npm test')).toBeTruthy();
      expect(within(section).queryByRole('button', { name: 'Add all' })).toBeNull();
      fireEvent.click(within(section).getByRole('button', { name: 'Add check' }));
      expect(within(section).queryByRole('group', { name: 'Example of a check' })).toBeNull();
    });

    it('says why when the scripts cannot be read, and tries again on Suggest from scripts', async () => {
      const { invoke, section } = await withNoChecks(new Error('[internal] EACCES'));
      expect(await within(section).findByText(/Couldn't read the project's scripts: .*EACCES/)).toBeTruthy();
      expect(within(section).queryByRole('group', { name: 'Example of a check' })).toBeNull();
      const before = calls(invoke, 'scripts.list').length;
      fireEvent.click(within(section).getByRole('button', { name: 'Suggest from scripts' }));
      await waitFor(() => expect(calls(invoke, 'scripts.list')).toHaveLength(before + 1));
    });

    it('suggests nothing on its own when checks.json has errors', async () => {
      const { invoke, section } = await withNoChecks(['test'], ['Not valid JSON']);
      expect(within(section).getByText(/Not valid JSON/)).toBeTruthy();
      expect(within(section).getByRole('button', { name: 'Suggest from scripts' })).toBeTruthy();
      expect(calls(invoke, 'scripts.list')).toHaveLength(0);
    });
  });

  it('says a list changed only when one was accepted before', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, input) => {
      const out = await real(command, input);
      return (command === 'checks.forProject' ? { ...(out as object), acceptedBefore: true } : out) as never;
    });
    projectsSection();
    const section = (await checksOf('docs-site')).closest('section')!;
    expect(within(within(section).getByRole('region', { name: 'Checks to accept' })).getByText("This project's checks changed")).toBeTruthy();
  });

  it('shows the accept banner for a list not accepted on this computer', async () => {
    const { invoke } = await setupMockApp();
    projectsSection();
    const section = (await checksOf('docs-site')).closest('section')!;
    const banner = within(section).getByRole('region', { name: 'Checks to accept' });
    // Never accepted here: the first time, not a change.
    expect(within(banner).getByText("This project has checks. oIDE runs them on agents' work once you accept them.")).toBeTruthy();
    expect(section.textContent).not.toMatch(/changed/i);
    fireEvent.click(within(banner).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('checks.accept', expect.objectContaining({ projectId: 'docs-site' })));
    await waitFor(() => expect(within(section).queryByRole('region', { name: 'Checks to accept' })).toBeNull());
  });

  it('says checks need a trusted project, with no disabled controls', async () => {
    const { invoke } = await setupMockApp();
    const p = useProjects.getState().list[0]!;
    render(<ProjectsSection projects={[{ ...p, trusted: false }]} errors={[]} settings={useSettings.getState().settings} />);
    expect(screen.getByText('Trust this project to set checks and landing.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save checks' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    // Nothing is suggested either: its scripts are not even read.
    expect(screen.queryByText('oIDE found these in your project')).toBeNull();
    expect(invoke.mock.calls.filter(([c]) => c === 'scripts.list')).toHaveLength(0);
  });
});

describe('Settings › Projects › Setup command', () => {
  const LOCKFILE_INSTALL = 'pnpm install --frozen-lockfile --prefer-offline';
  const field = async (name = 'billing-api') => {
    fireEvent.click(screen.getByRole('button', { name, expanded: false }));
    await screen.findByRole('textbox', { name: 'Setup command' });
    return screen.getByRole('region', { name: 'Setup command' });
  };
  const input = (section: HTMLElement) => within(section).getByRole('textbox', { name: 'Setup command' }) as HTMLInputElement;
  const saves = (invoke: { mock: { calls: unknown[][] } }) => invoke.mock.calls.filter(([c]) => c === 'settings.saveProjectSetup').map(([, i]) => i);

  it("suggests the lockfile's install, and sets, changes and clears the command", async () => {
    const { invoke } = await setupMockApp();
    projectsSection();
    const section = await field();
    const save = () => within(section).getByRole('button', { name: 'Save setup command' }) as HTMLButtonElement;
    expect(section.textContent).toContain('Runs once in each new worktree, for example npm install');
    expect(section.textContent).toContain(`Without one, oIDE runs ${LOCKFILE_INSTALL} (from pnpm-lock.yaml)`);
    expect(save().disabled).toBe(true);
    expect(within(section).queryByRole('button', { name: 'Clear the setup command' })).toBeNull();

    // The suggestion only fills the field.
    fireEvent.click(within(section).getByRole('button', { name: 'Use this command' }));
    expect(input(section).value).toBe(LOCKFILE_INSTALL);
    expect(saves(invoke)).toEqual([]);
    fireEvent.click(save());
    await within(section).findByRole('button', { name: 'Clear the setup command' });
    await waitFor(() => expect(save().disabled).toBe(true));

    fireEvent.change(input(section), { target: { value: 'make deps ' } });
    fireEvent.keyDown(input(section), { key: 'Enter' });
    await waitFor(() => expect(input(section).value).toBe('make deps'));

    fireEvent.click(within(section).getByRole('button', { name: 'Clear the setup command' }));
    await waitFor(() => expect(input(section).value).toBe(''));
    expect(saves(invoke)).toEqual([LOCKFILE_INSTALL, 'make deps', null].map((setup) => ({ projectId: 'billing-api', setup })));
  });

  it('keeps the text when the native dialog is cancelled, and the panel stays open while it is unsaved', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, i) => {
      if (command === 'settings.saveProjectSetup') throw new Error('[forbidden] The setup command was not saved.');
      return (await real(command, i)) as never;
    });
    projectsSection();
    const section = await field();
    fireEvent.change(input(section), { target: { value: 'make deps' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save setup command' }));
    await waitFor(() => expect(saves(invoke)).toHaveLength(1));
    await waitFor(() => expect(input(section).disabled).toBe(false));
    expect(input(section).value).toBe('make deps');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'billing-api', expanded: true }));
    expect(screen.getByRole('button', { name: 'billing-api', expanded: true })).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Discard the setup command edit' }));
    expect(input(section).value).toBe('');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('shows a command written by hand with several lines, without a field that would join them', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, i) => {
      const out = await real(command, i);
      return (command === 'checks.forProject' ? { ...(out as object), setup: { kind: 'declared', command: 'npm ci\nnpm run build' } } : out) as never;
    });
    projectsSection();
    fireEvent.click(screen.getByRole('button', { name: 'billing-api', expanded: false }));
    const section = await screen.findByRole('region', { name: 'Setup command' });
    expect((await within(section).findByText(/npm run build/)).textContent).toBe('npm ci\nnpm run build');
    expect(within(section).queryByRole('textbox')).toBeNull();
  });

  it('an untrusted project has no field to save, and says why', async () => {
    await setupMockApp();
    const p = useProjects.getState().list[0]!;
    render(<ProjectsSection projects={[{ ...p, trusted: false }]} errors={[]} settings={useSettings.getState().settings} />);
    const section = screen.getByRole('region', { name: 'Setup command' });
    expect(section.textContent).toContain('Trust this project to set a setup command');
    expect(within(section).queryByRole('textbox')).toBeNull();
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('opens on the field from the readiness station’s link', async () => {
    await setupMockApp();
    useRouter.setState({ route: { screen: 'settings', params: { section: 'projects', anchor: 'setup', projectId: 'billing-api' } }, back: [], forward: [] });
    projectsSection();
    expect(screen.getByRole('button', { name: 'billing-api', expanded: true })).toBeTruthy();
    expect((await screen.findByRole('textbox', { name: 'Setup command' })).closest('section')!.id).toBe(settingsAnchorId('setup', 'billing-api'));
    useRouter.setState({ route: { screen: 'wall', params: {} } });
  });
});

describe('Settings › Agents › checks on submit', () => {
  it('saves { agents: { verification: { checks } } }', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const settings = useSettings.getState().settings!;
    render(<AgentsSection settings={settings} />);
    const toggle = screen.getByRole('switch', { name: "Run the project's checks when an agent submits" });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { checks: false } } } }));
    expect(useSettings.getState().settings!.agents.verification.checks).toBe(false);
  });

  it('"Verify work before review": the reviewer switch (off by default) and the bound save as patches that keep the rest', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    await useSettings.getState().update({ agents: { verification: { reviewerModel: 'claude-sonnet-5-5' } } });
    const { rerender } = render(<AgentsSection settings={useSettings.getState().settings!} />);
    expect(screen.getByRole('heading', { name: 'Verify work before review' })).toBeTruthy();
    const reviewer = screen.getByRole('switch', { name: 'Ask an independent reviewer' });
    expect(reviewer.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/It uses your plan\. The Adversarial review technique does a similar job/)).toBeTruthy();
    fireEvent.click(reviewer);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { reviewer: true } } } }));

    const rounds = screen.getByRole('combobox', { name: 'Send back at most' }) as HTMLSelectElement;
    expect(rounds.value).toBe('3');
    expect([...rounds.options].map((o) => o.value)).toEqual(['1', '2', '3', '4', '5']);
    expect(screen.getByText(/Then the work is handed to you/)).toBeTruthy();
    fireEvent.change(rounds, { target: { value: '1' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { maxRounds: 1 } } } }));
    expect(useSettings.getState().settings!.agents.verification).toEqual({ checks: true, reviewer: true, maxRounds: 1, reviewerModel: 'claude-sonnet-5-5', reviewerCli: 'other', rerunFailedChecks: true, rerunOnlyFailed: true, gateBatch: {}, reviewWhileChecking: false });
    rerender(<AgentsSection settings={useSettings.getState().settings!} />);
    expect(screen.getByText('round')).toBeTruthy();
  });

  it('"Review while the checks wait" is off by default, needs the checks and the reviewer, and saves as a patch', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const { rerender } = render(<AgentsSection settings={useSettings.getState().settings!} />);
    const toggle = () => screen.getByRole('switch', { name: 'Review while the checks wait' }) as HTMLButtonElement;
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(toggle().disabled).toBe(true);
    await useSettings.getState().update({ agents: { verification: { reviewer: true } } });
    rerender(<AgentsSection settings={useSettings.getState().settings!} />);
    expect(toggle().disabled).toBe(false);
    fireEvent.click(toggle());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { reviewWhileChecking: true } } } }));
  });

  it('"Rerun a failed check once" is on by default, saves as a patch, and is off-limits while checks are off', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const { rerender } = render(<AgentsSection settings={useSettings.getState().settings!} />);
    const rerun = screen.getByRole('switch', { name: 'Rerun a failed check once' }) as HTMLButtonElement;
    expect(rerun.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/One that passes then is marked Flaky, counts as passed, and nothing is sent/)).toBeTruthy();
    fireEvent.click(rerun);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { rerunFailedChecks: false } } } }));
    await useSettings.getState().update({ agents: { verification: { checks: false } } });
    rerender(<AgentsSection settings={useSettings.getState().settings!} />);
    expect((screen.getByRole('switch', { name: 'Rerun a failed check once' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('"After a fix, rerun only the checks that failed" is on by default, saves as a patch, and is off-limits while checks are off', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const { rerender } = render(<AgentsSection settings={useSettings.getState().settings!} />);
    const only = () => screen.getByRole('switch', { name: 'After a fix, rerun only the checks that failed' }) as HTMLButtonElement;
    expect(only().getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/The full list always runs before work lands/)).toBeTruthy();
    fireEvent.click(only());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { rerunOnlyFailed: false } } } }));
    await useSettings.getState().update({ agents: { verification: { checks: false } } });
    rerender(<AgentsSection settings={useSettings.getState().settings!} />);
    expect(only().disabled).toBe(true);
  });
});
