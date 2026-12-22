// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstalledExtension, type Project } from '@oide/protocol';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { ProjectSettings } from '../Autopilot/ProjectSettings';
import { setupMockApp } from '../SourceControl/testing';
import { ProjectAutopilotExtensions } from './ProjectAutopilotExtensions';
import { ProjectPanels } from './ProjectPanels';

let project: Project;
let bridge: Awaited<ReturnType<typeof setupMockApp>>['bridge'];
let invoke: Awaited<ReturnType<typeof setupMockApp>>['invoke'];
let installed: InstalledExtension[] | Error;
/** Ids only the project's `.oide/extensions.json` turns on: main counts them, the installed record does not. */
let team: string[];
let enabledError: Error | undefined;
const onSaved = vi.fn();

type Risk = 'read' | 'ask';
const ext = (id: string, displayName: string, risk: Risk | null, over: Partial<InstalledExtension> = {}): InstalledExtension =>
  InstalledExtension.parse({
    id,
    name: id,
    version: '1.0.0',
    displayName,
    source: 'marketplace',
    path: `/ext/${id}`,
    enabledGlobally: true,
    manifest: { name: id, version: '1.0.0', oide: { engine: '^1.0.0', displayName, mcpServers: risk ? { [id]: { command: 'node', args: [], tools: { run: { risk } } } } : {} } },
    ...over,
  });

const patches = () =>
  invoke.mock.calls
    .filter((c) => c[0] === 'settings.update')
    .map((c) => (c[1] as { patch: { agents: { autopilot: { extensions: Record<string, unknown> } } } }).patch.agents.autopilot.extensions[project.id]);
const all = () => useSettings.getState().settings!.agents.autopilot.extensions;
const seed = (own: string[]) => {
  const s = structuredClone(useSettings.getState().settings!);
  s.agents.autopilot.extensions = { [project.id]: own };
  useSettings.setState({ settings: s });
};
const every = () => screen.getByRole('radio', { name: 'Every extension on for this project' }) as HTMLInputElement;
const only = () => screen.getByRole('radio', { name: 'Only these' }) as HTMLInputElement;
const boxes = () => screen.queryAllByRole('checkbox').map((b) => [b.closest('label')!.textContent, (b as HTMLInputElement).checked]);
const NONE = 'Autopilot’s agents get no extension tools.';
/** Click and let the save finish (the controls are disabled until then). */
const click = (el: HTMLElement) =>
  act(async () => {
    fireEvent.click(el);
    await new Promise((r) => setTimeout(r, 0));
  });

function Block() {
  const settings = useSettings((s) => s.settings);
  return settings ? <ProjectAutopilotExtensions project={project} settings={settings} onSaved={onSaved} /> : null;
}

beforeEach(async () => {
  onSaved.mockClear();
  const app = await setupMockApp();
  ({ bridge, invoke } = app);
  await useSettings.getState().load();
  project = useProjects.getState().list.find((p) => p.trusted)!;
  installed = [
    ext('docs', 'Docs search', 'read'),
    ext('deploy', 'Deploy', 'ask', { enabledGlobally: false, enabledProjects: [project.id] }),
    ext('theme', 'A theme', null),
    ext('off', 'Off here', 'read', { disabledProjects: [project.id] }),
  ];
  team = [];
  enabledError = undefined;
  invoke.mockImplementation((async (command: never, input: never) => {
    if (command === 'extensions.enabledFor') {
      if (enabledError) throw enabledError;
      if (installed instanceof Error) throw installed;
      const { projectId } = input as { projectId: string };
      return installed.filter((e) => !e.disabledProjects.includes(projectId) && (e.enabledGlobally || e.enabledProjects.includes(projectId) || team.includes(e.id))).map((e) => e.id);
    }
    if (command !== 'extensions.installed') return app.real(command, input);
    if (installed instanceof Error) throw installed;
    return installed;
  }) as never);
});
afterEach(cleanup);

describe("Settings › Projects › Autopilot › Extensions Autopilot's agents may use", () => {
  it('Only these ticks every offered extension, unticking saves the rest, and Every extension removes the entry', async () => {
    render(<Block />);
    expect(every().checked).toBe(true);
    // Until the extensions are known it would save an empty list, so it waits.
    expect(only().disabled).toBe(true);
    await waitFor(() => expect(only().disabled).toBe(false));
    expect(boxes()).toEqual([]);

    await click(only());
    expect(patches()).toEqual([['docs', 'deploy']]);
    expect(boxes()).toEqual([
      ['Docs searchread only', true],
      ['Deployasks first', true],
    ]);

    await click(screen.getByRole('checkbox', { name: /^Docs search/ }));
    expect(all()).toEqual({ [project.id]: ['deploy'] });
    expect(screen.queryByText(NONE)).toBeNull();
    await click(screen.getByRole('checkbox', { name: /^Deploy/ }));
    expect(all()).toEqual({ [project.id]: [] });
    expect(only().checked).toBe(true);
    expect(screen.getByText(NONE)).toBeTruthy();
    await click(screen.getByRole('checkbox', { name: /^Docs search/ }));
    expect(all()).toEqual({ [project.id]: ['docs'] });
    expect(screen.queryByText(NONE)).toBeNull();

    await click(every());
    expect(patches().at(-1)).toBeNull();
    expect(all()).toEqual({});
    expect(every().checked).toBe(true);
    expect(boxes()).toEqual([]);
    expect(onSaved).toHaveBeenCalledTimes(5);
  });

  it('offers an extension that only the project’s .oide/extensions.json turns on, and Only these saves it with the others', async () => {
    installed = [...(installed as InstalledExtension[]), ext('team', 'Team tools', 'read', { enabledGlobally: false })];
    team = ['team'];
    render(<Block />);
    await waitFor(() => expect(only().disabled).toBe(false));
    await click(only());
    expect(patches()).toEqual([['docs', 'deploy', 'team']]);
    expect(boxes()).toContainEqual(['Team toolsread only', true]);
  });

  it('an extension switched on later shows unticked', async () => {
    const on = vi.spyOn(bridge, 'on');
    seed(['docs', 'deploy']);
    render(<Block />);
    await waitFor(() => expect(boxes()).toHaveLength(2));
    const changed = on.mock.calls.find((c) => c[0] === 'extensions.changed')![1] as (l: InstalledExtension[]) => void;
    installed = [...(installed as InstalledExtension[]), ext('new', 'New one', 'read')];
    act(() => changed(installed as InstalledExtension[]));
    await waitFor(() => expect(boxes()).toHaveLength(3));
    expect(boxes()).toEqual([
      ['Docs searchread only', true],
      ['Deployasks first', true],
      ['New oneread only', false],
    ]);
  });

  it('a listed extension that is off, uninstalled or without tools stays with its reason, and can be removed', async () => {
    seed(['off', 'gone-ext', 'theme']);
    render(<Block />);
    const row = async (label: string) => (await screen.findByRole('button', { name: `Remove ${label}` })).parentElement!;
    expect((await row('Off here')).textContent).toContain('Off for this project');
    expect((await row('gone-ext')).textContent).toContain('Not installed');
    expect((await row('A theme')).textContent).toContain('Gives agents no tools');
    // None of them gives a tool right now, so the agents get none.
    expect(screen.getByText(NONE)).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Remove gone-ext' }));
    expect(all()).toEqual({ [project.id]: ['off', 'theme'] });
    expect(screen.queryByRole('button', { name: 'Remove gone-ext' })).toBeNull();
    // Ticking another keeps what is listed.
    await click(screen.getByRole('checkbox', { name: /^Docs search/ }));
    expect(all()).toEqual({ [project.id]: ['off', 'theme', 'docs'] });
  });

  it('a failed read of the extensions is an error with Try again, never a list of uninstalled ones', async () => {
    seed(['docs']);
    const list = installed;
    installed = new Error('The registry is locked');
    render(<Block />);
    expect((await screen.findByRole('alert')).textContent).toContain('The registry is locked');
    expect(screen.queryByText('Not installed')).toBeNull();
    installed = list;
    await click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(boxes()[0]).toEqual(['Docs searchread only', true]);
  });

  it('a failed read of which ones are on is the same error, never "Off for this project"', async () => {
    seed(['docs']);
    enabledError = new Error('Could not read the project');
    render(<Block />);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read the project');
    expect(screen.queryByText('Off for this project')).toBeNull();
    expect(screen.queryByText('No extension that is on for this project gives agents tools.')).toBeNull();
    enabledError = undefined;
    await click(screen.getByRole('button', { name: 'Try again' }));
    expect(boxes()[0]).toEqual(['Docs searchread only', true]);
  });

  it('says that custom MCP servers are not covered and that running agents keep what they started with', () => {
    render(<Block />);
    expect(screen.getByText(/running agents keep what they started with\. Custom MCP servers are not covered/)).toBeTruthy();
  });

  it('is under Autopilot in Settings › Projects and on the Build stage, and a change in one shows in the other', async () => {
    function Both() {
      const settings = useSettings((s) => s.settings);
      return (
        <>
          <div data-testid="settings">
            <ProjectPanels projects={[project]} errors={[]} settings={settings} />
          </div>
          <div data-testid="line">
            <ProjectSettings part="build" projectId={project.id} />
          </div>
        </>
      );
    }
    const view = render(<Both />);
    const inSettings = () => within(within(screen.getByTestId('settings')).getByRole('region', { name: 'Autopilot' }));
    const onLine = () => within(screen.getByTestId('line'));
    const radio = (at: ReturnType<typeof within>) => at.getByRole('radio', { name: 'Only these' }) as HTMLInputElement;
    await waitFor(() => expect(radio(inSettings()).disabled).toBe(false));
    await click(radio(inSettings()));
    expect(radio(onLine()).checked).toBe(true);
    await click(onLine().getByRole('checkbox', { name: /^Deploy/ }));
    expect((inSettings().getByRole('checkbox', { name: /^Deploy/ }) as HTMLInputElement).checked).toBe(false);

    // Trusted projects only.
    project = { ...project, trusted: false };
    view.rerender(<Both />);
    expect(within(screen.getByTestId('settings')).queryByRole('radio', { name: 'Only these' })).toBeNull();
  });
});
