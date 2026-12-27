// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AgentSummary, type AgentSpec, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { projects, settings } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useSpawnDock } from '../../stores/spawnDock';
import { useWall } from '../Wall/wallState';
import SpawnScreen from './index';
import { buildSpec, codexOffered, initialForm, initialProvider, modesFor } from './spawnModel';

/** Spawning Codex agents (ADR 0040). The CLI facts are those of codex 0.172.0 (tools/codex-fixtures). */

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'agents.spawn') {
    const spec = input as AgentSpec;
    return [AgentSummary.parse({ id: 'new-0', projectId: spec.projectId, title: spec.title, status: 'queued', mode: spec.mode ?? 'auto', model: spec.strategy.lead.model, createdAt: 1, updatedAt: 1 })];
  }
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const codex: CliInfo = {
  provider: 'codex',
  found: true,
  path: '/codex',
  version: '0.172.0',
  inTestedRange: true,
  signedIn: 'yes',
  features: {},
  models: [
    { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
  ],
};

let detach: () => void;
beforeEach(() => {
  invoke.mockClear();
  useAgents.setState({ byId: {}, order: [], events: {}, loaded: true });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useAgy.setState({ info: { provider: 'antigravity', found: false, inTestedRange: false, signedIn: 'unknown', features: {} }, detected: true });
  useCodex.setState({ info: codex, detected: true });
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

describe('Spawn › Agent CLI › Codex', () => {
  it('offers Codex once it is found and not signed out', () => {
    expect(codexOffered(codex)).toBe(true);
    expect(codexOffered({ ...codex, signedIn: 'no' })).toBe(false);
    expect(codexOffered({ ...codex, found: false })).toBe(false);
    useCodex.setState({ info: { ...codex, signedIn: 'no' }, detected: true });
    render(<SpawnScreen />);
    expect(screen.queryByRole('radiogroup', { name: 'Agent CLI' })).toBeNull();
  });

  it('spawns a Codex agent on the picked model, in a worktree, with no Claude Code presets or account', async () => {
    render(<SpawnScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    expect(screen.queryByText('Advanced model settings')).toBeNull();
    fireEvent.change(screen.getByLabelText('Codex model'), { target: { value: 'gpt-5.6-terra' } });
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the login test.' } });
    // The footer note is one line that gives way (truncates, full text on hover) so its buttons never wrap.
    const note = screen.getByText('codex app-server').parentElement!;
    expect(note.textContent).toBe('Runs codex app-server in a worktree');
    expect(note.getAttribute('title')).toBe('Runs codex app-server in a worktree');
    expect(note.className).toContain('truncate');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    expect(spawned()).toMatchObject({ provider: 'codex', strategy: { kind: 'single', lead: { model: 'gpt-5.6-terra' } }, workIn: 'worktree-from-main' });
    expect(spawned()!.accountId).toBeUndefined();
  });

  it('a sign-in not known yet blocks no start, on any CLI', async () => {
    const unknown = { found: true, inTestedRange: true, signedIn: 'unknown' as const, features: {} };
    useCli.setState({ info: { ...unknown, version: '2.1.325' }, detected: true });
    useAgy.setState({ info: { ...unknown, provider: 'antigravity', version: '1.5.20' }, detected: true });
    useCodex.setState({ info: { ...codex, signedIn: 'unknown' }, detected: true });
    for (const [name, provider] of [['Claude Code', 'claude'], ['Antigravity', 'antigravity'], ['Codex', 'codex']] as const) {
      invoke.mockClear();
      useRouter.setState({ route: { screen: 'spawn', params: { projectId: 'oide' } } });
      render(<SpawnScreen />);
      fireEvent.click(screen.getByRole('radio', { name }));
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the login test.' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
      });
      expect(spawned()?.provider ?? 'claude').toBe(provider);
      expect(spawned()?.goal).toBe('Fix the login test.');
      cleanup();
    }
    useCli.setState({ info: null, detected: false });
  });

  it('starts on Codex when Settings › Agents picks it, with Settings › Codex’s mode and model', () => {
    const s = { ...settings, spawn: { ...settings.spawn, defaultProvider: 'codex' as const }, codex: { defaultMode: 'plan' as const, allowBypass: false, extraFlags: '', defaultModel: 'gpt-6-luna' } };
    expect(initialProvider(s, null, codex)).toBe('codex');
    expect(initialProvider(s, null, { ...codex, found: false })).toBe('claude');
    const form = initialForm({ settings: s, projects, scope: 'all', params: { projectId: 'oide' }, cli: null, agy: null, codex });
    expect(form).toMatchObject({ provider: 'codex', mode: 'plan', codexModel: 'gpt-6-luna' });
    expect(modesFor('codex', s, null)).not.toContain('bypassPermissions');
    // A Bypass default without Allow Bypass falls back to Edit automatically, never Auto (ADR 0040).
    const bp = { ...s, codex: { ...s.codex, defaultMode: 'bypassPermissions' as const } };
    expect(initialForm({ settings: bp, projects, scope: 'all', params: { projectId: 'oide' }, cli: null, agy: null, codex }).mode).toBe('acceptEdits');
  });

  it('refuses the project folder and Bypass unless Settings › Codex allows it', () => {
    const form = { ...initialForm({ settings, projects, scope: 'all', params: { projectId: 'oide' }, cli: null, codex }), provider: 'codex' as const, goal: 'x' };
    expect(buildSpec({ ...form, workIn: 'project-folder' }, { allowBypass: true }).ok).toBe(false);
    const bypass = buildSpec({ ...form, mode: 'bypassPermissions' }, { allowBypass: true, agyAllowBypass: true });
    expect(bypass.ok === false && bypass.errors.mode).toMatch(/Settings › Codex/);
    expect(buildSpec({ ...form, mode: 'bypassPermissions' }, { allowBypass: false, codexAllowBypass: true }).ok).toBe(true);
  });
});

describe('Spawn › Codex on a phone', () => {
  it('minimizing and opening again keeps the CLI, its model, the mode and the text', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
      useSpawnDock.setState({ docked: null });
    });
    render(<SpawnScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    fireEvent.change(screen.getByLabelText('Codex model'), { target: { value: 'gpt-6-luna' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Plan/ }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the login test.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(screen.queryByRole('dialog', { name: 'Spawn an agent' })).toBeNull();
    act(() => useSpawnDock.getState().docked!.restore());
    expect(screen.getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Codex model') as HTMLSelectElement).value).toBe('gpt-6-luna');
    expect(screen.getByRole('radio', { name: /^Plan/ }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Fix the login test.');
  });
});
