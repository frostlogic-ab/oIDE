// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { AgentSummary, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { PrActions } from '../screens/Wall/components/ReviewActions';
import { connectPrAvailability, knownPrAvailable, recheckPrAvailability, usePrAvailabilityStore } from './prAvailability';

/** Open PR on the tile and in the agent menu, when `git.prAvailable` goes from no to yes (a gh sign-in in a terminal). */

const agent = { id: 'a1', projectId: 'p1', title: 'Fix it', status: 'ready-for-review', branch: 'oide/fix', worktreePath: '/wt/fix' } as AgentSummary;
let available: boolean;
let asked: number;
let gitChanged: ((e: { projectId: string }) => void) | undefined;
let off: () => void;

beforeEach(() => {
  available = false;
  asked = 0;
  usePrAvailabilityStore.setState({ byProject: {} });
  installFallbackBridge({
    invoke: vi.fn(async (command: string) => {
      if (command !== 'git.prAvailable') throw new Error(`[not_implemented] ${command}`);
      asked++;
      return { available };
    }),
    on: (event: string, fn: (e: { projectId: string }) => void) => {
      if (event === 'git.changed') gitChanged = fn;
      return () => {};
    },
    platform: 'win32',
  } as unknown as OideBridge);
  off = connectPrAvailability();
});

afterEach(() => {
  cleanup();
  off();
});

const openPr = () => screen.queryByRole('button', { name: 'Open PR' });

async function signedOutTile() {
  const view = render(<PrActions agent={agent} />);
  await waitFor(() => expect(openPr()).toBeNull());
  expect(knownPrAvailable('p1')).toBe(false);
  return view;
}

describe('pull request availability', () => {
  it.each([
    ['the window gets the focus back', () => window.dispatchEvent(new Event('focus'))],
    ['git.changed', () => gitChanged?.({ projectId: 'p1' })],
    ['the Clone tab found gh signed in', () => recheckPrAvailability()],
  ])('a no turns into a yes on a mounted tile when %s', async (_name, signal) => {
    await signedOutTile();
    available = true;
    act(() => void signal());
    await waitFor(() => expect(openPr()).not.toBeNull());
    expect(knownPrAvailable('p1')).toBe(true);
  });

  it('asks again when a tile mounts after a no', async () => {
    const view = await signedOutTile();
    view.unmount();
    available = true;
    render(<PrActions agent={agent} />);
    await waitFor(() => expect(openPr()).not.toBeNull());
  });

  it('keeps a yes for the session', async () => {
    available = true;
    render(<PrActions agent={agent} />);
    await waitFor(() => expect(knownPrAvailable('p1')).toBe(true));
    act(() => {
      window.dispatchEvent(new Event('focus'));
      gitChanged?.({ projectId: 'p1' });
    });
    expect(asked).toBe(1);
  });
});
