// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentEvent, AgentSummary, type AgentEventDraft, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { stubMedia } from '../../lib/mediaTestHelper';
import { trackTranscriptFind } from '../../lib/telemetry';
import { projects, settings } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import FocusScreen from './index';

vi.mock('../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../lib/telemetry')>()), trackTranscriptFind: vi.fn() }));

/**
 * Find in transcript, in jsdom. jsdom has no layout: the transcript's scroll box is given a height
 * so the virtualizer renders rows at all; it never scrolls here, so going to a match is checked
 * through the count, the current-row marker and the paused tail.
 */
const ID = 'a-find';
let all: AgentEvent[] = [];
const makeEvents = (n: number, needles: number[]): AgentEvent[] =>
  Array.from({ length: n }, (_, i) =>
    AgentEvent.parse({
      ...({ type: i % 2 ? 'assistant-text' : 'user-text', text: needles.includes(i) ? `row ${i} has the Needle in it` : `row ${i} plain` } as AgentEventDraft),
      agentId: ID,
      seq: i,
      ts: 1000 + i,
    }),
  );

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  switch (command) {
    case 'agents.events': {
      const { beforeSeq } = input as { beforeSeq?: number };
      return (beforeSeq === undefined ? all : all.filter((e) => e.seq < beforeSeq)).slice(-500);
    }
    case 'artifacts.list':
    case 'extensions.installed':
    case 'extensions.enabledFor':
    case 'git.diff':
      return [];
    case 'artifacts.uses':
      return {};
    default:
      return { ok: true };
  }
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const agent = AgentSummary.parse({
  id: ID,
  projectId: 'oide',
  title: 'Find things',
  status: 'running',
  mode: 'default',
  model: 'opus',
  branch: 'oide/find',
  worktreePath: '/w/find',
  subagents: [],
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now(),
});

const calls = (command: string) => invoke.mock.calls.filter((c) => c[0] === command).map((c) => c[1]);
const ctrlF = (target: Element | Window = window) => fireEvent.keyDown(target, { key: 'f', ctrlKey: true });
const findInput = () => screen.queryByRole('textbox', { name: 'Find in transcript' }) as HTMLInputElement | null;
const count = () => screen.getByRole('search', { name: 'Find in transcript' }).querySelector('[aria-live="polite"]')!.textContent;

const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
beforeAll(() => {
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      return this.getAttribute('aria-label') === 'Transcript' ? 900 : 0;
    },
  });
});
afterAll(() => {
  Object.defineProperty(Element.prototype, 'clientHeight', clientHeight);
});

let detach: () => void;
beforeEach(() => {
  invoke.mockClear();
  vi.mocked(trackTranscriptFind).mockClear();
  all = makeEvents(40, [5, 30, 36]);
  useAgents.setState({ byId: { [ID]: agent }, order: [ID], events: {}, loaded: true });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useScope.setState({ scope: 'all' });
  useRouter.setState({ route: { screen: 'focus', params: { agentId: ID } }, back: [], forward: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});

async function open() {
  render(<FocusScreen />);
  await screen.findByText('row 36 has the Needle in it');
}

describe('Find in transcript', () => {
  it('opens with Ctrl+F, counts matches over all loaded rows, Enter / Shift+Enter move, Esc closes', async () => {
    await open();
    const region = screen.getByRole('region', { name: 'Transcript' });
    region.focus();
    ctrlF(region);
    const input = findInput()!;
    expect(input).toBeTruthy();
    expect(document.activeElement).toBe(input);

    // The search starts at the top of the view (the virtualizer shows the newest rows: 11-39 here).
    fireEvent.change(input, { target: { value: 'needle' } });
    expect(count()).toBe('2 of 3');
    const current = () => document.querySelector('[data-find="current"]');
    expect(current()?.textContent).toContain('row 30 has the Needle');
    expect(document.querySelector('[data-find="match"]')?.textContent).toContain('row 36 has the Needle');
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(count()).toBe('3 of 3');
    expect(current()?.textContent).toContain('row 36 has the Needle');

    // Row 5 was never rendered: found through the row model.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(count()).toBe('1 of 3');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(count()).toBe('3 of 3');
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    expect(count()).toBe('2 of 3');

    fireEvent.change(input, { target: { value: 'needlex' } });
    expect(count()).toBe('No results');
    expect(screen.getByRole('button', { name: 'Next match' })).toHaveProperty('disabled', true);
    fireEvent.change(input, { target: { value: 'needle' } });

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(findInput()).toBeNull();
    expect(document.activeElement).toBe(region);
    // Esc closed the bar; it did not go back to the Wall.
    expect(useRouter.getState().route.screen).toBe('focus');
    expect(trackTranscriptFind).toHaveBeenCalledTimes(1);
    expect(trackTranscriptFind).toHaveBeenCalledWith(3);
  });

  it('keeps the current match when new events stream in', async () => {
    await open();
    ctrlF();
    fireEvent.change(findInput()!, { target: { value: 'needle' } });
    expect(count()).toBe('2 of 3');
    act(() => {
      const live = [...all, AgentEvent.parse({ type: 'assistant-text', text: 'a new Needle arrives', agentId: ID, seq: 40, ts: 2000 })];
      useAgents.setState({ events: { [ID]: live } });
    });
    expect(count()).toBe('2 of 4');
    expect(document.querySelector('[data-find="current"]')?.textContent).toContain('row 30 has the Needle');
  });

  it('leaves Ctrl+F to other text fields but not the composer, and the close button ends the session once', async () => {
    await open();
    const other = document.createElement('input');
    document.body.appendChild(other);
    other.focus();
    ctrlF(other);
    expect(findInput()).toBeNull();
    other.remove();

    const composer = screen.getByPlaceholderText(/Steer this agent/);
    composer.focus();
    ctrlF(composer);
    expect(findInput()).toBeTruthy();
    // Ctrl+F again in its own box keeps it open.
    ctrlF(findInput()!);
    expect(findInput()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close find' }));
    expect(findInput()).toBeNull();
    // Nothing was searched: no event.
    expect(trackTranscriptFind).not.toHaveBeenCalled();
  });

  it('says only loaded messages are searched and loads the previous page', async () => {
    all = makeEvents(600, [10, 590]);
    render(<FocusScreen />);
    await screen.findByText('row 590 has the Needle in it');
    ctrlF();
    fireEvent.change(findInput()!, { target: { value: 'needle' } });
    expect(count()).toBe('1 of 1');
    expect(screen.getByText('Searching loaded messages')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    await waitFor(() => expect(calls('agents.events')).toContainEqual({ agentId: ID, limit: 500, beforeSeq: 100 }));
    await waitFor(() => expect(count()).toBe('2 of 2'));
    expect(screen.queryByText('Searching loaded messages')).toBeNull();
  });

  it('on a phone: opens from More, goes to the next hit and closes by tapping, and gives the focus back', async () => {
    stubMedia({ phone: true, touch: true });
    try {
      await open();
      const more = screen.getByRole('button', { name: 'More actions' });
      const find = () => {
        fireEvent.click(more);
        fireEvent.click(screen.getByRole('menuitem', { name: 'Find in transcript' }));
      };
      find();
      expect(document.activeElement).toBe(findInput());
      fireEvent.change(findInput()!, { target: { value: 'needle' } });
      expect(count()).toBe('2 of 3');
      // The tail is paused, but "Jump to latest" waits until the bar is closed.
      expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
      expect(count()).toBe('3 of 3');
      expect(document.querySelector('[data-find="current"]')?.textContent).toContain('row 36 has the Needle');
      fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
      expect(count()).toBe('2 of 3');
      // Picked again with the bar open: back to its field, the search kept.
      find();
      expect(document.activeElement).toBe(findInput());
      expect(findInput()!.value).toBe('needle');
      fireEvent.click(screen.getByRole('button', { name: 'Close find' }));
      expect(findInput()).toBeNull();
      expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeTruthy();
      expect(document.activeElement).not.toBe(document.body);
      expect(trackTranscriptFind).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
