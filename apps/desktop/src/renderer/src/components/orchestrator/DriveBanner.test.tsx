// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_command: string, _input?: unknown) => ({ ok: true }));
vi.mock('../../lib/bridge', () => ({
  oide: { invoke: (command: string, input?: unknown) => invoke(command, input), on: () => () => {} },
  ipcErrorMessage: (e: unknown) => String(e),
}));

const { DriveBanner } = await import('./DriveBanner');
const { useOrchestrator } = await import('../../stores/orchestrator');
const { pulseHighlight } = await import('../../lib/drive');

/** jsdom's events are not trusted; in the window only the person's own input is. */
const trusted = () => true;

beforeEach(() => {
  invoke.mockClear();
  useOrchestrator.setState({ drive: 'off', status: { state: 'working', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } } });
});
afterEach(() => cleanup());

function mount() {
  render(
    <div>
      <button type="button">A screen button</button>
      <div data-orchestrator-ui="">
        <button type="button">Orchestrator panel</button>
      </div>
      <DriveBanner trusted={trusted} />
    </div>,
  );
}

const drive = (state: 'off' | 'driving' | 'paused') => act(() => useOrchestrator.getState().apply({ kind: 'drive', state }));

describe('drive mode in the window', () => {
  it('shows "The orchestrator is driving · Stop" only while it drives', () => {
    mount();
    expect(screen.queryByTestId('drive-banner')).toBeNull();
    drive('driving');
    expect(screen.getByRole('status').textContent).toContain('The orchestrator is driving');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    drive('off');
    expect(screen.queryByTestId('drive-banner')).toBeNull();
  });

  it("the person's click, key or scroll takes the window; the orchestrator's own UI does not", async () => {
    mount();
    drive('driving');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Orchestrator panel' }));
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'A screen button' }));
    expect(invoke).toHaveBeenCalledWith('orchestrator.drive', { action: 'pause' });
    expect(useOrchestrator.getState().drive).toBe('paused');
    expect(screen.getByRole('status').textContent).toContain('You have the window. It goes on in the background.');
    // Once it is theirs, more input sends nothing more.
    fireEvent.wheel(document.body);
    fireEvent.keyDown(document.body, { key: 'a' });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("web mode's folder and file dialogs do not take the window, as a native picker does not, Esc in them included", () => {
    render(
      <div>
        <div data-server-dialog="">
          <button type="button">Select this folder</button>
        </div>
        <DriveBanner trusted={trusted} />
      </div>,
    );
    drive('driving');
    const pick = screen.getByRole('button', { name: 'Select this folder' });
    fireEvent.pointerDown(pick);
    fireEvent.wheel(pick);
    fireEvent.keyDown(pick, { key: 'Enter' });
    fireEvent.keyDown(pick, { key: 'Escape' });
    fireEvent.keyDown(pick, { key: 'Escape' });
    expect(invoke).not.toHaveBeenCalled();
    expect(useOrchestrator.getState().drive).toBe('driving');
  });

  it('a scroll or a key press takes it too', () => {
    mount();
    drive('driving');
    fireEvent.wheel(document.body);
    expect(invoke).toHaveBeenLastCalledWith('orchestrator.drive', { action: 'pause' });
    drive('driving');
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('Show me again hands the window back; Esc twice stops the drive', () => {
    mount();
    drive('paused');
    fireEvent.click(screen.getByRole('button', { name: 'Show me again' }));
    expect(invoke).toHaveBeenLastCalledWith('orchestrator.drive', { action: 'resume' });
    drive('driving');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(invoke).toHaveBeenLastCalledWith('orchestrator.drive', { action: 'pause' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(invoke).toHaveBeenLastCalledWith('orchestrator.drive', { action: 'stop' });
  });

  it('untrusted events (the router, a highlight) never take the window', () => {
    render(<DriveBanner />);
    drive('driving');
    fireEvent.pointerDown(document.body);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('the button shows driving, then working in the background while the person has the window', () => {
    drive('driving');
    expect(useOrchestrator.getState().drove).toBe(true);
    drive('paused');
    const { status, voice, confirms, drove, drive: d } = useOrchestrator.getState();
    expect(d).toBe('paused');
    return import('../../stores/orchestrator').then(({ orchestratorLook }) => expect(orchestratorLook({ status, voice, confirms, drove, drive: d })).toBe('thinking'));
  });
});

describe('the highlight', () => {
  it('stops at once when the person takes the window: a card drawn later is neither pulsed nor scrolled to', async () => {
    vi.useFakeTimers();
    try {
      useOrchestrator.getState().apply({ kind: 'drive', state: 'driving' });
      const list = document.body.appendChild(document.createElement('ul'));
      list.innerHTML = '<li data-card-id="c_3">On screen</li>';
      useOrchestrator.getState().apply({ kind: 'highlight', highlight: { kind: 'card', cardId: 'c_3' }, ms: 1000 });
      useOrchestrator.getState().apply({ kind: 'highlight', highlight: { kind: 'card', cardId: 'c_4' }, ms: 1000 });
      const shown = list.querySelector('[data-card-id="c_3"]')!;
      expect(shown.hasAttribute('data-drive-pulse')).toBe(true);
      useOrchestrator.getState().apply({ kind: 'drive', state: 'paused' });
      const late = list.appendChild(document.createElement('li'));
      late.setAttribute('data-card-id', 'c_4');
      late.scrollIntoView = vi.fn();
      vi.advanceTimersByTime(200);
      expect(shown.hasAttribute('data-drive-pulse')).toBe(false);
      expect(late.hasAttribute('data-drive-pulse')).toBe(false);
      expect(late.scrollIntoView).not.toHaveBeenCalled();
      list.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pulses the card that changed, then lets it go', async () => {
    vi.useFakeTimers();
    try {
      render(
        <ul>
          <li data-card-id="c_1">Fix header</li>
        </ul>,
      );
      const found = pulseHighlight({ kind: 'card', cardId: 'c_1' }, 500);
      await expect(found).resolves.toBe(true);
      const card = document.querySelector('[data-card-id="c_1"]')!;
      expect(card.hasAttribute('data-drive-pulse')).toBe(true);
      vi.advanceTimersByTime(500);
      expect(card.hasAttribute('data-drive-pulse')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a highlight event from main pulses the card on screen', async () => {
    render(
      <ul>
        <li data-card-id="c_2">Fix footer</li>
      </ul>,
    );
    useOrchestrator.getState().apply({ kind: 'highlight', highlight: { kind: 'card', cardId: 'c_2' }, ms: 200 });
    expect(document.querySelector('[data-card-id="c_2"]')!.hasAttribute('data-drive-pulse')).toBe(true);
  });
});
