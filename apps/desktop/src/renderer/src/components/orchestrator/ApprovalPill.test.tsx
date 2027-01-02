// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OideBridge, OrchestratorEvent } from '@oide/protocol';
import { TOUCH_QUERY } from '@oide/ui';
import { useOrchestrator } from '../../stores/orchestrator';
import { ApprovalPill, ApprovalPillHost } from './ApprovalPill';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.oide;
});

function pill(seconds = 5) {
  let t = 0;
  const onCancel = vi.fn();
  const onNow = vi.fn();
  render(<ApprovalPill label="Allow Run npm test for Fix the login" seconds={seconds} onCancel={onCancel} onNow={onNow} now={() => t} />);
  const advance = (ms: number) =>
    act(() => {
      t += ms;
      vi.advanceTimersByTime(ms);
    });
  return { onCancel, onNow, advance };
}

const ring = () => screen.getByRole('progressbar', { name: 'Seconds left' });
const offset = () => Number(screen.getByTestId('approval-ring').getAttribute('stroke-dashoffset'));

describe('ApprovalPill', () => {
  it('shows the line and a ring that counts down from the countdown length', () => {
    const { advance } = pill(5);
    expect(screen.getByRole('group', { name: 'Confirm: Allow Run npm test for Fix the login' })).toBeTruthy();
    expect(ring().getAttribute('aria-valuemax')).toBe('5');
    expect(ring().getAttribute('aria-valuenow')).toBe('5');
    expect(offset()).toBe(0);
    advance(2_000);
    expect(ring().getAttribute('aria-valuenow')).toBe('3');
    const partly = offset();
    expect(partly).toBeGreaterThan(0);
    advance(3_000);
    expect(ring().getAttribute('aria-valuenow')).toBe('0');
    expect(offset()).toBeGreaterThan(partly);
    // At zero the pill only waits: main lets the step go ahead and ends the countdown.
    advance(5_000);
    expect(ring().getAttribute('aria-valuenow')).toBe('0');
  });

  it('shows a line of 120 characters in full: it wraps and is never cut', () => {
    const label = `Merge ${'Fix the login page '.repeat(6)}`.slice(0, 119) + '!';
    expect(label).toHaveLength(120);
    render(<ApprovalPill label={label} seconds={5} onCancel={vi.fn()} onNow={vi.fn()} />);
    const line = screen.getByText(label);
    expect(line.textContent).toBe(label);
    expect(line.className).not.toMatch(/truncate|line-clamp|nowrap|overflow-hidden/);
  });

  describe('with a command', () => {
    const command = `uptime # ${'a'.repeat(400)}\n  sudo rm -rf /srv/data`;
    const box = () => screen.getByRole('region', { name: 'All of what it asks for' });
    const show = (text: string) => {
      const [onCancel, onNow] = [vi.fn(), vi.fn()];
      render(<ApprovalPill label="Allow Run uptime # a… for Fix the login" command={text} seconds={5} onCancel={onCancel} onNow={onNow} />);
      return { onCancel, onNow };
    };

    it('shows all of it under the line, each line on a line of its own, in a box that scrolls', () => {
      show(command);
      expect(screen.getByText('Allow Run uptime # a… for Fix the login')).toBeTruthy();
      expect(box().textContent).toBe(command);
      expect(box().className).toMatch(/whitespace-pre-wrap/);
      expect(box().className).toMatch(/overflow-y-auto/);
      expect(box().className).toMatch(/max-h-/);
      expect(box().className).not.toMatch(/truncate|line-clamp|nowrap|overflow-hidden/);
      // Cancel, Now and the ring do not scroll away with it, and the keyboard reaches it.
      for (const el of [ring(), ...screen.getAllByRole('button')]) expect(box().contains(el)).toBe(false);
      expect(box().tabIndex).toBe(0);
    });

    it('writes hidden characters out', () => {
      show('echo a\u202Eb\rc');
      expect(box().textContent).toBe('echo a[U+202E]b[U+000D]c');
    });

    it('Cancel, Now and Esc, also from inside the box, work as without one', () => {
      const first = show(command);
      fireEvent.click(box());
      expect(first.onCancel).not.toHaveBeenCalled();
      fireEvent.keyDown(box(), { key: 'Escape' });
      expect(first.onCancel).toHaveBeenCalledTimes(1);
      cleanup();
      const second = show(command);
      fireEvent.click(screen.getByRole('button', { name: 'Now' }));
      expect(second.onNow).toHaveBeenCalledTimes(1);
      cleanup();
      const third = show(command);
      fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
      expect(third.onCancel).toHaveBeenCalledTimes(1);
    });
  });

  it('has no box without a command', () => {
    pill();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('Cancel cancels, once', () => {
    const { onCancel, onNow } = pill();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onNow).not.toHaveBeenCalled();
  });

  it('Now goes ahead', () => {
    const { onCancel, onNow } = pill();
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    expect(onNow).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('Esc cancels from anywhere, before any other Esc handler', () => {
    const other = vi.fn();
    document.addEventListener('keydown', other);
    const { onCancel } = pill();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', other);
  });

  it('Cancel and Now are real buttons reachable from the keyboard', () => {
    const { onNow } = pill();
    const now = screen.getByRole('button', { name: 'Now' });
    now.focus();
    expect(document.activeElement).toBe(now);
    expect(now.tagName).toBe('BUTTON');
    fireEvent.click(now);
    expect(onNow).toHaveBeenCalledTimes(1);
  });
});

describe('ApprovalPillHost', () => {
  function bridge() {
    let listener: ((e: OrchestratorEvent) => void) | undefined;
    const invoke = vi.fn(async () => ({ ok: true }));
    window.oide = {
      invoke,
      on: (event: string, fn: (e: OrchestratorEvent) => void) => {
        if (event === 'orchestrator.event') listener = fn;
        return () => undefined;
      },
      platform: 'win32',
    } as unknown as OideBridge;
    render(<ApprovalPillHost />);
    return { invoke, push: (e: OrchestratorEvent) => act(() => listener?.(e)) };
  }

  it('shows the countdown main asks for, answers it by id, and goes away when it ends', () => {
    const { invoke, push } = bridge();
    expect(screen.queryByRole('group')).toBeNull();
    push({ kind: 'confirm', id: 'confirm-1', for: 'permission', label: 'Allow Run npm test for Fix the login', seconds: 5 });
    expect(screen.getByRole('group', { name: /Allow Run npm test/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    expect(invoke).toHaveBeenCalledWith('orchestrator.confirmAnswer', { id: 'confirm-1', action: 'now' });
    expect(screen.queryByRole('group')).toBeNull();

    push({ kind: 'confirm', id: 'confirm-2', for: 'command', label: 'Delete Landing page', seconds: 3 });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(invoke).toHaveBeenLastCalledWith('orchestrator.confirmAnswer', { id: 'confirm-2', action: 'cancel' });

    push({ kind: 'confirm', id: 'confirm-3', for: 'command', label: 'Merge Fix login into main', seconds: 3 });
    push({ kind: 'confirm-ended', id: 'confirm-3', outcome: 'allowed' });
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('shows the command main sent with it', () => {
    const { push } = bridge();
    push({ kind: 'confirm', id: 'confirm-1', for: 'permission', label: 'Allow Run a b for Fix the login', command: 'a\nb', seconds: 5 });
    expect(screen.getByRole('region', { name: 'All of what it asks for' }).textContent).toBe('a\nb');
  });

  it('goes when the store takes away a countdown whose end was missed, and only then', () => {
    const { push } = bridge();
    act(() => useOrchestrator.setState({ confirms: ['confirm-1'] }));
    push({ kind: 'confirm', id: 'confirm-1', for: 'command', label: 'Merge Fix login into main', seconds: 3 });
    act(() => useOrchestrator.setState({ confirms: ['confirm-1', 'confirm-2'] }));
    expect(screen.getByRole('group', { name: /Merge Fix login into main/ })).toBeTruthy();
    act(() => useOrchestrator.setState({ confirms: ['confirm-2'] }));
    expect(screen.queryByRole('group')).toBeNull();
    act(() => useOrchestrator.setState({ confirms: [] }));
  });
});

describe('ApprovalPill by touch', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([true, false])('names Esc only where there are keys (touch: %s)', (touch) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: touch && query === TOUCH_QUERY, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const { onCancel } = pill();
    const cancel = screen.getByRole('button', { name: /Cancel/ });
    expect(cancel.textContent).toBe(touch ? 'Cancel' : 'CancelEsc');
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('on a phone it stands in the column of lines, whatever the panel does, with buttons of 44px', () => {
    for (const panel of ['closed', 'open'] as const) {
      act(() => useOrchestrator.setState({ panel }));
      pill();
      // `static`: the place beside the desktop's panel (`right`) does not count.
      expect(screen.getByRole('group').className).toMatch(/phone:static phone:w-full phone:max-w-none/);
      for (const b of screen.getAllByRole('button')) expect(b.className).toContain('phone:min-h-11');
      cleanup();
    }
    act(() => useOrchestrator.setState({ panel: 'closed' }));
  });
});
