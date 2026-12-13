// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OideBridge, VideoExportState } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useRouter } from '../../../stores/router';
import { lastAttemptFailed, takeLine, takesStayText, videoOptionsLine, VideoTakes } from './VideoTakes';

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'artifacts.revealExport') return { ok: true };
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const NOW = Date.now();
const AGENT = 'agt-0f6d3c1e-1111-4222-8333-444455556666';

function state(over: Partial<VideoExportState> = {}): VideoExportState {
  return {
    artifactId: 'art-site',
    artifactTitle: 'Site',
    options: { goal: 'Show the sign-up flow', durationSec: 30, voice: { id: 'af_heart', speed: 1 }, aspect: '16:9' },
    picked: '/videos',
    folder: '/videos/Site video',
    takes: [
      { n: 1, path: '/videos/Site video/take-1', at: NOW - 3_600_000, note: 'First cut' },
      { n: 2, path: '/videos/Site video/take-2', at: NOW - 120_000, note: 'Tighter intro' },
    ],
    ...over,
  };
}

beforeEach(() => {
  invoke.mockClear();
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
});
afterEach(cleanup);

describe('VideoTakes', () => {
  it('with two takes: take 2 with its note and Show in folder, take 1 behind the disclosure', async () => {
    render(<VideoTakes agent={{ id: AGENT, videoExport: state() }} />);
    const takes = screen.getByRole('region', { name: 'Video takes' });
    expect(within(takes).getByTestId('video-latest-take').textContent).toBe('Take 2 · 2 min ago · Tighter intro');
    expect(within(takes).getByText('30 s · 16:9 · Heart voice')).toBeTruthy();
    const earlier = within(takes).getByText('1 earlier take');
    expect(earlier.tagName).toBe('SUMMARY');
    const list = within(takes).getByRole('list', { name: 'Earlier takes', hidden: true });
    expect(within(list).getByText('Take 1 · 1 h ago · First cut')).toBeTruthy();
    expect(within(list).queryByText(/Take 2/)).toBeNull();

    await act(async () => {
      fireEvent.click(within(takes).getByRole('button', { name: 'Show take 2 in folder' }));
    });
    expect(invoke).toHaveBeenCalledWith('artifacts.revealExport', { path: '/videos/Site video/take-2' });
    fireEvent.click(earlier);
    await act(async () => {
      fireEvent.click(within(list).getByRole('button', { name: 'Show take 1 in folder', hidden: true }));
    });
    expect(invoke).toHaveBeenLastCalledWith('artifacts.revealExport', { path: '/videos/Site video/take-1' });
  });

  it('Play opens the take large in a dialog with its <video>, for the latest take and an earlier one', () => {
    window.oide = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
    try {
      render(<VideoTakes agent={{ id: AGENT, videoExport: state() }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Play take 2' }));
      let dialog = screen.getByRole('dialog', { name: 'Take 2' });
      let video = within(dialog).getByLabelText('Take 2') as HTMLVideoElement;
      expect(video.tagName).toBe('VIDEO');
      expect(video.getAttribute('src')).toBe(`oide-video://${AGENT}/take-2.mp4`);
      expect(within(dialog).getByText('Take 2 · 2 min ago · Tighter intro')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
      expect(screen.queryByRole('dialog')).toBeNull();

      fireEvent.click(screen.getByText('1 earlier take'));
      fireEvent.click(screen.getByRole('button', { name: 'Play take 1', hidden: true }));
      dialog = screen.getByRole('dialog', { name: 'Take 1' });
      video = within(dialog).getByLabelText('Take 1') as HTMLVideoElement;
      expect(video.getAttribute('src')).toBe(`oide-video://${AGENT}/take-1.mp4`);
    } finally {
      delete window.oide;
    }
  });

  it('Play without the oide-video scheme (web mode, no bridge) says where the take was saved', () => {
    render(<VideoTakes agent={{ id: AGENT, videoExport: state() }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play take 2' }));
    const dialog = screen.getByRole('dialog', { name: 'Take 2' });
    expect(within(dialog).getByRole('note').textContent).toBe('This take is no longer in /videos/Site video.');
  });

  it("links the design's title to the design", () => {
    render(<VideoTakes agent={{ id: AGENT, videoExport: state() }} />);
    const link = screen.getByRole('link', { name: 'Open design Site' });
    expect(link.textContent).toBe('Site');
    fireEvent.click(link);
    expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'art-site', open: true } });
  });

  it('with lastFailure after the latest take: shows the reason in the error colour', () => {
    render(<VideoTakes agent={{ id: AGENT, videoExport: state({ lastFailure: { reason: 'The voice helper failed: kokoro-js is not installed.', at: NOW - 1_000 } }) }} />);
    const note = screen.getByRole('note', { name: 'Last attempt failed' });
    expect(note.textContent).toBe('The voice helper failed: kokoro-js is not installed.');
    expect(note.className).toContain('text-bad');
  });

  it('with a failure and no take yet: the reason and "No take yet"', () => {
    render(<VideoTakes agent={{ id: AGENT, videoExport: state({ takes: [], lastFailure: { reason: 'Remotion could not find Chrome.', at: NOW } }) }} />);
    expect(screen.getByText('No take yet.')).toBeTruthy();
    expect(screen.getByRole('note', { name: 'Last attempt failed' }).textContent).toBe('Remotion could not find Chrome.');
    expect(screen.queryByText(/earlier take/)).toBeNull();
  });

  it('a failure before a later good take is not shown', () => {
    render(<VideoTakes agent={{ id: AGENT, videoExport: state({ lastFailure: { reason: 'Old failure', at: NOW - 1_800_000 } }) }} />);
    expect(screen.queryByText('Old failure')).toBeNull();
  });

  it('renders nothing without a video export state', () => {
    const { container } = render(<VideoTakes agent={{ id: AGENT }} />);
    expect(container.textContent).toBe('');
  });
});

describe('video take helpers', () => {
  it('options line: length, frame shape and voice (with its speed when not normal), or no voice', () => {
    expect(videoOptionsLine(state().options)).toBe('30 s · 16:9 · Heart voice');
    expect(videoOptionsLine({ ...state().options, voice: { id: 'bm_george', speed: 1.1 }, aspect: '9:16', durationSec: 90 })).toBe('90 s · 9:16 · George voice at 1.1×');
    expect(videoOptionsLine({ ...state().options, voice: null })).toBe('30 s · 16:9 · no voice');
  });

  it('take line, last attempt and the Archive confirmation text', () => {
    expect(takeLine({ n: 3, path: '/x', at: NOW - 120_000, note: 'Warmer voice' }, NOW)).toBe('Take 3 · 2 min ago · Warmer voice');
    expect(takeLine({ n: 1, path: '/x', at: NOW }, NOW)).toBe('Take 1 · just now');
    expect(lastAttemptFailed(state())).toBe(false);
    expect(lastAttemptFailed(state({ lastFailure: { reason: 'r', at: NOW } }))).toBe(true);
    expect(takesStayText(state())).toBe('Your takes stay in /videos/Site video.');
    expect(takesStayText(state({ folder: undefined }))).toBe('Your takes stay in /videos.');
    expect(takesStayText(undefined)).toBe('Your takes stay in the folder you picked.');
  });
});
