// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentSummary,
  ExtensionManifest,
  InstalledExtension,
  Settings,
  type ExtensionSettingField,
  type ExtensionStatus,
  type OideBridge,
} from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { useRouter } from '../stores/router';
import { useProjects } from '../stores/projects';
import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { Inspector, type InspectorTab } from '../screens/Focus/components/Inspector';
import SettingsScreen from '../screens/Settings';
import { AppearanceSection } from '../screens/Settings/OtherSections';
import { DeployActions } from './DeployActions';
import { ExtensionSettingsSection } from './ExtensionSettingsSection';
import { applyTheme, connectExtensions, openPanel, useExtensions } from './store';
import { useExtensionStatuses } from './statuses';
import { useState } from 'react';

function ext(name: string, displayName: string, contributes: Record<string, unknown>): InstalledExtension {
  const manifest = ExtensionManifest.parse({
    name,
    version: '1.0.0',
    oide: { engine: '^1.0.0', displayName, contributes },
  });
  return InstalledExtension.parse({
    id: name,
    name,
    version: '1.0.0',
    displayName,
    source: 'builtin',
    path: `/x/${name}`,
    enabledGlobally: true,
    manifest,
  });
}

const PREVIEW = ext('@oide/ext-browser-preview', 'Browser preview', {
  panels: [{ id: 'browserPreview.panel', title: 'Preview', entry: 'dist/panel.html', location: 'inspector' }],
  settings: {
    'browserPreview.defaultUrl': {
      type: 'string',
      default: 'http://localhost:3000',
      description: 'URL the preview panel opens first',
    },
  },
});
const SAMPLE = ext('@oide-test/ui', 'UI sample', {
  settings: { 'uiSample.token': { type: 'string', secret: true, description: 'API token' } },
  deployTargets: [{ id: 'uiSample.deployPreview', title: 'Create preview deploy' }],
  themes: [
    { id: 'rose', label: 'Rose', tokens: { accent: '#E8A0B4', 'accent-contrast': '#101010' } },
    { id: 'sky', label: 'Sky', tokens: { accent: '#88C0F0' } },
  ],
});

let fields: Record<string, ExtensionSettingField[]>;
let statuses: ExtensionStatus[];
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  const i = input as Record<string, unknown>;
  switch (command) {
    case 'extensions.uiUrl':
      return { url: `oide-ext://xabc/${String(i.id)}.html` };
    case 'extensions.settings':
      return fields[i.id as string] ?? [];
    case 'extensions.setSetting': {
      const list = fields[i.id as string]!;
      fields[i.id as string] = list.map((f) =>
        f.key !== i.key
          ? f
          : f.secret
            ? { ...f, hasValue: i.value !== null }
            : { ...f, value: i.value as string, hasValue: true },
      );
      return { ok: true };
    }
    case 'extensions.statuses':
      return statuses;
    case 'extensions.runStatusAction':
      return { message: 'Indexing again' };
    case 'extensions.runDeployTarget':
      return { message: 'Preview deployed', url: 'https://preview.example.dev/1' };
    case 'settings.update':
      return Settings.parse({
        claude: {},
        models: {},
        agents: { notifications: {} },
        permissions: {},
        ui: (i.patch as { ui: unknown }).ui,
      });
    case 'git.diff':
    case 'artifacts.list':
    case 'extensions.installed':
      return [];
    default:
      return { ok: true };
  }
});

const agent = AgentSummary.parse({
  id: 'a1',
  projectId: 'p1',
  title: 'Preview work',
  status: 'running',
  mode: 'auto',
  model: 'sonnet',
  branch: 'oide/preview',
  worktreePath: '/w/preview',
  createdAt: 0,
  updatedAt: 0,
});

function InspectorHost({ initial = 'plan' as InspectorTab }) {
  const [tab, setTab] = useState<InspectorTab>(initial);
  return (
    <Inspector
      agent={agent}
      events={[]}
      subEvents={new Map()}
      tab={tab}
      onTab={setTab}
      now={0}
      stopRequested={new Set()}
      onOpenSubagent={() => {}}
      onStopSubagent={() => {}}
    />
  );
}

beforeEach(() => {
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((channel: string, handler: (payload: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(handler);
      listeners.set(channel, set);
      return () => set.delete(handler);
    }) as unknown as OideBridge['on'],
    platform: 'win32',
  });
  invoke.mockClear();
  listeners.clear();
  statuses = [];
  useExtensionStatuses.setState({ byKey: {} });
  useUi.setState({ toasts: [] });
  fields = {
    '@oide/ext-browser-preview': [
      {
        key: 'browserPreview.defaultUrl',
        type: 'string',
        secret: false,
        default: 'http://localhost:3000',
        description: 'URL the preview panel opens first',
        hasValue: false,
      },
    ],
    '@oide-test/ui': [
      { key: 'uiSample.token', type: 'string', secret: true, description: 'API token', hasValue: false },
    ],
  };
  useExtensions.setState({ installed: [PREVIEW, SAMPLE], loaded: true, hostState: {}, panelRequest: null });
  useSettings.setState({
    settings: Settings.parse({
      claude: {},
      models: {},
      agents: { notifications: {} },
      permissions: {},
      ui: { accent: '#E8A0B4' },
    }),
  });
});
afterEach(() => cleanup());

describe('extension UI', () => {
  it('Focus inspector: a Preview tab with a sandboxed oide-ext:// iframe', async () => {
    render(<InspectorHost />);
    const tab = screen.getByRole('tab', { name: 'Preview' });
    fireEvent.click(tab);
    const frame = await waitFor(() => screen.getByTitle('Preview') as HTMLIFrameElement);
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('src')).toBe('oide-ext://xabc/browserPreview.panel.html');
    expect(invoke).toHaveBeenCalledWith('extensions.uiUrl', {
      extension: '@oide/ext-browser-preview',
      kind: 'panel',
      id: 'browserPreview.panel',
    });
    // Switching away keeps the frame mounted (hidden), so the preview keeps its page.
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.getByTitle('Preview')).toBeTruthy();
  });

  it('ctx.panels.open for this agent selects its inspector tab', async () => {
    act(() =>
      useRouter.setState({ route: { screen: 'focus', params: { agentId: 'a1' } }, back: [], forward: [] }),
    );
    render(<InspectorHost />);
    act(() => openPanel('@oide/ext-browser-preview', 'browserPreview.panel', 'a1'));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Preview' }).getAttribute('aria-selected')).toBe('true'),
    );
    expect(useExtensions.getState().panelRequest).toBeNull();
  });

  it('Settings › Extensions: plain fields save on blur; secrets go out once and are never shown', async () => {
    render(<ExtensionSettingsSection />);
    const url = await screen.findByRole('textbox', { name: 'browserPreview.defaultUrl' });
    expect((url as HTMLInputElement).value).toBe('http://localhost:3000');
    fireEvent.change(url, { target: { value: 'http://localhost:5173' } });
    fireEvent.blur(url);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('extensions.setSetting', {
        id: '@oide/ext-browser-preview',
        key: 'browserPreview.defaultUrl',
        value: 'http://localhost:5173',
      }),
    );

    const token = screen.getByLabelText('uiSample.token') as HTMLInputElement;
    expect(token.type).toBe('password');
    fireEvent.change(token, { target: { value: 's3cret' } });
    fireEvent.keyDown(token, { key: 'Enter' });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('extensions.setSetting', {
        id: '@oide-test/ui',
        key: 'uiSample.token',
        value: 's3cret',
      }),
    );
    await screen.findByText('Stored in keychain');
    expect((screen.getByLabelText('uiSample.token') as HTMLInputElement).value).toBe('');
    expect(document.body.textContent).not.toContain('s3cret');
    // Cancelling the confirmation keeps the stored value.
    fireEvent.click(screen.getByRole('button', { name: 'Clear uiSample.token' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('extensions.setSetting', {
      id: '@oide-test/ui',
      key: 'uiSample.token',
      value: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Clear uiSample.token' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('extensions.setSetting', {
        id: '@oide-test/ui',
        key: 'uiSample.token',
        value: null,
      }),
    );
  });

  it('Settings › Extensions: a refresh that lands while the user is typing does not discard the edit', async () => {
    render(<ExtensionSettingsSection />);
    const url = await screen.findByRole('textbox', { name: 'browserPreview.defaultUrl' });
    fireEvent.change(url, { target: { value: 'http://localhost:5173' } });

    // Another window changes the saved value; the section reloads it while the edit is unsaved.
    const loads = () => invoke.mock.calls.filter(([c]) => c === 'extensions.settings').length;
    const before = loads();
    fields['@oide/ext-browser-preview'] = fields['@oide/ext-browser-preview']!.map((f) => ({
      ...f,
      value: 'http://localhost:4000',
      hasValue: true,
    }));
    act(() => {
      for (const h of listeners.get('extensions.settingChanged') ?? [])
        h({ id: '@oide/ext-browser-preview', key: 'browserPreview.defaultUrl' });
    });
    await waitFor(() => expect(loads()).toBeGreaterThan(before));
    await act(async () => {}); // let the reloaded fields render

    expect((screen.getByRole('textbox', { name: 'browserPreview.defaultUrl' }) as HTMLInputElement).value).toBe(
      'http://localhost:5173',
    );
    fireEvent.blur(screen.getByRole('textbox', { name: 'browserPreview.defaultUrl' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('extensions.setSetting', {
        id: '@oide/ext-browser-preview',
        key: 'browserPreview.defaultUrl',
        value: 'http://localhost:5173',
      }),
    );
  });

  it('Review: deploy targets run with the agent', async () => {
    render(<DeployActions agent={agent} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create preview deploy' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('extensions.runDeployTarget', {
        extension: '@oide-test/ui',
        targetId: 'uiSample.deployPreview',
        agentId: 'a1',
      }),
    );
  });

  it('Appearance lists contributed themes and the chosen theme’s tokens are applied', async () => {
    render(<AppearanceSection settings={useSettings.getState().settings!} />);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual(['Rose', 'Sky']);
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true');
    applyTheme();
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#E8A0B4');
    expect(document.documentElement.style.getPropertyValue('--color-on-accent')).toBe('#101010');
    fireEvent.click(radios[1]!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { ui: { accent: '#88C0F0' } } }),
    );
    applyTheme();
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#88C0F0');
    expect(document.documentElement.style.getPropertyValue('--color-on-accent')).toBe('');
  });
});

describe('extension status', () => {
  const NAME = '@oide-test/ui';
  const status = (over: Partial<ExtensionStatus>): ExtensionStatus => ({ extension: NAME, state: 'working', text: 'Indexing', actions: [], ...over });
  const FAILED = status({ projectId: 'p1', state: 'error', text: 'Indexing failed', detail: 'No disk space left', actions: [{ command: 'uiSample.retry', title: 'Try again' }] });
  const emitStatus = (s: ExtensionStatus | null, projectId = s?.projectId) =>
    act(() => {
      for (const h of listeners.get('extensions.statusChanged') ?? []) h({ extension: NAME, projectId, builtin: false, status: s });
    });
  let off: () => void;
  /** A window that opens now. */
  const open = async () => {
    invoke.mockImplementationOnce(async () => [PREVIEW, SAMPLE]); // extensions.installed
    off = connectExtensions();
    await act(async () => {});
  };
  const errorToasts = () => useUi.getState().toasts.filter((t) => t.level === 'error');
  beforeEach(() =>
    useProjects.setState({
      list: [
        { id: 'p1', name: 'shop' },
        { id: 'p2', name: 'billing' },
      ] as never,
    }),
  );
  afterEach(() => {
    off();
    useProjects.setState({ list: [] });
  });

  it('a window opened later reads the current statuses: progress, the error text and a working action in Settings › Extensions', async () => {
    statuses = [status({ text: 'Downloading', progress: 0.42 }), FAILED, status({ projectId: 'p2', state: 'ok', text: 'Indexed' })];
    await open();
    render(<ExtensionSettingsSection />);
    const section = screen.getByRole('region', { name: 'UI sample settings' });
    const lines = within(within(section).getByRole('list', { name: 'Status' })).getAllByRole('listitem');
    expect(lines).toHaveLength(3);
    expect(within(lines[0]!).getByRole('progressbar', { name: 'Downloading' }).getAttribute('aria-valuenow')).toBe('42');
    expect(lines[1]!.textContent).toContain('shop: Indexing failed');
    expect(lines[1]!.textContent).toContain('No disk space left');
    expect(within(lines[1]!).getByRole('img', { name: 'Error' })).toBeTruthy();
    expect(within(lines[2]!).getByRole('img', { name: 'OK' })).toBeTruthy();
    // It failed before this window opened: no toast here.
    expect(errorToasts()).toEqual([]);

    fireEvent.click(within(lines[1]!).getByRole('button', { name: 'Try again: shop' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('extensions.runStatusAction', { extension: NAME, projectId: 'p1', command: 'uiSample.retry' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.message === 'Indexing again')).toBe(true));
    // The line follows the next status, and goes when it is cleared.
    emitStatus(status({ projectId: 'p1', progress: 0 }));
    expect(within(section).getByRole('progressbar', { name: 'shop: Indexing' }).getAttribute('aria-valuenow')).toBe('0');
    emitStatus(null, 'p1');
    expect(within(section).queryByText('Indexing')).toBeNull();
  });

  it('an action that needs a setting opens the settings at the extension and says which one', async () => {
    statuses = [status({ projectId: undefined, state: 'ok', text: 'Ready', actions: [{ command: 'uiSample.connect', title: 'Connect' }] })];
    await open();
    render(<ExtensionSettingsSection />);
    const real = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => (command === 'extensions.runStatusAction' ? { openSettings: true, message: 'Fill in uiSample.project' } : real(command, input)));
    act(() => useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'ext', extension: NAME } }));
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ message: 'Fill in uiSample.project', level: 'info' });
    invoke.mockImplementation(real);
  });

  it('Settings opens at the extension the route names', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    await open();
    useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} }) });
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'ext', extension: NAME } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    await waitFor(() => expect(scrolled).toEqual([`settings-ext-${NAME}`]));
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'UI sample settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'ext' } });
  });

  it('the same error twice gives one toast with its first action; the toast goes when the error is over', async () => {
    await open();
    emitStatus(FAILED);
    emitStatus({ ...FAILED });
    expect(errorToasts()).toHaveLength(1);
    expect(errorToasts()[0]).toMatchObject({ message: 'UI sample: Indexing failed', count: 1, action: { label: 'Try again' } });
    // Dismissed, then reported again: still the same error.
    act(() => useUi.getState().dismissToast(errorToasts()[0]!.id));
    emitStatus({ ...FAILED, detail: 'Still no disk space' });
    expect(errorToasts()).toEqual([]);

    emitStatus(status({ projectId: 'p1' }));
    emitStatus(FAILED);
    expect(errorToasts()).toHaveLength(1);
    act(() => errorToasts()[0]!.action!.run());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('extensions.runStatusAction', { extension: NAME, projectId: 'p1', command: 'uiSample.retry' }));
    emitStatus(status({ projectId: 'p1' }));
    expect(errorToasts()).toEqual([]);
  });

  it('an error from before the first window shows its toast when that window opens', async () => {
    statuses = [{ ...FAILED, unseen: true }];
    await open();
    expect(errorToasts().map((t) => t.message)).toEqual(['UI sample: Indexing failed']);
  });

  it('a change that arrives while the list loads wins over the list', async () => {
    let answer: (list: ExtensionStatus[]) => void = () => {};
    const real = invoke.getMockImplementation()!;
    invoke.mockImplementation((command, input) => (command === 'extensions.statuses' ? new Promise((r) => (answer = r)) : real(command, input)));
    off = connectExtensions();
    emitStatus(null, 'p1');
    emitStatus(status({ text: 'Newer' }));
    await act(async () => answer([FAILED, status({ text: 'Older' }), status({ projectId: 'p2', text: 'Other' })]));
    invoke.mockImplementation(real);
    expect(Object.values(useExtensionStatuses.getState().byKey).map((s) => s.text)).toEqual(['Newer', 'Other']);
  });
});
