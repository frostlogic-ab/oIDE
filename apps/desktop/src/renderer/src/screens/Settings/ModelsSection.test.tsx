// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliInfo } from '@oide/protocol';
import { useCli } from '../../stores/cli';
import { useSettings } from '../../stores/settings';
import { setupMockApp } from '../SourceControl/testing';
import { ModelsSection } from './ModelsSection';

let invoke: Awaited<ReturnType<typeof setupMockApp>>['invoke'];

/** The page on the live settings, as Settings › Claude Code › Models draws it. */
function Page() {
  const settings = useSettings((s) => s.settings);
  return settings ? <ModelsSection settings={settings} builtIns={null} embedded /> : null;
}
const combo = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;
const texts = (el: HTMLSelectElement) => [...el.options].map((o) => o.textContent);
/** The CLI as main sends it (`cli.changed`), with what agents on Latest reported. */
const report = (latestModels: CliInfo['latestModels'], version = '2.1.354') =>
  useCli.getState().apply({ found: true, version, inTestedRange: true, signedIn: 'yes', features: {}, latestModels });

beforeEach(async () => {
  ({ invoke } = await setupMockApp());
  await useSettings.getState().load();
  const s = structuredClone(useSettings.getState().settings!);
  s.models.versions = {};
  useSettings.setState({ settings: s });
  useCli.setState({ info: null, detected: false });
});
afterEach(cleanup);

describe('Settings › Claude Code › Models › Model versions', () => {
  it('before any report names no model as in use', () => {
    render(<Page />);
    expect(screen.getAllByText(/^The CLI picks the newest model it knows\. oIDE shows which one after the first agent runs/)).toHaveLength(4);
    expect(screen.queryByText(/^uses /)).toBeNull();
    expect(screen.queryByText(/claude-(opus|sonnet|haiku|fable)-/)).toBeNull();
  });

  it('names the model and the CLI version an agent on Latest reported', () => {
    report({ opus: { id: 'claude-opus-5-6', cliVersion: '2.1.354', at: 1 } });
    render(<Page />);
    expect(screen.getByText('uses claude-opus-5-6 (latest, reported by CLI 2.1.354)')).toBeTruthy();
    expect(screen.queryByText(/update the CLI/)).toBeNull();
  });

  it('shows an id oIDE does not know as reported, without "update the CLI"', () => {
    report({ opus: { id: 'claude-opus-9-9', cliVersion: '2.1.354', at: 1 } });
    render(<Page />);
    expect(screen.getByText('uses claude-opus-9-9 (latest, reported by CLI 2.1.354)')).toBeTruthy();
    expect(screen.queryByText(/update the CLI/)).toBeNull();
  });

  it('says when the CLI is behind, until another CLI version is detected', () => {
    const latest = { sonnet: { id: 'claude-sonnet-5-5[1m]', cliVersion: '2.1.325', at: 1 } };
    report(latest, '2.1.325');
    render(<Page />);
    const line = 'Claude Code CLI 2.1.325 ran Sonnet 5.5 for Latest. Sonnet 5.6 is available: update the CLI.';
    expect(screen.getByText(line)).toBeTruthy();
    act(() => report(latest, '2.1.354'));
    expect(screen.queryByText(line)).toBeNull();
    expect(screen.getByText('uses claude-sonnet-5-5[1m] (latest, reported by CLI 2.1.325)')).toBeTruthy();
  });

  it('offers 5.6 and every older version', () => {
    render(<Page />);
    expect(texts(combo('Sonnet version'))).toEqual(['Latest (auto-update)', 'Sonnet 5.6', 'Sonnet 5.5']);
    expect(texts(combo('Opus version'))).toEqual(['Latest (auto-update)', 'Opus 5.6', 'Opus 5.5', 'Opus 5', 'Opus 4.8']);
  });

  it('pins the version picked and names its exact id', async () => {
    render(<Page />);
    await act(async () => {
      fireEvent.change(combo('Opus version'), { target: { value: '5.5' } });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { models: { versions: { opus: '5.5' } } } });
    expect(combo('Opus version').value).toBe('5.5');
    expect(screen.getByText('uses claude-opus-5-5')).toBeTruthy();
  });

  it('says the CLI picks the model on Latest and the list is oIDE’s own', () => {
    render(<Page />);
    expect(screen.getByText(/"Latest" passes the family name to the Claude Code CLI, which picks the model\..*The versions listed are the ones this oIDE release knows\./)).toBeTruthy();
    expect(screen.queryByText(/list comes from the CLI/)).toBeNull();
  });
});
