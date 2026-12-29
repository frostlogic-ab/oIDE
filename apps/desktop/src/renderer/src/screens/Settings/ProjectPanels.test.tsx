// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Project } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { openProjectSettings } from '../../lib/projectSettings';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import SettingsScreen from './index';
import { ProjectsSection } from './OtherSections';
import { FILTER_FROM, landingLabel, useProjectPanels } from './ProjectPanels';

afterEach(() => {
  cleanup();
  localStorage.clear();
  useProjectPanels.setState({ expanded: {} });
});

const section = (projects: Project[] = useProjects.getState().list) =>
  render(<ProjectsSection projects={projects} errors={[]} settings={useSettings.getState().settings} />);
/** The panel's header button: named by the project, described by its path. */
const header = (name: string) => screen.getByRole('button', { name });
const panel = (name: string) => screen.getByRole('region', { name });

describe('Settings › Projects: one panel per project', () => {
  it('shows every project as its own panel, collapsed by default, with a summary in the header', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    section();
    for (const name of ['oide', 'billing-api', 'docs-site']) {
      expect(header(name).getAttribute('aria-expanded')).toBe('false');
      // The body is in the DOM (it keeps unsaved edits) but hidden.
      expect(document.getElementById(header(name).getAttribute('aria-controls')!)!.hidden).toBe(true);
    }
    expect(screen.queryByRole('list', { name: /^Checks for/ })).toBeNull();
    const billing = panel('billing-api');
    expect(await within(billing).findByRole('button', { name: '2 checks' })).toBeTruthy();
    expect(within(billing).getByRole('button', { name: 'Manual' })).toBeTruthy();
    // docs-site's list was never accepted on this computer.
    expect(await within(panel('docs-site')).findByRole('button', { name: 'Checks to accept' })).toBeTruthy();
    // Each panel's Trusted checkbox belongs to it.
    expect(within(billing).getByRole('checkbox', { name: 'Trusted' })).toBeTruthy();
  });

  it('opens and closes from its header, a real button whose aria-expanded follows; focus stays on it', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    section();
    const h = header('billing-api');
    expect(h.tagName).toBe('BUTTON');
    expect(h.getAttribute('type')).toBe('button');
    h.focus();
    fireEvent.click(h);
    expect(h.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(h);
    expect(await screen.findByRole('list', { name: 'Checks for billing-api' })).toBeTruthy();
    expect(within(panel('billing-api')).getByRole('heading', { name: 'Landing' })).toBeTruthy();
    // How work lands, Manual by default; the forge switch sits under Pull request, so it is not shown yet.
    expect((within(panel('billing-api')).getByRole('radio', { name: /^Manual/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(panel('billing-api')).queryByRole('switch', { name: 'Ask the forge to merge verified pull requests' })).toBeNull();
    fireEvent.click(h);
    expect(h.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(h);
    expect(screen.queryByRole('list', { name: 'Checks for billing-api' })).toBeNull();
  });

  it('a summary chip opens the panel and brings its block into view', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    await setupMockApp();
    await useSettings.getState().load();
    section();
    fireEvent.click(await within(panel('oide')).findByRole('button', { name: 'Manual' }));
    expect(header('oide').getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(scrolled).toEqual(['settings-landing-oide']));
    expect(document.activeElement?.id).toBe('settings-landing-oide');
  });

  it('remembers which panels are open after Settings closes and opens again', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const first = section();
    fireEvent.click(header('docs-site'));
    first.unmount();
    expect(JSON.parse(localStorage.getItem('oide.settings.projectPanels')!)).toEqual({ 'docs-site': true });
    section();
    expect(header('docs-site').getAttribute('aria-expanded')).toBe('true');
    expect(header('oide').getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps a panel with unsaved check edits open and says so in the header', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    section();
    fireEvent.click(header('billing-api'));
    const list = await screen.findByRole('list', { name: 'Checks for billing-api' });
    const editor = list.closest('section')!;
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Name of Typecheck' }), {
      target: { value: 'Types' },
    });
    await waitFor(() => expect(within(panel('billing-api')).getByText('Unsaved changes')).toBeTruthy());
    fireEvent.click(header('billing-api'));
    expect(header('billing-api').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: 'Checks for billing-api' })).toBeTruthy();
    // Discard: the edits are gone, the flag too, and the header closes the panel again.
    fireEvent.click(within(editor).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(within(panel('billing-api')).queryByText('Unsaved changes')).toBeNull());
    fireEvent.click(header('billing-api'));
    expect(header('billing-api').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens expanded when it is the only project', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    section([useProjects.getState().list[0]!]);
    expect(header('oide').getAttribute('aria-expanded')).toBe('true');
  });

  it('a link to a project’s checks opens that panel and scrolls to them', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    await setupMockApp({
      screen: 'settings',
      params: { section: 'projects', anchor: 'checks', projectId: 'docs-site' },
    });
    await useSettings.getState().load();
    render(<SettingsScreen />);
    await waitFor(() => expect(scrolled).toEqual(['settings-checks-docs-site']));
    expect(document.activeElement?.id).toBe('settings-checks-docs-site');
    expect(header('docs-site').getAttribute('aria-expanded')).toBe('true');
    expect(header('oide').getAttribute('aria-expanded')).toBe('false');
    // The link is consumed; the panel stays open.
    await waitFor(() =>
      expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects' } }),
    );
    expect(header('docs-site').getAttribute('aria-expanded')).toBe('true');
  });

  it('a link to trust a project opens that panel, with its Trusted checkbox in the block scrolled to', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    useProjects.setState({
      list: useProjects.getState().list.map((p) => (p.id === 'oide' ? p : { ...p, trusted: false })),
    });
    openProjectSettings('billing-api', 'project');
    render(<SettingsScreen />);
    await waitFor(() => expect(scrolled).toEqual(['settings-project-billing-api']));
    expect(document.activeElement).toBe(panel('billing-api'));
    expect(header('billing-api').getAttribute('aria-expanded')).toBe('true');
    expect(header('docs-site').getAttribute('aria-expanded')).toBe('false');
    const trusted = within(document.activeElement as HTMLElement).getByRole('checkbox', { name: 'Trusted' });
    expect((trusted as HTMLInputElement).checked).toBe(false);
    fireEvent.click(trusted);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('projects.trust', { projectId: 'billing-api', trusted: true, ask: true }),
    );
  });

  it('Trusted asks when it goes on and not when it goes off; "Not now" leaves the box off with no error', async () => {
    const { invoke, real } = await setupMockApp();
    await useSettings.getState().load();
    useUi.setState({ toasts: [] });
    let answer: 'yes' | 'no' | 'broken' = 'yes';
    invoke.mockImplementation(async (command, input) => {
      if (command === 'projects.trust' && answer === 'no')
        throw new Error('[declined] The project was not trusted.');
      if (command === 'projects.trust' && answer === 'broken') throw new Error('[internal] Disk full');
      return real(command, input);
    });
    function Live() {
      return <ProjectsSection projects={useProjects((s) => s.list)} errors={[]} settings={null} />;
    }
    render(<Live />);
    const box = () => within(panel('billing-api')).getByRole<HTMLInputElement>('checkbox', { name: 'Trusted' });
    const sent = () => invoke.mock.calls.filter(([c]) => c === 'projects.trust').map(([, i]) => i);
    expect(box().checked).toBe(true);

    fireEvent.click(box());
    await waitFor(() => expect(box().checked).toBe(false));
    expect(sent()).toEqual([{ projectId: 'billing-api', trusted: false }]);

    answer = 'no';
    await act(async () => void fireEvent.click(box()));
    expect(sent().at(-1)).toEqual({ projectId: 'billing-api', trusted: true, ask: true });
    expect(box().checked).toBe(false);
    expect(useUi.getState().toasts).toEqual([]);

    // A real failure still says so.
    answer = 'broken';
    await act(async () => void fireEvent.click(box()));
    expect(box().checked).toBe(false);
    expect(useUi.getState().toasts).toMatchObject([
      { level: 'error', message: 'Could not change trust for billing-api: Disk full' },
    ]);

    answer = 'yes';
    fireEvent.click(box());
    await waitFor(() => expect(box().checked).toBe(true));
  });

  it('an untrusted project shows a line to trust it and no checks or landing controls', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const [a, b] = useProjects.getState().list;
    section([a!, { ...b!, trusted: false }]);
    const untrusted = panel('billing-api');
    expect(within(untrusted).getByText('Trust this project to set checks and landing.')).toBeTruthy();
    expect(within(untrusted).queryByRole('button', { name: /checks?$/ })).toBeNull();
    fireEvent.click(header('billing-api'));
    // Only the switch main applies without trust (keep both sides of add/add conflicts), with the agent branches.
    expect(
      within(untrusted)
        .getAllByRole('switch')
        .map(
          (x) =>
            x.getAttribute('aria-labelledby') &&
            document.getElementById(x.getAttribute('aria-labelledby')!)?.textContent,
        ),
    ).toEqual(['Resolve conflicts where both sides only added lines']);
    expect(within(untrusted).queryByRole('heading', { name: 'Landing' })).toBeNull();
    expect(within(untrusted).queryByRole('button', { name: 'Save checks' })).toBeNull();
  });

  it('with many projects, filters them by name or path and expands or collapses them all', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    expect(screen.queryByRole('searchbox', { name: 'Filter projects' })).toBeNull();
    const many: Project[] = Array.from({ length: FILTER_FROM }, (_, i) => ({
      id: `p${i}`,
      name: `proj-${i}`,
      path: `/work/${i % 2 ? 'odd' : 'even'}/proj-${i}`,
      trusted: false,
      createdAt: 1,
    }));
    section(many);
    const filter = screen.getByRole('searchbox', { name: 'Filter projects' });
    fireEvent.change(filter, { target: { value: 'odd' } });
    // Collapsed panels: each region is one project.
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('id'))).toEqual([
      'settings-project-p1',
      'settings-project-p3',
      'settings-project-p5',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(header('proj-1').getAttribute('aria-expanded')).toBe('true');
    expect(useProjectPanels.getState().expanded).toEqual({ p1: true, p3: true, p5: true });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(header('proj-1').getAttribute('aria-expanded')).toBe('false');
    fireEvent.change(filter, { target: { value: 'proj-4' } });
    expect(screen.getAllByRole('region')).toHaveLength(1);
    act(() => fireEvent.change(filter, { target: { value: 'nothing' } }));
    expect(screen.getByText('No project matches "nothing".')).toBeTruthy();
  });

  it('names the project landing mode (How work lands)', () => {
    const landing = {
      mode: {},
      openPr: 'never' as const,
      autoMerge: {},
      localMerge: {},
      batch: {}, keepBoth: {},
      keepCurrent: false,
    };
    const am = { a: { on: true, method: 'squash' as const, withoutRequiredChecks: false, holdWhileMainRed: true } };
    expect(landingLabel(landing, 'a')).toBe('Manual');
    expect(landingLabel({ ...landing, mode: { a: 'pull_request' } }, 'a')).toBe('Pull request');
    expect(landingLabel({ ...landing, mode: { a: 'pull_request' }, autoMerge: am }, 'a')).toBe('Pull request · auto-merge');
    expect(landingLabel({ ...landing, autoMerge: am }, 'a')).toBe('Manual · auto-merge on');
    expect(landingLabel({ ...landing, mode: { a: 'merge_main' }, autoMerge: am }, 'a')).toBe('Merge into main');
    // The switches from before name nothing any more: the one-time migration made them a mode.
    expect(landingLabel({ ...landing, openPr: 'verified', localMerge: { a: { on: true, push: false } } }, 'a')).toBe('Manual');
  });
});
