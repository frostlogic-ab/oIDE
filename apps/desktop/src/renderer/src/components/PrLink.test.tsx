// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentPrInfo } from '@oide/protocol';

const invoke = vi.fn(async () => ({ ok: true }));
vi.mock('../lib/bridge', () => ({ oide: { invoke: (...a: unknown[]) => invoke(...(a as [])) }, ipcErrorMessage: (e: unknown) => String(e) }));

const { PrLink } = await import('./PrLink');

/** "View PR #12", its state, and the CI indicator (running / passed / failed) that opens the Checks tab. */

const URL = 'https://github.com/o/r/pull/12';
const pr = (checks?: AgentPrInfo['checks'], state: AgentPrInfo['state'] = 'open'): AgentPrInfo => ({ number: 12, url: URL, state, ...(checks ? { checks } : {}) });

afterEach(() => {
  cleanup();
  invoke.mockClear();
});

describe('PrLink CI checks', () => {
  it('shows running checks as finished/total and opens the Checks tab', () => {
    render(<PrLink pr={pr({ state: 'pending', total: 9, completed: 7, failed: 0 })} />);
    const ci = screen.getByRole('button', { name: /^CI running: 7 of 9 checks finished\./ });
    expect(ci.textContent).toBe('7/9');
    fireEvent.click(ci);
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: `${URL}/checks` });
  });

  it('says how many failed, and that all passed', () => {
    render(<PrLink pr={pr({ state: 'failure', total: 9, completed: 9, failed: 2 })} />);
    expect(screen.getByRole('button', { name: /^CI failed: 2 of 9 checks failed\./ }).textContent).toBe('2 failed');
    cleanup();
    render(<PrLink pr={pr({ state: 'success', total: 9, completed: 9, failed: 0 })} />);
    expect(screen.getByRole('button', { name: /^CI passed: all 9 checks passed\./ }).textContent).toBe('9/9');
  });

  it('says "did not run" when every failed check had no runner or was cancelled by another failure, and lists them otherwise', () => {
    const notRun = [{ name: 'Unit tests (macos-latest)', reason: 'no-runner' as const }];
    render(<PrLink pr={pr({ state: 'failure', total: 9, completed: 9, failed: 1, notRun })} />);
    const ci = screen.getByRole('button', { name: /^CI did not run Unit tests \(macos-latest\): no runner\./ });
    expect(ci.textContent).toBe('did not run');
    expect(ci.className).toContain('text-warn');
    expect(ci.getAttribute('title')).toMatch(/Open the checks on GitHub to rerun them\.$/);
    cleanup();
    render(<PrLink pr={pr({ state: 'failure', total: 9, completed: 9, failed: 2, notRun: [{ name: 'mac', reason: 'knock-on' }] })} />);
    const mixed = screen.getByRole('button', { name: /^CI failed: 2 of 9 checks failed \(CI did not run mac: cancelled because another job failed\)\./ });
    expect(mixed.textContent).toBe('2 failed');
    expect(mixed.className).toContain('text-bad');
  });

  it('shows nothing without checks, or once the PR is merged or closed', () => {
    render(<PrLink pr={pr()} />);
    expect(screen.queryByRole('button', { name: /^CI / })).toBeNull();
    cleanup();
    render(<PrLink pr={pr({ state: 'success', total: 1, completed: 1, failed: 0 }, 'merged')} />);
    expect(screen.queryByRole('button', { name: /^CI / })).toBeNull();
  });
});

describe('PrLink: a PR oIDE opened on its own (landing, ADR 0038)', () => {
  it('says "Opened by oIDE after verification" in the tooltips of View PR and the state badge', () => {
    render(<PrLink pr={{ ...pr(), openedBy: 'oide' }} />);
    expect(screen.getByRole('button', { name: 'View pull request #12 (open)' }).getAttribute('title')).toBe('Opened by oIDE after verification');
    expect(screen.getByTitle('Pull request #12 is open. Opened by oIDE after verification')).toBeTruthy();
  });

  it('says nothing of the kind for a PR the user opened', () => {
    render(<PrLink pr={pr()} />);
    expect(screen.getByRole('button', { name: 'View pull request #12 (open)' }).getAttribute('title')).toBeNull();
    expect(screen.queryByTitle(/Opened by oIDE/)).toBeNull();
  });
});
