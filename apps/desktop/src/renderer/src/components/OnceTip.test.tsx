// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings, type OideBridge, type TipId } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { settings as fxSettings } from '../lib/mock/fixtures';
import { useSettings } from '../stores/settings';
import { useTips } from '../stores/tips';
import { OnceTip, TIP_DELAY_MS, TIP_MODAL_RETRY_MS } from './OnceTip';

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command !== 'settings.update') return null;
  const patch = (input as { patch: { ui: { tipsSeen: string[] } } }).patch;
  const cur = useSettings.getState().settings!;
  return { ...cur, ui: { ...cur.ui, ...patch.ui } };
});
installFallbackBridge({
  invoke: invoke as unknown as OideBridge['invoke'],
  on: () => () => {},
  platform: 'win32',
});

function withSeen(seen: string[]) {
  useSettings.setState({
    settings: Settings.parse({ ...structuredClone(fxSettings), ui: { ...fxSettings.ui, tipsSeen: seen } }),
  });
}

function Harness({ id = 'spawn.minimized', initial = true }: { id?: TipId; initial?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [when, setWhen] = useState(initial);
  return (
    <>
      <button ref={ref} type="button" onClick={() => undefined}>
        Anchor {id}
      </button>
      <button type="button" onClick={() => setWhen((w) => !w)}>
        Toggle {id}
      </button>
      <OnceTip id={id} anchorRef={ref} when={when} title={`Title ${id}`}>
        Body {id}
      </OnceTip>
    </>
  );
}

const tipSaved = (id: string) =>
  invoke.mock.calls.some(
    ([c, i]) =>
      c === 'settings.update' &&
      (i as { patch: { ui: { tipsSeen: string[] } } }).patch.ui.tipsSeen.includes(id),
  );

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockClear();
  useTips.setState({ active: null, waiting: [] });
  withSeen([]);
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
};

describe('OnceTip', () => {
  it('appears after the delay, is remembered at once, and closes with Got it', async () => {
    render(<Harness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await advance(TIP_DELAY_MS);
    const tip = screen.getByRole('dialog', { name: 'Title spawn.minimized' });
    expect(tip.textContent).toContain('Body spawn.minimized');
    expect(tipSaved('spawn.minimized')).toBe(true);
    // Saving makes it "seen": it stays on screen until closed.
    expect(useSettings.getState().settings?.ui.tipsSeen).toEqual(['spawn.minimized']);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useTips.getState().active).toBeNull();
  });

  it('never appears when already seen', async () => {
    withSeen(['spawn.minimized']);
    render(<Harness />);
    await advance(TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('waits for settings to load', async () => {
    useSettings.setState({ settings: null });
    render(<Harness />);
    await advance(TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on the × and on Esc', async () => {
    render(<Harness />);
    await advance(TIP_DELAY_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Close tip' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    useTips.setState({ active: null, waiting: [] });
    render(<Harness id="settings.intro" />);
    await advance(TIP_DELAY_MS);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close tip' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes when the anchor is clicked (the user did what it teaches)', async () => {
    render(<Harness />);
    await advance(TIP_DELAY_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Anchor spawn.minimized' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes when the moment passes and does not come back in this window', async () => {
    // Saving fails: the tip still shows only once in this window.
    invoke.mockRejectedValueOnce(new Error('no settings service'));
    render(<Harness />);
    await advance(TIP_DELAY_MS);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle spawn.minimized' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle spawn.minimized' }));
    await advance(TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not show while it is not due', async () => {
    render(<Harness initial={false} />);
    await advance(TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle spawn.minimized' }));
    await advance(TIP_DELAY_MS);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows one tip at a time; the next waits its turn', async () => {
    render(
      <>
        <Harness id="settings.intro" />
        <Harness id="spawn.minimized" />
      </>,
    );
    await advance(TIP_DELAY_MS);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Title settings.intro' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.getByRole('dialog', { name: 'Title spawn.minimized' })).toBeTruthy();
  });

  it('waits while a modal dialog is open', async () => {
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    render(<Harness />);
    await advance(TIP_DELAY_MS + TIP_MODAL_RETRY_MS * 3);
    expect(screen.queryByRole('dialog')).toBeNull();
    modal.remove();
    await advance(TIP_MODAL_RETRY_MS);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
