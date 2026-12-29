// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupState } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { stubMedia } from '../../lib/mediaTestHelper';
import { createMockBridge } from '../../lib/mock';
import { settings } from '../../lib/mock/fixtures';
import { leaveSetup } from '../../lib/setup/open';
import { useOrchestrator } from '../../stores/orchestrator';
import { navigate, useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useSetup } from '../../stores/setup';
import { AppFrame } from './AppFrame';

installFallbackBridge(createMockBridge());

beforeEach(() => {
  useSettings.setState({ settings: structuredClone(settings) });
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true }) });
  useOrchestrator.setState({ panel: 'closed' });
  useRouter.setState({ route: { screen: 'usage', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const bar = () => screen.queryByRole('navigation', { name: 'Primary' });
const status = () => screen.queryByRole('contentinfo');
const setup = () => screen.findByRole('heading', { level: 1, name: 'How do you want to work?' }, { timeout: 10_000 });

describe('AppFrame on a screen that fills the window', () => {
  it('has no rail and no status bar on setup, and both again after it', async () => {
    render(<AppFrame />);
    expect(bar()).toBeTruthy();
    expect(status()).toBeTruthy();
    act(() => navigate('setup', { step: 'how' }));
    await setup();
    expect(bar()).toBeNull();
    expect(status()).toBeNull();
    expect(screen.getByText('Set up oIDE')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Skip setup' })).toBeTruthy();
    expect(document.title).toBe('Set up oIDE · oIDE');
    act(() => leaveSetup());
    expect(bar()).toBeTruthy();
    expect(status()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Skip setup' })).toBeNull();
  });

  it("keeps the orchestrator's circle and its pinned panel", async () => {
    useRouter.setState({ route: { screen: 'setup', params: { step: 'how' } } });
    render(<AppFrame />);
    await setup();
    expect(screen.getByRole('button', { name: /^Orchestrator, / })).toBeTruthy();
    act(() => useOrchestrator.setState({ panel: 'pinned' }));
    expect(screen.getByRole('button', { name: 'Close the orchestrator panel' })).toBeTruthy();
  });

  it('has no bar at the bottom of a phone on setup, and has it again after', async () => {
    stubMedia({ phone: true, touch: true });
    render(<AppFrame />);
    expect(screen.getByRole('button', { name: /^More/ })).toBeTruthy();
    act(() => navigate('setup', { step: 'how' }));
    await setup();
    expect(bar()).toBeNull();
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
    act(() => leaveSetup());
    expect(screen.getByRole('button', { name: /^More/ })).toBeTruthy();
  });
});
