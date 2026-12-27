// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AgentSummary, type AgentSpec, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { projects, settings } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
import { useAgy } from '../../stores/agy';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useSpawnDock } from '../../stores/spawnDock';
import { useWall } from '../Wall/wallState';
import SpawnScreen from './index';
import { buildSpec, defaultModeFor, initialForm, startModeFor } from './spawnModel';

/** Spawning Antigravity agents (ADR 0030). */

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'agents.spawn') {
    const spec = input as AgentSpec;
    return [AgentSummary.parse({ id: 'new-0', projectId: spec.projectId, title: spec.title, status: 'queued', mode: spec.mode ?? 'auto', model: spec.strategy.lead.model, createdAt: 1, updatedAt: 1 })];
  }
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const agy: CliInfo = {
  provider: 'antigravity',
  found: true,
  path: '/agy',
  version: '1.5.20',
  inTestedRange: true,
  signedIn: 'yes',
  features: {},
  models: [
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
  ],
};

let detach: () => void;
beforeEach(() => {
  invoke.mockClear();
  useAgents.setState({ byId: {}, order: [], events: {}, loaded: true });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useAgy.setState({ info: agy, detected: true });
  useScope.setState({ scope: 'all' });
  useWall.setState({ filter: 'all', focusedId: null, highlighted: {}, compactFor: null });
  useRouter.setState({ route: { screen: 'spawn', params: { projectId: 'oide' } }, back: [{ screen: 'wall', params: {} }], forward: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});

const spawned = () => invoke.mock.calls.find((c) => c[0] === 'agents.spawn')?.[1] as AgentSpec | undefined;

describe('Spawn › Agent CLI', () => {
  it('hides the Agent CLI picker while only Claude Code is found', () => {
    useAgy.setState({ info: { ...agy, found: false }, detected: true });
    render(<SpawnScreen />);
    expect(screen.queryByRole('radiogroup', { name: 'Agent CLI' })).toBeNull();
  });

  it('spawns an Antigravity agent on the picked agy model, with no Claude Code presets or account', async () => {
    render(<SpawnScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Antigravity' }));
    expect(screen.queryByText('Advanced model settings')).toBeNull();
    fireEvent.change(screen.getByLabelText('Antigravity model'), { target: { value: 'gemini-3.8-flash-low' } });
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the login test.' } });
    expect(screen.getByText('agy acp')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    const spec = spawned()!;
    expect(spec).toMatchObject({ provider: 'antigravity', strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } }, mode: 'auto', workIn: 'worktree-from-main' });
    expect(spec.accountId).toBeUndefined();
    expect(spec.customModel).toBeUndefined();
  });

  it('does not offer the project folder to Antigravity agents', () => {
    render(<SpawnScreen />);
    fireEvent.change(screen.getByLabelText('Work in'), { target: { value: 'project-folder' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Antigravity' }));
    expect((screen.getByLabelText('Work in') as HTMLSelectElement).value).toBe('worktree-from-main');
    expect((screen.getByRole('option', { name: /not with Antigravity/ }) as HTMLOptionElement).disabled).toBe(true);
  });

  it('a Work in error (Antigravity in the project folder) focuses Work in, which its error describes', async () => {
    render(<SpawnScreen />);
    // The dialog first puts focus on the goal (a timer as it opens).
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Goal')));
    fireEvent.click(screen.getByRole('radio', { name: 'Antigravity' }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the login test.' } });
    // The option is disabled; a stale draft (or a script) can still hold it.
    const workIn = screen.getByLabelText('Work in') as HTMLSelectElement;
    fireEvent.change(workIn, { target: { value: 'project-folder' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    expect(spawned()).toBeUndefined();
    expect(document.activeElement).toBe(workIn);
    expect(workIn.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(workIn.getAttribute('aria-describedby')!)?.textContent).toMatch(/Antigravity agents work in their own worktree/);
  });

  it('starts on Antigravity when Settings › Agents picks it and agy is found', () => {
    useSettings.setState({ settings: { ...settings, spawn: { ...settings.spawn, defaultProvider: 'antigravity' }, antigravity: { ...settings.antigravity, defaultModel: 'gemini-4-hydrogen-high', defaultMode: 'plan' } } });
    render(<SpawnScreen />);
    expect(screen.getByRole('radio', { name: 'Antigravity' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Antigravity model') as HTMLSelectElement).value).toBe('gemini-4-hydrogen-high');
  });
});

describe('spawnModel for Antigravity', () => {
  const base = () => ({ ...initialForm({ settings, projects, scope: 'all', params: { projectId: 'oide' }, cli: null, agy }), goal: 'Do it', provider: 'antigravity' as const });

  it('falls back to Claude Code when the chosen default CLI is not found', () => {
    const s = { ...settings, spawn: { ...settings.spawn, defaultProvider: 'antigravity' as const } };
    expect(initialForm({ settings: s, projects, scope: 'all', params: {}, cli: null, agy: { ...agy, found: false } }).provider).toBe('claude');
    expect(initialForm({ settings: s, projects, scope: 'all', params: {}, cli: null, agy }).provider).toBe('antigravity');
  });

  it('checks Bypass against Settings › Antigravity, not Claude Code', () => {
    const form = { ...base(), mode: 'bypassPermissions' as const };
    const off = buildSpec(form, { allowBypass: true, agyAllowBypass: false });
    expect(off.ok ? null : off.errors.mode).toMatch(/Settings › Antigravity/);
    expect(buildSpec(form, { allowBypass: false, agyAllowBypass: true }).ok).toBe(true);
  });

  it('refuses the project folder and leaves the model to agy for its default', () => {
    const r = buildSpec({ ...base(), workIn: 'project-folder' }, { allowBypass: false });
    expect(r.ok ? null : r.errors.workIn).toMatch(/worktree/);
    const d = buildSpec({ ...base(), agyModel: 'default' }, { allowBypass: false });
    expect(d.ok && d.spec.strategy).toEqual({ kind: 'single', lead: { model: 'default' } });
  });

  it('picks each CLI’s own default mode; a project’s own mode wins for both', () => {
    const s = { ...settings, claude: { ...settings.claude, defaultMode: 'acceptEdits' as const }, antigravity: { ...settings.antigravity, defaultMode: 'plan' as const } };
    // `defaultMode` from settings.forProject is Claude Code's effective default: it must not leak into Antigravity.
    expect(defaultModeFor('antigravity', s, { defaultMode: 'acceptEdits' })).toBe('plan');
    expect(defaultModeFor('claude', s, { defaultMode: 'acceptEdits' })).toBe('acceptEdits');
    expect(defaultModeFor('antigravity', s, { defaultMode: 'default', projectMode: 'default' })).toBe('default');
    // Bypass only where that CLI allows it.
    expect(defaultModeFor('antigravity', { ...s, antigravity: { ...s.antigravity, defaultMode: 'bypassPermissions', allowBypass: false } })).toBe('auto');
  });

  it('starts only in a mode the CLI offers', () => {
    // A Claude Code CLI that lists its modes without auto: Settings' auto falls back to a listed mode.
    const cli = { found: true, inTestedRange: true, signedIn: 'yes' as const, features: { 'mode:default': true, 'mode:plan': true } };
    expect(startModeFor('claude', settings, cli)).toBe('default');
    expect(startModeFor('claude', settings, cli, { defaultMode: 'plan' })).toBe('plan');
    // agy offers every mode but Bypass without Allow Bypass.
    expect(startModeFor('antigravity', settings, null, { projectMode: 'acceptEdits' })).toBe('acceptEdits');
  });

  it('ignores a removed Claude Code account for an Antigravity agent', () => {
    const r = buildSpec({ ...base(), account: 'acc-gone01' }, { allowBypass: false, accounts: { defaultLabel: 'Default', list: [] } });
    expect(r.ok && r.spec.accountId).toBe(undefined);
  });
});

describe('Spawn › Antigravity on a phone', () => {
  it('minimizing and opening again keeps the CLI, its model, the mode and the text', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
      useSpawnDock.setState({ docked: null });
    });
    render(<SpawnScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Antigravity' }));
    fireEvent.change(screen.getByLabelText('Antigravity model'), { target: { value: 'gemini-4-hydrogen-high' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Plan/ }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the login test.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(screen.queryByRole('dialog', { name: 'Spawn an agent' })).toBeNull();
    act(() => useSpawnDock.getState().docked!.restore());
    expect(screen.getByRole('radio', { name: 'Antigravity' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Antigravity model') as HTMLSelectElement).value).toBe('gemini-4-hydrogen-high');
    expect(screen.getByRole('radio', { name: /^Plan/ }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Fix the login test.');
  });
});
