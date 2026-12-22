// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotModels, CliInfo, Project, Settings } from '@oide/protocol';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { ProjectSettings } from '../Autopilot/ProjectSettings';
import { setupMockApp } from '../SourceControl/testing';
import { ProjectAutopilotModels } from './ProjectAutopilotModels';
import { ProjectPanels } from './ProjectPanels';

let project: Project;
let invoke: Awaited<ReturnType<typeof setupMockApp>>['invoke'];
const onSaved = vi.fn();

const cli = (provider: 'codex' | 'antigravity', models: string[], found = true): CliInfo => ({ provider, found, inTestedRange: true, signedIn: 'yes', features: {}, models: models.map((id) => ({ id, label: id.toUpperCase() })) });
const setClis = (codex: CliInfo | null, agy: CliInfo | null) => {
  useCodex.setState({ info: codex, detected: true });
  useAgy.setState({ info: agy, detected: true });
};
/** What the block saved for the project, in order. */
const patches = () =>
  invoke.mock.calls
    .filter((c) => c[0] === 'settings.update')
    .map((c) => (c[1] as { patch: { agents: { autopilot: { models: Record<string, unknown> } } } }).patch.agents.autopilot.models[project.id]);
const entry = (): AutopilotModels | undefined => useSettings.getState().settings!.agents.autopilot.models[project.id];
const combo = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;
const texts = (el: HTMLSelectElement) => [...el.options].map((o) => o.textContent);
/** Pick an option and let the save finish (the selects are disabled until then). */
const pick = (el: HTMLElement, value: string) =>
  act(async () => {
    fireEvent.change(el, { target: { value } });
    await new Promise((r) => setTimeout(r, 0));
  });
const PRESET = 'Claude Code: preset or model';

/** The block on the live settings, as both screens draw it. */
function Block() {
  const settings = useSettings((s) => s.settings);
  return settings ? <ProjectAutopilotModels project={project} settings={settings} onSaved={onSaved} /> : null;
}
/** Store `own` as already saved, and change anything else of the settings. */
const seed = (own: AutopilotModels, more: (s: Settings) => void = () => undefined) => {
  const s = structuredClone(useSettings.getState().settings!);
  s.agents.autopilot.models = { [project.id]: own };
  more(s);
  useSettings.setState({ settings: s });
};

beforeEach(async () => {
  onSaved.mockClear();
  ({ invoke } = await setupMockApp());
  await useSettings.getState().load();
  project = useProjects.getState().list.find((p) => p.trusted)!;
  setClis(null, null);
});
afterEach(() => {
  cleanup();
  setClis(null, null);
});

describe("Settings › Projects › Autopilot › Model Autopilot's agents start with", () => {
  it("chooses a preset, switches to One model and goes back to Project's default", async () => {
    render(<Block />);
    const select = combo(PRESET);
    await waitFor(() => expect(texts(select)[0]).toBe('Project’s default (Balanced)'));
    expect(texts(select)).toEqual(['Project’s default (Balanced)', 'Cheap', 'Balanced', 'Quality', 'One model']);
    expect(select.value).toBe('');
    expect(entry()).toBeUndefined();

    // The first save of a project with no entry sends no null: main would store it and refuse the settings.
    await pick(select, 'preset:cheap');
    expect(patches()).toEqual([{ presetId: 'cheap' }]);
    expect(entry()).toEqual({ presetId: 'cheap' });

    // One model starts from the preset's lead and clears the preset.
    await pick(combo(PRESET), 'one-model');
    const lead = useSettings.getState().settings!.models.presets.find((p) => p.id === 'cheap')!.strategy.lead;
    expect(patches().at(-1)).toEqual({ model: lead, presetId: null });
    expect(entry()).toEqual({ model: lead });
    await pick(combo('Claude Code: model'), 'opus');
    await pick(combo('Claude Code: effort'), 'max');
    expect(entry()).toEqual({ model: { model: 'opus', effort: 'max' } });
    await pick(combo('Claude Code: effort'), '');
    expect(entry()).toEqual({ model: { model: 'opus' } });

    await pick(combo(PRESET), '');
    expect(patches().at(-1)).toEqual({ model: null });
    expect(entry()).toEqual({});
    expect(screen.queryByRole('combobox', { name: 'Claude Code: model' })).toBeNull();
    expect(onSaved).toHaveBeenCalledTimes(6);
  });

  it('One model as the first save of a project sends no null either', async () => {
    render(<Block />);
    await waitFor(() => expect(texts(combo(PRESET))[0]).toContain('Balanced'));
    await pick(combo(PRESET), 'one-model');
    expect(patches()).toHaveLength(1);
    expect(JSON.stringify(patches())).not.toContain('null');
    expect(entry()?.model?.model).toBe('opus');
  });

  it('says who it applies to, and that triage and the reviewer keep their own settings', () => {
    render(<Block />);
    expect(screen.getByText(/^For the agents Autopilot starts in this project from now on.*triage and the reviewer keep their own settings/)).toBeTruthy();
  });

  it('shows Codex and Antigravity only when the CLI is found or a model is saved', async () => {
    render(<Block />);
    expect(screen.queryByRole('combobox', { name: /Codex|Antigravity/ })).toBeNull();
    act(() => setClis(cli('codex', ['gpt-5.5', 'gpt-5']), cli('antigravity', [], false)));
    expect(screen.queryByRole('combobox', { name: /Antigravity/ })).toBeNull();
    expect(texts(combo('Codex: model'))).toEqual(['From Settings (Codex’s default)', 'GPT-5.5', 'GPT-5']);
    await pick(combo('Codex: model'), 'gpt-5.5');
    expect(patches()).toEqual([{ codex: 'gpt-5.5' }]);
    await pick(combo('Codex: model'), '');
    expect(patches().at(-1)).toEqual({ codex: null });
    expect(entry()).toEqual({});

    act(() => seed({ antigravity: 'gemini-old' }));
    expect(texts(combo('Antigravity: model'))).toContain('gemini-old (not listed by Antigravity)');
    expect(combo('Antigravity: model').value).toBe('gemini-old');
  });

  it('a deleted preset or model stays visible, with the fallback in words', () => {
    seed({ presetId: 'mine' });
    render(<Block />);
    expect(combo(PRESET).selectedOptions[0]!.textContent).toBe('Deleted preset');
    expect(screen.getByText('It was deleted, so Autopilot starts with the project’s default.')).toBeTruthy();
    act(() => seed({ model: { model: 'custom:gone' } }));
    expect(combo('Claude Code: model').selectedOptions[0]!.textContent).toBe('Deleted model');
    expect(screen.getByText(/It was deleted/)).toBeTruthy();
    act(() => seed({ model: { model: 'claude-opus-4-8' } }));
    expect(combo('Claude Code: model').value).toBe('claude-opus-4-8');
    expect(screen.queryByText(/deleted/)).toBeNull();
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
    const inSettings = () => within(within(screen.getByTestId('settings')).getByRole('region', { name: 'Autopilot' })).getByRole('combobox', { name: PRESET }) as HTMLSelectElement;
    const onLine = () => within(screen.getByTestId('line')).getByRole('combobox', { name: PRESET }) as HTMLSelectElement;
    await pick(inSettings(), 'preset:quality');
    expect(onLine().value).toBe('preset:quality');
    await pick(onLine(), 'preset:cheap');
    expect(inSettings().value).toBe('preset:cheap');

    // Trusted projects only.
    project = { ...project, trusted: false };
    view.rerender(<Both />);
    expect(within(screen.getByTestId('settings')).queryByRole('combobox', { name: PRESET })).toBeNull();
  });
});
