// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings, type OideBridge, type TipId } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { settings as fxSettings } from '../lib/mock/fixtures';
import { useSettings } from '../stores/settings';
import { resetTips, TIP_GAP_MS, useTips } from '../stores/tips';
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
  resetTips();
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

  it('shows once more after Show tips again clears tipsSeen, even when closed in this window', async () => {
    render(<Harness id="commandbar.intro" />);
    await advance(TIP_DELAY_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(useSettings.getState().settings?.ui.tipsSeen).toEqual(['commandbar.intro']);
    await advance(TIP_GAP_MS + TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();

    // Settings › Appearance › Show tips again.
    act(() => withSeen([]));
    await advance(TIP_GAP_MS + TIP_DELAY_MS);
    expect(screen.getByRole('dialog', { name: 'Title commandbar.intro' })).toBeTruthy();
    expect(useSettings.getState().settings?.ui.tipsSeen).toEqual(['commandbar.intro']);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    // Once: it does not come back again.
    await advance(TIP_GAP_MS + TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('after Show tips again, cleared tips still show one at a time', async () => {
    withSeen(['settings.intro', 'spawn.minimized']);
    render(
      <>
        <Harness id="settings.intro" />
        <Harness id="spawn.minimized" />
      </>,
    );
    await advance(TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => withSeen([]));
    await advance(TIP_DELAY_MS);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await advance(TIP_GAP_MS);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('a tip on screen when Show tips again clears tipsSeen is saved again (this showing counts)', async () => {
    render(<Harness id="status.usage" />);
    await advance(TIP_DELAY_MS);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(useSettings.getState().settings?.ui.tipsSeen).toEqual(['status.usage']);
    await act(async () => {
      withSeen([]);
    });
    expect(useSettings.getState().settings?.ui.tipsSeen).toEqual(['status.usage']);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('waits until its window has focus (several windows: the focused one shows it)', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    render(<Harness />);
    await advance(TIP_DELAY_MS + TIP_MODAL_RETRY_MS * 3);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tipSaved('spawn.minimized')).toBe(false);
    focus.mockReturnValue(true);
    await advance(TIP_MODAL_RETRY_MS);
    expect(screen.getByRole('dialog')).toBeTruthy();
    focus.mockRestore();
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
    resetTips();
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
    // A short pause between tips, so a few due at once never feel like a guided tour.
    expect(screen.queryByRole('dialog')).toBeNull();
    await advance(TIP_GAP_MS);
    expect(screen.getByRole('dialog', { name: 'Title spawn.minimized' })).toBeTruthy();
  });

  it('shows a tip mounted many times (one per tile) once, on the first copy', async () => {
    function Copies() {
      const a = useRef<HTMLButtonElement>(null);
      const b = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={a} type="button">
            Tile A
          </button>
          <button ref={b} type="button">
            Tile B
          </button>
          <OnceTip id="wall.review" anchorRef={a} title="Review A">
            Body
          </OnceTip>
          <OnceTip id="wall.review" anchorRef={b} title="Review B">
            Body
          </OnceTip>
        </>
      );
    }
    render(<Copies />);
    await advance(TIP_DELAY_MS);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Review A' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await advance(TIP_GAP_MS + TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useTips.getState()).toMatchObject({ active: null, waiting: [] });
  });

  it('hands the turn to another copy when the first leaves before it showed', async () => {
    function Copies({ first }: { first: boolean }) {
      const a = useRef<HTMLButtonElement>(null);
      const b = useRef<HTMLButtonElement>(null);
      return (
        <>
          <OnceTip id="settings.intro" anchorRef={a} title="Other tip">
            Body
          </OnceTip>
          <button ref={a} type="button">
            Other
          </button>
          <button ref={b} type="button">
            Tile B
          </button>
          {first && (
            <OnceTip id="wall.review" anchorRef={b} title="Review A">
              Body
            </OnceTip>
          )}
          <OnceTip id="wall.review" anchorRef={b} title="Review B">
            Body
          </OnceTip>
        </>
      );
    }
    const view = render(<Copies first />);
    await advance(TIP_DELAY_MS);
    // Both copies of wall.review wait behind the other tip; then the first copy goes away.
    view.rerender(<Copies first={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await advance(TIP_GAP_MS);
    expect(screen.getByRole('dialog', { name: 'Review B' })).toBeTruthy();
  });

  it('waits until its anchor is in the page and displayed', async () => {
    function Late({ shown }: { shown: boolean }) {
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <>
          <div style={{ display: shown ? 'block' : 'none' }}>
            <button ref={ref} type="button">
              Anchor
            </button>
          </div>
          <OnceTip id="wall.context" anchorRef={ref} title="Late tip">
            Body
          </OnceTip>
        </>
      );
    }
    const view = render(<Late shown={false} />);
    await advance(TIP_DELAY_MS + TIP_MODAL_RETRY_MS * 3);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tipSaved('wall.context')).toBe(false);
    view.rerender(<Late shown />);
    await advance(TIP_MODAL_RETRY_MS);
    expect(screen.getByRole('dialog', { name: 'Late tip' })).toBeTruthy();
  });

  it('closes when its anchor stops being displayed while it shows (a narrow status bar hides it)', async () => {
    function Hiding({ shown }: { shown: boolean }) {
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <>
          <div style={{ display: shown ? 'block' : 'none' }}>
            <button ref={ref} type="button">
              Anchor
            </button>
          </div>
          <OnceTip id="status.usage" anchorRef={ref} title="Hiding tip">
            Body
          </OnceTip>
        </>
      );
    }
    const view = render(<Hiding shown />);
    await advance(TIP_DELAY_MS);
    expect(screen.getByRole('dialog', { name: 'Hiding tip' })).toBeTruthy();
    // A resize that keeps the anchor on screen leaves the tip open.
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(screen.getByRole('dialog', { name: 'Hiding tip' })).toBeTruthy();
    view.rerender(<Hiding shown={false} />);
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(screen.queryByRole('dialog', { name: 'Hiding tip' })).toBeNull();
    // It does not come back in this window when the anchor shows again.
    view.rerender(<Hiding shown />);
    await advance(TIP_DELAY_MS * 3);
    expect(screen.queryByRole('dialog', { name: 'Hiding tip' })).toBeNull();
  });

  it('an inDialog tip shows over the dialog that holds its anchor, and waits for a dialog on top of it', async () => {
    function InDialog({ nested }: { nested: boolean }) {
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <>
          <div aria-modal="true">
            <button ref={ref} type="button">
              Minimize
            </button>
          </div>
          {nested && <div aria-modal="true">Leave without spawning?</div>}
          <OnceTip id="spawn.minimize" anchorRef={ref} inDialog title="In the dialog">
            Body
          </OnceTip>
        </>
      );
    }
    const view = render(<InDialog nested />);
    await advance(TIP_DELAY_MS + TIP_MODAL_RETRY_MS * 3);
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(<InDialog nested={false} />);
    await advance(TIP_MODAL_RETRY_MS);
    const tip = screen.getByRole('dialog', { name: 'In the dialog' });
    expect(tip.className).toContain('z-[60]');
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

  it('waits while its anchor is scrolled out of the window', async () => {
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, window.innerHeight + 50, 100, 44));
    render(<Harness />);
    await advance(TIP_DELAY_MS + TIP_MODAL_RETRY_MS);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tipSaved('spawn.minimized')).toBe(false);
    box.mockReturnValue(new DOMRect(0, 50, 100, 44));
    await advance(TIP_MODAL_RETRY_MS);
    expect(screen.getByRole('dialog')).toBeTruthy();
    box.mockRestore();
  });
});

describe('by touch', () => {
  function Tip({ byTouch }: { byTouch?: string | null }) {
    const ref = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={ref} type="button" />
        <OnceTip id="status.usage" anchorRef={ref} title="Usage" {...(byTouch === undefined ? {} : { byTouch })}>
          Click it.
        </OnceTip>
      </>
    );
  }
  const pointer = (coarse: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q === '(pointer: coarse)', addEventListener: () => undefined, removeEventListener: () => undefined }));
  afterEach(() => vi.unstubAllGlobals());

  it('says its touch text by touch and its own text with a mouse', async () => {
    pointer(true);
    render(<Tip byTouch="Tap it." />);
    await advance(TIP_DELAY_MS);
    expect(screen.getByRole('dialog').textContent).toContain('Tap it.');
    expect(screen.getByRole('dialog').textContent).not.toContain('Click it.');
    cleanup();
    resetTips();
    withSeen([]);
    pointer(false);
    render(<Tip byTouch="Tap it." />);
    await advance(TIP_DELAY_MS);
    expect(screen.getByRole('dialog').textContent).toContain('Click it.');
  });

  it('a tip about keys only (`byTouch={null}`) never shows, and is not used up', async () => {
    pointer(true);
    render(<Tip byTouch={null} />);
    await advance(TIP_DELAY_MS * 5);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tipSaved('status.usage')).toBe(false);
  });
});
