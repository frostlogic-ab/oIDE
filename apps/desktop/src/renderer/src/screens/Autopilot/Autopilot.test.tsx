// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { settings as fxSettings } from '../../lib/mock/fixtures';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import AutopilotScreen from './index';

function withReviewer(on: boolean) {
  const s = structuredClone(fxSettings);
  s.agents.verification.reviewer = on;
  useSettings.setState({ settings: Settings.parse(s) });
}

const graph = () => screen.getByTestId('line-graph');
const nodeButton = (title: string) => within(graph()).getByRole('button', { name: new RegExp(`^${title},`) });

beforeEach(() => {
  installFallbackBridge({ invoke: (async () => null) as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  useRouter.setState({ route: { screen: 'autopilot', params: {} }, back: [{ screen: 'wall', params: {} }], forward: [] });
  useScope.setState({ scope: 'all' });
  withReviewer(false);
});
afterEach(() => {
  cleanup();
  delete (window as { oide?: unknown }).oide;
});

describe('Autopilot screen', () => {
  it('draws every stage as a button, in flow order, named by title, who runs it and its chips', () => {
    render(<AutopilotScreen />);
    const titles = within(graph())
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label')!.split(',')[0]);
    expect(titles).toEqual(['Approved', 'Dispatch', 'Setup', 'Build', 'Checks', 'Review', 'Needs you', 'Verified', 'Landing', 'Shipped', 'Closed']);
    expect(nodeButton('Dispatch').getAttribute('aria-label')).toMatch(/^Dispatch, run by Autopilot, Usage ceiling \d+%/);
    // All projects: landing is per project.
    expect(nodeButton('Landing').getAttribute('aria-label')).toContain('Per project');
    // The gate is one group.
    expect(within(screen.getByRole('group', { name: 'Gate' })).getAllByRole('button').map((b) => b.getAttribute('aria-label')!.split(',')[0])).toEqual(['Checks', 'Review']);
  });

  it('draws Review off with the reviewer off, and Overview says so', () => {
    render(<AutopilotScreen />);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/, off$/);
    expect(screen.getByRole('list', { name: 'Edges' }).textContent).toContain('Checks goes on to Verified');
    fireEvent.click(nodeButton('Review'));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { node: 'review' } });
    expect(nodeButton('Review').getAttribute('aria-current')).toBe('true');
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(within(inspector).getByRole('heading', { name: 'Review' })).toBeTruthy();
    expect(inspector.textContent).toContain('Off: the reviewer is turned off');
  });

  it('redraws Review as on when the reviewer is turned on in the settings store, without a reload', () => {
    useRouter.setState({ route: { screen: 'autopilot', params: { node: 'review' } } });
    render(<AutopilotScreen />);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/, off$/);
    act(() => withReviewer(true));
    expect(nodeButton('Review').getAttribute('aria-label')).not.toMatch(/off/);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/^Review, run by Reviewer agent · /);
    const edges = screen.getByRole('list', { name: 'Edges' }).textContent;
    expect(edges).toContain('Checks goes on to Review');
    expect(edges).toContain('Review sends work back to Build, at most');
    expect(edges).not.toContain('Checks goes on to Verified');
    expect(screen.getByRole('complementary', { name: 'Inspector' }).textContent).not.toContain('Off:');
  });

  it('moves along the flow with the arrow keys; Enter selects', () => {
    render(<AutopilotScreen />);
    nodeButton('Build').focus();
    fireEvent.keyDown(nodeButton('Build'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton('Checks'));
    fireEvent.keyDown(nodeButton('Checks'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton('Build'));
    // A button's Enter is its click.
    fireEvent.click(document.activeElement!);
    expect(useRouter.getState().route.params).toEqual({ node: 'build' });
  });

  it('names every edge for screen readers', () => {
    withReviewer(true);
    render(<AutopilotScreen />);
    const items = within(screen.getByRole('list', { name: 'Edges' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toContain('Checks sends work back to Build, at most 3 rounds');
    expect(items).toContain('Needs you answers Build');
    expect(items).toContain('Landing ends in Closed, discarded or archived');
  });

  it('Open in Settings on Checks goes to Settings with the verify anchor; Back returns to the line', () => {
    render(<AutopilotScreen />);
    fireEvent.click(nodeButton('Checks'));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'verify' } });
    act(() => useRouter.getState().goBack());
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { node: 'checks' } });
  });

  it('shows an introduction with nothing selected, and a placeholder under Runs', () => {
    render(<AutopilotScreen />);
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(within(inspector).getByRole('heading', { name: 'The Autopilot line' })).toBeTruthy();
    fireEvent.click(within(inspector).getByRole('tab', { name: 'Runs' }));
    expect(useRouter.getState().route.params).toEqual({ tab: 'runs' });
    expect(inspector.textContent).toContain('Past runs will show here');
  });
});
