// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

beforeEach(async () => {
  ({ invoke } = await setupMockApp());
  await useSettings.getState().load();
  const s = structuredClone(useSettings.getState().settings!);
  s.models.versions = {};
  useSettings.setState({ settings: s });
});
afterEach(cleanup);

describe('Settings › Claude Code › Models › Model versions', () => {
  it('names the newest version of each family on Latest', () => {
    render(<Page />);
    for (const id of ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']) expect(screen.getByText(`uses ${id} (latest)`)).toBeTruthy();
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
