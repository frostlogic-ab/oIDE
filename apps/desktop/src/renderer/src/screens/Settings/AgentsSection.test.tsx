// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Settings, reviewedByLine, type CliInfo, type OideBridge } from '@oide/protocol';
import { TOUCH_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useCli } from '../../stores/cli';
import { useSettings } from '../../stores/settings';
import { AgentsSection, movedReviewerOrder, reviewerCliOptions } from './AgentsSection';
import { CompactRows } from './ui';

/** Settings › Agents › Verify work before review › Reviewer (cross-vendor review). */

let current: Settings;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'settings.update') {
    const patch = (input as { patch: { agents: { verification: Record<string, unknown> } } }).patch;
    current = Settings.parse({ ...current, agents: { ...current.agents, verification: { ...current.agents.verification, ...patch.agents.verification } } });
    return current;
  }
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
const cli = (p: Partial<CliInfo>): CliInfo => ({ found: true, inTestedRange: true, signedIn: 'unknown', features: {}, ...p });

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} });
  useSettings.setState({ settings: current });
  useCli.setState({ info: cli({}), detected: true });
  useAgy.setState({ info: cli({ provider: 'antigravity' }), detected: true });
  useCodex.setState({ info: cli({ provider: 'codex' }), detected: true });
});
afterEach(() => cleanup());

describe('Settings › Agents › Reviewer', () => {
  it('offers the five choices with a line each, another CLI by default', () => {
    render(<AgentsSection settings={current} />);
    const group = screen.getByRole('group', { name: 'Reviewer' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(['other', 'same', 'claude', 'antigravity', 'codex']);
    expect(radios.find((r) => r.checked)?.value).toBe('other');
    expect(radios.every((r) => !r.disabled)).toBe(true);
    expect(within(group).getByText(/The first CLI in the order below that is not the one that did the work/)).toBeTruthy();
    expect(within(group).getByText(/Codex reviews all work, in its read-only sandbox/)).toBeTruthy();
    expect(screen.getByText('Verify work before review')).toBeTruthy();
  });

  it('saves the choice', async () => {
    render(<AgentsSection settings={current} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: /The same CLI/ }));
    });
    expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { reviewerCli: 'same' } } } });
    expect(current.agents.verification.reviewerCli).toBe('same');
  });

  it('disables a CLI that is not found, with the reason', () => {
    useAgy.setState({ info: cli({ provider: 'antigravity', found: false }), detected: true });
    render(<AgentsSection settings={current} />);
    const group = screen.getByRole('group', { name: 'Reviewer' });
    const agy = within(group).getByRole('radio', { name: /^Antigravity/ }) as HTMLInputElement;
    expect(agy.disabled).toBe(true);
    expect(document.getElementById(agy.getAttribute('aria-describedby')!)?.textContent).toMatch(/Antigravity is not found on this computer/);
    // The other CLI still works: it falls back to the builder's own.
    expect((within(group).getByRole('radio', { name: /Another CLI/ }) as HTMLInputElement).disabled).toBe(false);
  });

  it('disables Codex when it is not found', () => {
    useCodex.setState({ info: cli({ provider: 'codex', found: false }), detected: true });
    render(<AgentsSection settings={current} />);
    const codex = within(screen.getByRole('group', { name: 'Reviewer' })).getByRole('radio', { name: /^Codex/ }) as HTMLInputElement;
    expect(codex.disabled).toBe(true);
    expect(document.getElementById(codex.getAttribute('aria-describedby')!)?.textContent).toMatch(/Codex is not found on this computer/);
  });

  it('shows the order Another CLI tries, and saves a CLI moved up', async () => {
    render(<AgentsSection settings={current} />);
    const list = screen.getByRole('list', { name: 'Order to try' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent?.replace(/\d/g, ''))).toEqual(['Claude Code', 'Antigravity', 'Codex']);
    expect((within(list).getByRole('button', { name: 'Move Claude Code up' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(within(list).getByRole('button', { name: 'Move Codex up' }));
    });
    expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { reviewerOrder: ['claude', 'codex', 'antigravity'] } } } });
    expect(current.agents.verification.reviewerOrder).toEqual(['claude', 'codex', 'antigravity']);
  });

  it('movedReviewerOrder: one place up or down, never past either end; a partial saved order is made whole', () => {
    expect(movedReviewerOrder(undefined, 'codex', -1)).toEqual(['claude', 'codex', 'antigravity']);
    expect(movedReviewerOrder(undefined, 'claude', -1)).toEqual(['claude', 'antigravity', 'codex']);
    expect(movedReviewerOrder(['codex'], 'codex', 1)).toEqual(['claude', 'codex', 'antigravity']);
  });

  it('reviewerCliOptions: nothing disabled before detection answers', () => {
    expect(reviewerCliOptions({ claudeFound: true, agyFound: true }).every((o) => !o.disabled)).toBe(true);
    expect(reviewerCliOptions({ claudeFound: true, agyFound: true, codexFound: false }).find((o) => o.value === 'codex')).toMatchObject({ disabled: true, why: expect.stringMatching(/Codex is not found/) });
    expect(reviewerCliOptions({ claudeFound: false, agyFound: true }).find((o) => o.value === 'claude')).toMatchObject({ disabled: true, why: expect.stringMatching(/Claude Code is not found/) });
  });
});

describe('reviewedByLine', () => {
  it('names the CLI, and the reason when the builder’s own CLI reviewed instead', () => {
    expect(reviewedByLine({ provider: 'antigravity' })).toBe('Reviewed by Antigravity');
    expect(reviewedByLine({ provider: 'claude', fallbackReason: 'Antigravity is not signed in' })).toBe('Reviewed by the same CLI (Claude Code): Antigravity is not signed in');
    expect(reviewedByLine({ provider: 'claude', builderProvider: 'antigravity', fallbackReason: 'the branch contains .agents/hooks.json, which Antigravity would run on its own' })).toBe(
      'Reviewed by Claude Code instead: the branch contains .agents/hooks.json, which Antigravity would run on its own',
    );
  });
});

describe('Settings › Agents: the rows shared with the Autopilot screen (autopilotRows.tsx)', () => {
  const patches = () => invoke.mock.calls.filter((c) => c[0] === 'settings.update').map((c) => (c[1] as { patch: unknown }).patch);

  it('render with their labels and save as before', async () => {
    render(<AgentsSection settings={current} />);
    await act(async () => {
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Hold starts at plan usage' }), { target: { value: '70' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Starts per board per day' }), { target: { value: '12' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Keep running slots free for work being verified' }), { target: { value: '2' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Tokens per card' }), { target: { value: '500' } });
      fireEvent.click(screen.getByRole('switch', { name: 'Keep waiting branches current with main' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Fix failing CI' }));
      fireEvent.click(screen.getByRole('switch', { name: 'Ask an independent reviewer' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Send back at most' }), { target: { value: '4' } });
      fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    });
    expect(patches()).toEqual([
      { agents: { autopilot: { usageCeiling: 0.7 } } },
      { agents: { autopilot: { startsPerDay: 12 } } },
      { agents: { autopilot: { gateReserve: 2 } } },
      { agents: { autopilot: { maxTokens: 500_000 } } },
      { agents: { landing: { keepCurrent: true } } },
      { agents: { autoFixPrs: { ci: false } } },
      { agents: { verification: { reviewer: true } } },
      { agents: { verification: { maxRounds: 4 } } },
      { spawn: { defaultProvider: 'codex' } },
    ]);
  });

  it('shows the same validation messages, and saves nothing out of range', () => {
    render(<AgentsSection settings={current} />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Hold starts at plan usage' }), { target: { value: '5' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Working time per card' }), { target: { value: '1.5' } });
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['Choose between 10 and 100', 'Enter a whole number']);
    expect(patches()).toEqual([]);
  });

  it('groups the landing rows that are not per project under Landing (the Autopilot screen opens it)', () => {
    render(<AgentsSection settings={current} />);
    const heading = screen.getByRole('heading', { name: 'Landing' });
    expect(heading.id).toBe('settings-agent-landing');
  });
});

describe('Settings › Agents: help texts by touch', () => {
  beforeEach(() => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === TOUCH_QUERY, addEventListener: () => undefined, removeEventListener: () => undefined })));
  afterEach(() => vi.unstubAllGlobals());

  /** What a finger sends, without the focus: an iPhone gives a tapped button none. */
  const tap = (el: Element) => {
    fireEvent.pointerDown(el, { pointerType: 'touch' });
    fireEvent.pointerUp(el, { pointerType: 'touch' });
    fireEvent.click(el);
  };

  it('a tap on the "i" shows the text; a second one, or one elsewhere, closes it', () => {
    // Compact, as on the Autopilot screen: every row's description is behind its "i".
    render(
      <CompactRows value={true}>
        <AgentsSection settings={current} />
      </CompactRows>,
    );
    const info = screen.getByRole('button', { name: 'About Tokens per card' });
    const text = document.getElementById(info.getAttribute('aria-describedby')!)!;
    const shown = () => text.hasAttribute('data-open');
    expect(text.textContent).not.toBe('');
    expect(shown()).toBe(false);
    tap(info);
    expect(shown()).toBe(true);
    tap(info);
    expect(shown()).toBe(false);
    tap(info);
    expect(shown()).toBe(true);
    tap(document.body);
    expect(shown()).toBe(false);
  });
});
