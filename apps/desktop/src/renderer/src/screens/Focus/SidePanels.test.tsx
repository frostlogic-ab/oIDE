// @vitest-environment jsdom
/**
 * Focus in a narrow or zoomed window: the Inspector and the agent list open over the session from their buttons.
 * jsdom knows no container queries, so both buttons count as visible here (the narrow layout); `wide()` hides them.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { projects, settings } from '../../lib/mock/fixtures';
import { lineAgents } from '../../lib/mock/wall';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import FocusScreen from './index';

const invoke = vi.fn(async (command: string): Promise<unknown> => (command === 'agents.goal' ? { projectId: 'oide', goal: '' } : command === 'settings.update' ? useSettings.getState().settings : []));
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const agents: AgentSummary[] = lineAgents().filter((a) => a.status === 'running').slice(0, 2);
const [first, second] = agents as [AgentSummary, AgentSummary];
let detach: () => void;

beforeEach(() => {
  useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id), events: {}, loaded: true });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useScope.setState({ scope: 'all' });
  useRouter.setState({ route: { screen: 'focus', params: { agentId: first.id } }, back: [], forward: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
  delete (HTMLElement.prototype as Partial<HTMLElement>).checkVisibility;
});

/** Room for every column: the header has neither button. */
function wide() {
  HTMLElement.prototype.checkVisibility = () => false;
}
const inspectorButton = () => screen.getByRole('button', { name: 'Inspector' });
const listButton = () => screen.getByRole('button', { name: 'Agents' });
const expanded = (button: HTMLElement) => button.getAttribute('aria-expanded');
const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
const route = () => useRouter.getState().route;

describe('Focus: the Inspector over the session', () => {
  it('opens from its button; Esc closes it and returns the focus to the button, and only the next Esc leaves Focus', () => {
    render(<FocusScreen />);
    expect(expanded(inspectorButton())).toBe('false');
    fireEvent.click(inspectorButton());
    expect(expanded(inspectorButton())).toBe('true');
    const panel = screen.getByRole('complementary', { name: 'Inspector' });
    expect(inspectorButton().getAttribute('aria-controls')).toBe(panel.id);
    expect(document.activeElement).toBe(within(panel).getByRole('tab', { selected: true }));

    escape();
    expect(expanded(inspectorButton())).toBe('false');
    expect(document.activeElement).toBe(inspectorButton());
    expect(route().screen).toBe('focus');

    escape();
    expect(route().screen).toBe('wall');
  });

  it('closes with its own button, and when the person goes on in the session', () => {
    render(<FocusScreen />);
    fireEvent.click(inspectorButton());
    fireEvent.click(screen.getByRole('button', { name: 'Close the inspector' }));
    expect(expanded(inspectorButton())).toBe('false');
    expect(document.activeElement).toBe(inspectorButton());

    fireEvent.click(inspectorButton());
    const message = screen.getByPlaceholderText(/^Steer this agent/);
    message.focus();
    fireEvent.focus(message);
    expect(expanded(inspectorButton())).toBe('false');
    expect(document.activeElement).toBe(message);
  });

  it('opens for Raw terminal, which is a tab in it', () => {
    render(<FocusScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Raw terminal' }));
    expect(expanded(inspectorButton())).toBe('true');
    expect(screen.getByRole('tab', { name: 'Terminal' }).getAttribute('aria-selected')).toBe('true');
  });

  it('is closed for another agent', () => {
    render(<FocusScreen />);
    fireEvent.click(inspectorButton());
    fireEvent.keyDown(document.activeElement!, { key: 'j' });
    expect(route().params).toEqual({ agentId: second.id });
    expect(expanded(inspectorButton())).toBe('false');
  });

  it('does not open where it is beside the session, so one Esc leaves Focus', () => {
    wide();
    render(<FocusScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Raw terminal' }));
    expect(expanded(inspectorButton())).toBe('false');
    escape();
    expect(route().screen).toBe('wall');
  });

  it('gives Esc back to the screen when the window grew while it was open', () => {
    render(<FocusScreen />);
    fireEvent.click(inspectorButton());
    wide();
    escape();
    expect(route().screen).toBe('wall');
  });
});

describe('Focus: the agent list over the session', () => {
  it('opens on the open agent, walks with J, and closes on the picked agent with the focus on its button', async () => {
    render(<FocusScreen />);
    fireEvent.click(listButton());
    const list = screen.getByRole('complementary', { name: 'Other agents' });
    const row = (a: AgentSummary) => within(list).getByRole('button', { name: new RegExp(`^${a.title}:`) });
    expect(document.activeElement).toBe(row(first));

    fireEvent.keyDown(document.activeElement!, { key: 'j' });
    expect(expanded(listButton())).toBe('true');
    expect(document.activeElement).toBe(row(second));

    fireEvent.click(row(second));
    await waitFor(() => expect(expanded(listButton())).toBe('false'));
    expect(route().params).toEqual({ agentId: second.id });
    expect(document.activeElement).toBe(listButton());
  });

  it('closes with Esc before Esc leaves Focus', () => {
    render(<FocusScreen />);
    fireEvent.click(listButton());
    escape();
    expect(expanded(listButton())).toBe('false');
    expect(document.activeElement).toBe(listButton());
    expect(route().screen).toBe('focus');
  });

  it('is in the header of a subagent too', () => {
    const lead: AgentSummary = {
      ...first,
      subagents: [{ id: 'sub-1', agentId: first.id, name: 'Parser tests', task: 'Write tests', tier: 'standard', model: 'sonnet', effort: 'medium', status: 'running', startedAt: 0 }] as unknown as AgentSummary['subagents'],
    };
    useAgents.setState({ byId: { [lead.id]: lead }, order: [lead.id] });
    render(<FocusScreen />);
    fireEvent.click(listButton());
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Other agents' })).getByRole('button', { name: /^Parser tests/ }));
    expect(route().params).toEqual({ agentId: lead.id, subagentId: 'sub-1' });
    expect(expanded(listButton())).toBe('false');
    expect(document.activeElement).toBe(listButton());
    expect(inspectorButton()).toBeTruthy();
  });
});
