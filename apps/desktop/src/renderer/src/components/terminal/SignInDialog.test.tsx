// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useTerminals } from '../../stores/terminals';
import { SignInDialog } from './SignInDialog';

// xterm does not run in jsdom: stand in for the view, which starts the pty itself.
vi.mock('./TerminalView', () => ({
  default: ({ label }: { label: string }) => <div aria-label={label} />,
}));

const invoke = vi.fn(async (command: string): Promise<unknown> => {
  if (command === 'terminal.kill') return { ok: true };
  if (command === 'accounts.usage') return [];
  if (command === 'cli.detect' || command === 'providers.detect') return null;
  throw new Error(`[not_implemented] ${command}`);
});

beforeEach(() => {
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  useTerminals.setState({ sessions: {}, groups: {} });
  invoke.mockClear();
});
afterEach(cleanup);

describe('SignInDialog', () => {
  it('is hidden until a sign-in starts', () => {
    render(<SignInDialog />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("shows the account's sign-in terminal and ends it on Close", async () => {
    render(<SignInDialog />);
    let key = '';
    act(() => {
      key = useTerminals.getState().openSignIn('acc-work01', 'Work');
      useTerminals.getState().started(key, 'pty-1');
    });
    expect(screen.getByRole('dialog', { name: 'Sign in to Work' })).toBeTruthy();
    expect(await screen.findByLabelText('Sign-in terminal for Work')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    });
    expect(invoke).toHaveBeenCalledWith('terminal.kill', { terminalId: 'pty-1' });
    expect(invoke).toHaveBeenCalledWith('cli.detect', undefined);
    expect(useTerminals.getState().sessions[key]).toBeUndefined();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const closeAfter = async (...args: Parameters<ReturnType<typeof useTerminals.getState>['openSignIn']>) => {
    render(<SignInDialog />);
    act(() => void useTerminals.getState().openSignIn(...args));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close' })));
    return invoke.mock.calls.filter(([c]) => c === 'cli.detect' || c === 'providers.detect');
  };

  it.each([
    ["the CLI's own sign-in", []],
    ['the default account', ['default', 'Default']],
  ] as const)('checks the sign-in again after %s', async (_name, args) => {
    expect(await closeAfter(...args)).toEqual([['providers.detect', { provider: 'claude', refresh: true }]]);
  });

  it("only detects after an extra account's sign-in, so the CLI's own state is kept", async () => {
    expect(await closeAfter('acc-work01', 'Work')).toEqual([['cli.detect', undefined]]);
  });

  it.each(['antigravity', 'codex'] as const)('checks %s again after its sign-in', async (provider) => {
    expect(await closeAfter(undefined, provider, provider)).toEqual([['providers.detect', { provider, refresh: true }]]);
  });

  it('keeps Escape for claude instead of closing', async () => {
    render(<SignInDialog />);
    act(() => void useTerminals.getState().openSignIn());
    const term = await screen.findByLabelText('Sign-in terminal for Claude Code');
    fireEvent.keyDown(term, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
