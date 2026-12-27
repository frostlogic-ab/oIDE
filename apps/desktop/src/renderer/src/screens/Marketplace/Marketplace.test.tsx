// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InstalledExtension, OideBridge, Project } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { stubMedia } from '../../lib/mediaTestHelper';
import { createMockBridge } from '../../lib/mock';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import MarketplaceScreen from './index';

let invoke: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const mock = createMockBridge({ live: false, latency: 0 });
  invoke = vi.fn((command: string, input: unknown) => (mock.invoke as (c: string, i: unknown) => Promise<unknown>)(command, input));
  // No change events: the detail must update from the command's own result.
  installFallbackBridge({ ...mock, invoke, on: () => () => {} } as unknown as OideBridge);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Marketplace detail › per-tool on/off', () => {
  it('turns one tool of an installed extension off with extensions.setToolEnabled and shows it off', async () => {
    render(<MarketplaceScreen />);
    const commit = await screen.findByRole('checkbox', { name: 'Allow git.commit' });
    expect(commit.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(commit);

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('extensions.setToolEnabled', expect.objectContaining({ tool: 'git.commit', enabled: false })));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Allow git.commit' }).getAttribute('aria-checked')).toBe('false'));
    // The other tools stay on.
    expect(screen.getByRole('checkbox', { name: 'Allow git.push' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('Marketplace detail › Enabled for', () => {
  const NAME = 'oide-playwright-runner';
  let projects: Project[];
  let runner: InstalledExtension;
  /** Answers `extensions.enabledFor` in place of the mock bridge while set. */
  let enabledFor: ((projectId: string) => Promise<string[]> | undefined) | undefined;

  beforeEach(async () => {
    enabledFor = undefined;
    const base = invoke.getMockImplementation() as (command: string, input: unknown) => Promise<unknown>;
    invoke.mockImplementation((command: string, input: unknown) => {
      const own = command === 'extensions.enabledFor' ? enabledFor?.((input as { projectId: string }).projectId) : undefined;
      return own ?? base(command, input);
    });
    projects = (await base('projects.list', undefined)) as Project[];
    runner = ((await base('extensions.installed', undefined)) as InstalledExtension[]).find((e) => e.name === NAME)!;
    useProjects.setState({ list: projects, loaded: true });
    useRouter.getState().replace('marketplace', { extension: NAME });
  });
  afterEach(() => useProjects.setState({ list: [], loaded: false }));

  const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
  /** The box once main has answered for its project. */
  const answered = async (name: string) => {
    await waitFor(() => expect(box(name).disabled).toBe(false));
    return box(name);
  };

  it('ticks the box of a project whose .oide/extensions.json alone turns the extension on, not one where it is off', async () => {
    expect(runner.enabledGlobally || runner.enabledProjects.includes('docs-site')).toBe(false);
    render(<MarketplaceScreen />);
    await screen.findByRole('group', { name: 'Enabled for' });
    expect((await answered('docs-site')).checked).toBe(true);
    expect((await answered('billing-api')).checked).toBe(false);
    expect(box('All projects').checked).toBe(false);
  });

  it('unticks and ticks that box with extensions.setEnabled, without a change event', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('group', { name: 'Enabled for' });
    fireEvent.click(await answered('docs-site'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('extensions.setEnabled', { id: runner.id, projectId: 'docs-site', enabled: false }));
    await waitFor(() => expect(box('docs-site').checked).toBe(false));
    expect(box('docs-site').disabled).toBe(false);

    fireEvent.click(box('docs-site'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('extensions.setEnabled', { id: runner.id, projectId: 'docs-site', enabled: true }));
    await waitFor(() => expect(box('docs-site').checked).toBe(true));
  });

  it('follows the All projects box', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('group', { name: 'Enabled for' });
    await answered('billing-api');
    fireEvent.click(box('All projects'));
    await waitFor(() => expect(box('billing-api').checked).toBe(true));
  });

  it('says a failed read, shows that box as not known, and reads again on Try again', async () => {
    enabledFor = (id) => (id === 'docs-site' ? Promise.reject(new Error('disk gone')) : undefined);
    render(<MarketplaceScreen />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('docs-site');
    expect(alert.textContent).toContain('disk gone');
    expect(box('docs-site').disabled).toBe(true);
    expect(box('docs-site').indeterminate).toBe(true);
    // The other projects still show theirs.
    expect((await answered('oide')).checked).toBe(true);

    enabledFor = undefined;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(box('docs-site').checked).toBe(true));
    expect(box('docs-site').indeterminate).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads again when a project is trusted, and an older answer does not replace the newer one', async () => {
    const pending: Array<(ids: string[]) => void> = [];
    enabledFor = (id) => (id === 'docs-site' ? new Promise((resolve) => pending.push(resolve)) : undefined);
    const withTrust = (trusted: boolean) => projects.map((p) => (p.id === 'docs-site' ? { ...p, trusted } : p));
    useProjects.setState({ list: withTrust(false) });
    render(<MarketplaceScreen />);
    await waitFor(() => expect(pending).toHaveLength(1));
    // No answer yet: disabled, and not an unticked box.
    expect(box('docs-site').disabled).toBe(true);
    expect(box('docs-site').indeterminate).toBe(true);

    act(() => useProjects.setState({ list: withTrust(true) }));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]!([runner.id]));
    expect(box('docs-site').checked).toBe(true);
    await act(async () => pending[0]!([]));
    expect(box('docs-site').checked).toBe(true);
  });
});

describe('Marketplace search', () => {
  it('shows matches from other categories when the current one has none, and says so', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('list', { name: 'Agent tools extensions' });

    fireEvent.change(screen.getByLabelText('Search extensions'), { target: { value: 'Accent' } });

    const list = await screen.findByRole('list', { name: 'Matches in other categories' });
    expect(within(list).getByText('Accent themes')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/No matches in Agent tools\. Showing 1 match from other categories\./);
    expect(screen.queryByText('Nothing matches your search')).toBeNull();
  });

  it('matches every word in any order ("themes accent" finds Accent themes)', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('list', { name: 'Agent tools extensions' });
    fireEvent.change(screen.getByLabelText('Search extensions'), { target: { value: 'themes accent' } });
    const list = await screen.findByRole('list', { name: 'Matches in other categories' });
    expect(within(list).getByText('Accent themes')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search extensions'), { target: { value: 'themes zzzz' } });
    expect(await screen.findByText('Nothing matches your search')).toBeTruthy();
  });

  it('still says nothing matches when no category has a match', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('list', { name: 'Agent tools extensions' });
    fireEvent.change(screen.getByLabelText('Search extensions'), { target: { value: 'zzzz-no-such-thing' } });
    expect(await screen.findByText('Nothing matches your search')).toBeTruthy();
  });

  it('keeps a search scoped to the category when it has matches there', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('list', { name: 'Agent tools extensions' });
    fireEvent.change(screen.getByLabelText('Search extensions'), { target: { value: 'git' } });
    const list = await screen.findByRole('list', { name: 'Agent tools extensions' });
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(screen.getByRole('status').textContent).toBe('');
  });
});

describe('Marketplace on a phone', () => {
  beforeEach(() => {
    stubMedia({ phone: true, touch: true });
    useRouter.getState().replace('marketplace', {});
  });

  const open = async (name: RegExp) => {
    render(<MarketplaceScreen />);
    fireEvent.click(await screen.findByRole('button', { name }));
    return screen.findByRole('dialog', { name: 'Extension details' });
  };

  it('has the categories in a select above the list, with the counts of yours', async () => {
    render(<MarketplaceScreen />);
    await screen.findByRole('list', { name: 'Agent tools extensions' });
    expect(screen.queryByRole('complementary', { name: 'Categories' })).toBeNull();
    const category = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' });
    expect([...category.options].map((o) => o.text)).toEqual([
      'Agent tools', 'Review & testing', 'Deploy targets', 'Artifact types', 'Views & panels', 'Themes', 'Languages', 'Installed · 5', 'Custom · 1', 'Updates · 1',
    ]);

    fireEvent.change(category, { target: { value: 'updates' } });
    const list = await screen.findByRole('list', { name: 'Updates extensions' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('Playwright runner')).toBeTruthy();
  });

  it('opens the details as a sheet, whose bar has Update beside Uninstall, once each', async () => {
    render(<MarketplaceScreen />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Category' }), { target: { value: 'updates' } });
    fireEvent.click(await screen.findByRole('button', { name: /Playwright runner/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Extension details' });
    const update = within(sheet).getByRole('button', { name: 'Update to 1.3.0' });
    const bar = within(sheet).getByRole('button', { name: 'Uninstall' }).parentElement!;
    expect(bar.contains(update)).toBe(true);
    expect(bar.className).toMatch(/phone:sticky.*phone:bottom-0/);
  });

  it('says what a risk label means after a tap, until the next one', async () => {
    const sheet = await open(/Preview deploys/);
    const label = within(sheet).getByRole('button', { name: 'deploy.preview: asks first' });
    const tip = () => document.getElementById(label.getAttribute('aria-describedby')!)!;
    expect(tip().textContent).toBe("Always shows a permission prompt on the agent's tile.");
    expect(tip().hasAttribute('data-open')).toBe(false);
    fireEvent.click(label);
    expect(tip().hasAttribute('data-open')).toBe(true);
    fireEvent.pointerDown(sheet);
    expect(tip().hasAttribute('data-open')).toBe(false);
  });

  it('shows all of what it asks before Install, descriptions uncut, with the focus on Cancel', async () => {
    const sheet = await open(/Preview deploys/);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Install' }));
    const consent = await screen.findByRole('dialog', { name: 'Install Preview deploys?' });
    expect(within(consent).getByText('Create a preview deployment').className).toContain('phone:whitespace-normal');
    for (const text of ['deploy.preview', 'deploy.logs', 'Network: api.vercel.com', 'Network: api.netlify.com', 'Starts processes on this computer', /not verified by the marketplace/]) expect(within(consent).getByText(text)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(consent).getByRole('button', { name: 'Cancel' })));
    expect(invoke).not.toHaveBeenCalledWith('extensions.install', expect.anything());
    fireEvent.click(within(consent).getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('extensions.install', { name: 'oide-preview-deploys' }));
  });

  it('closes the sheet of a removed custom server, and keeps that of an uninstalled extension, which can come back', async () => {
    const sheet = await open(/Team wiki/);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove Team wiki?' })).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Extension details' })).toBeNull());

    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'installed' } });
    fireEvent.click(await screen.findByRole('button', { name: /Playwright runner/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Extension details' })).getByRole('button', { name: 'Uninstall' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Uninstall Playwright runner?' })).getByRole('button', { name: 'Uninstall' }));
    expect(await within(await screen.findByRole('dialog', { name: 'Extension details' })).findByRole('button', { name: 'Install' })).toBeTruthy();
  });

  it('is the three columns with plain risk text without a phone and a finger', async () => {
    stubMedia({});
    render(<MarketplaceScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Preview deploys/ }));
    expect(screen.getByRole('complementary', { name: 'Categories' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull();
    const details = screen.getByRole('complementary', { name: 'Extension details' });
    expect(within(details).getByText('asks first').tagName).toBe('SPAN');
    // The description stays in the name's tooltip.
    expect(within(details).queryByText('Create a preview deployment')).toBeNull();
  });
});
