// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, type OideBridge } from '@oide/protocol';
import * as fixtures from '../../../lib/mock/fixtures';
import { useAgents } from '../../../stores/agents';
import { useArchive } from '../../../stores/archive';
import { useSettings } from '../../../stores/settings';
import { useVideoComments } from '../videoComments';
import { TakePlayer } from './TakePlayer';

const AGENT = 'agt-0f6d3c1e-1111-4222-8333-444455556666';
const NOW = Date.now();
const JPEG = '/9j/4AAQSkZJRg==';

let sendFails = false;
const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'telemetry.track') return { ok: true };
  if (command === 'agents.send') {
    if (sendFails) throw new Error('[conflict] The agent is gone');
    return { ok: true };
  }
  throw new Error(`[not_implemented] ${command}`);
});

const agent = (status: AgentSummary['status'] = 'ready-for-review') =>
  AgentSummary.parse({
    id: AGENT,
    projectId: 'docs-site',
    title: 'Video of Site',
    status,
    mode: 'auto',
    model: 'claude-opus-5-5',
    workIn: 'artifact-folder',
    artifactId: 'art-site',
    purpose: 'video-export',
    createdAt: NOW - 3_600_000,
    updatedAt: NOW,
    videoExport: {
      artifactId: 'art-site',
      artifactTitle: 'Site',
      options: { goal: 'Show the sign-up flow', durationSec: 30, voice: null, aspect: '16:9' },
      picked: '/videos',
      folder: '/videos/Site video',
      takes: [{ n: 2, path: '/videos/Site video/take-2', at: NOW - 120_000, note: 'Shorter intro' }],
    },
  });

const drawImage = vi.fn();

/** Make the jsdom `<video>` behave like a loaded 30 s, 1920×1080 take playing at `at` seconds. */
function loaded(at: number) {
  const v = screen.getByLabelText('Take 2') as HTMLVideoElement;
  let t = at;
  let paused = false;
  const pause = vi.fn(() => {
    paused = true;
  });
  const seeks: number[] = [];
  Object.defineProperties(v, {
    duration: { configurable: true, get: () => 30 },
    videoWidth: { configurable: true, get: () => 1920 },
    videoHeight: { configurable: true, get: () => 1080 },
    paused: { configurable: true, get: () => paused },
    currentTime: {
      configurable: true,
      get: () => t,
      set: (x: number) => {
        t = x;
        seeks.push(x);
      },
    },
  });
  v.pause = pause;
  fireEvent.loadedMetadata(v);
  return { v, pause, seeks, at: (x: number) => (t = x) };
}

function save(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: /what is wrong, or what do you want to ask/ }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

const tracked = () => invoke.mock.calls.filter(([c]) => c === 'telemetry.track').map(([, i]) => i);

beforeEach(() => {
  invoke.mockClear();
  drawImage.mockClear();
  sendFails = false;
  window.oide = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
  useAgents.setState({ byId: { [AGENT]: agent() } });
  useArchive.setState({ byId: {} });
  useVideoComments.getState().reset();
  useSettings.setState({ settings: { ...fixtures.settings, privacy: { ...fixtures.settings.privacy, usageAnalytics: true } } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { drawImage } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:image/jpeg;base64,${JPEG}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.oide;
});

describe('comments on a take (Focus)', () => {
  it('Comment here pauses the take, grabs its frame (≤ 1280 px wide) and opens the editor at the moment; Save adds a marker and a row', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const { v, pause } = loaded(6.4);
    expect(v.getAttribute('crossorigin')).toBe('anonymous');
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(v, 0, 0, 1280, 720);
    const editor = screen.getByRole('group', { name: 'Comment at 0:06' });
    expect((within(editor).getByRole('img', { name: 'Frame at 0:06' }) as HTMLImageElement).src).toBe(`data:image/jpeg;base64,${JPEG}`);
    expect(document.activeElement?.tagName).toBe('TEXTAREA');

    save('The logo is clipped on the left.');
    expect(screen.queryByRole('group', { name: 'Comment at 0:06' })).toBeNull();
    const timeline = screen.getByRole('group', { name: 'Comments on take 2 timeline' });
    const marker = within(timeline).getByRole('button', { name: 'Go to comment 1 at 0:06' });
    expect(parseFloat(marker.style.left)).toBeCloseTo((6.4 / 30) * 100, 3);
    const list = screen.getByRole('region', { name: 'Your comments on take 2' });
    const row = within(list).getAllByRole('listitem')[0]!;
    expect(row.textContent).toContain('0:06');
    expect(row.textContent).toContain('The logo is clipped on the left.');
    expect(within(row).getByRole('img', { name: 'Frame at 0:06' })).toBeTruthy();
    expect(useVideoComments.getState().byAgent[AGENT]).toEqual([
      expect.objectContaining({ take: 2, atSec: 6.4, body: 'The logo is clipped on the left.', frame: { kind: 'image', mediaType: 'image/jpeg', dataBase64: JPEG, name: 'take-2-0-06.jpg' } }),
    ]);
  });

  it('opens the editor on C while the player has focus, not while typing; Esc cancels', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const { v, pause } = loaded(21);
    fireEvent.keyDown(v, { key: 'c', ctrlKey: true });
    expect(screen.queryByRole('group', { name: 'Comment at 0:21' })).toBeNull();
    fireEvent.keyDown(v, { key: 'c' });
    expect(pause).toHaveBeenCalled();
    const editor = screen.getByRole('group', { name: 'Comment at 0:21' });
    fireEvent.keyDown(within(editor).getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Comment at 0:21' })).toBeNull();
  });

  it('a marker and the time in a row seek the take there; Edit and Delete change the list', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(21);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Why is the pricing page not shown?');
    p.at(6);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Logo clipped.');
    // Kept in time order: 0:06 first.
    expect(within(screen.getByRole('group', { name: 'Comments on take 2 timeline' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Go to comment 1 at 0:06', 'Go to comment 2 at 0:21']);
    fireEvent.click(screen.getByRole('button', { name: 'Go to comment 2 at 0:21' }));
    expect(p.seeks).toEqual([21]);
    fireEvent.click(screen.getByRole('button', { name: 'Go to 0:06' }));
    expect(p.seeks).toEqual([21, 6]);

    fireEvent.click(screen.getByRole('button', { name: 'Edit comment at 0:06' }));
    fireEvent.change(screen.getByRole('textbox', { name: /what is wrong/ }), { target: { value: 'Logo clipped on the left.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Logo clipped on the left.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete comment at 0:21' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('Send to agent sends one message with the text and N frames, clears the list and reports a bucket only', async () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(6);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('The logo is clipped on the left.');
    p.at(21);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Why is the pricing page not shown?');
    fireEvent.change(screen.getByRole('textbox', { name: 'Overall note (optional)' }), { target: { value: 'Keep it short.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    });
    const sent = invoke.mock.calls.filter(([c]) => c === 'agents.send').map(([, i]) => i);
    const frame = (name: string) => ({ kind: 'image', mediaType: 'image/jpeg', dataBase64: JPEG, name });
    expect(sent).toEqual([
      {
        agentId: AGENT,
        message: {
          kind: 'text',
          text: 'Comments on take 2:\n1. At 0:06: The logo is clipped on the left. [frame 1]\n2. At 0:21: Why is the pricing page not shown? [frame 2]\n\nKeep it short.',
          attachments: [frame('take-2-0-06.jpg'), frame('take-2-0-21.jpg')],
        },
      },
    ]);
    expect(screen.queryByRole('region', { name: 'Your comments on take 2' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Comments on take 2 timeline' })).toBeNull();
    expect(useVideoComments.getState().byAgent[AGENT]).toBeUndefined();
    expect(useVideoComments.getState().notes[AGENT]).toBeUndefined();
    expect(tracked()).toEqual([{ type: 'event', name: 'artifact_video_comments_sent', props: { comments: '2-5', withFrames: true, withScenes: false } }]);
  });

  it('a failed send keeps the comments', async () => {
    sendFails = true;
    render(<TakePlayer agentId={AGENT} n={2} />);
    loaded(3);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Brighter.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.send', expect.anything());
    expect(screen.getByText('Brighter.')).toBeTruthy();
    expect(useVideoComments.getState().byAgent[AGENT]).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Send to agent' }) as HTMLButtonElement).disabled).toBe(false);
    expect(tracked()).toEqual([]);
  });

  it('a comment saved (or a note changed) while the send is in flight stays: only what went out is removed', async () => {
    let finish: () => void = () => {};
    invoke.mockImplementationOnce(
      (command: string) =>
        new Promise((resolve) => {
          expect(command).toBe('agents.send');
          finish = () => resolve({ ok: true });
        }),
    );
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(3);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Brighter.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Overall note (optional)' }), { target: { value: 'Short.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy();
    p.at(9);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Written while sending.');
    await act(async () => finish());
    expect(useVideoComments.getState().byAgent[AGENT]?.map((c) => c.body)).toEqual(['Written while sending.']);
    expect(useVideoComments.getState().notes[AGENT]).toBeUndefined();
    expect(screen.getByText('Written while sending.')).toBeTruthy();
    expect(screen.queryByText('Brighter.')).toBeNull();
  });

  it('never drops an editor with unsaved text: Comment here, C and Edit keep it open and focused', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(3);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Saved one.');
    p.at(6);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    const typing = screen.getByRole('textbox', { name: /what is wrong/ }) as HTMLTextAreaElement;
    fireEvent.change(typing, { target: { value: 'Half a thought' } });
    p.at(12);
    (screen.getByRole('button', { name: 'Comment on take 2 here' }) as HTMLButtonElement).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    fireEvent.keyDown(p.v, { key: 'c' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment at 0:03' }));
    const still = screen.getByRole('group', { name: 'Comment at 0:06' });
    expect((within(still).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Half a thought');
    expect(document.activeElement).toBe(within(still).getByRole('textbox'));
    expect(screen.queryByRole('group', { name: 'Comment at 0:12' })).toBeNull();
    // Nothing typed yet (or an edit left as it was): the next editor may replace it.
    fireEvent.change(within(still).getByRole('textbox'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment at 0:03' }));
    expect(screen.queryByRole('group', { name: 'Comment at 0:06' })).toBeNull();
    expect((screen.getByRole('textbox', { name: /what is wrong/ }) as HTMLTextAreaElement).value).toBe('Saved one.');
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    expect(screen.getByRole('group', { name: 'Comment at 0:12' })).toBeTruthy();
  });

  it('while the agent runs, Send says it sends when the agent finishes', () => {
    useAgents.setState({ byId: { [AGENT]: agent('running') } });
    render(<TakePlayer agentId={AGENT} n={2} />);
    loaded(3);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    save('Brighter.');
    expect(screen.getByText('Sends when the agent finishes.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send to agent' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a comment whose frame cannot be drawn (a tainted canvas) is saved without one', () => {
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(() => {
      throw new DOMException('Tainted canvases may not be exported.', 'SecurityError');
    });
    render(<TakePlayer agentId={AGENT} n={2} />);
    loaded(3);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    expect(screen.queryByRole('img')).toBeNull();
    save('Brighter.');
    expect(useVideoComments.getState().byAgent[AGENT]?.[0]?.frame).toBeUndefined();
  });

  it('offers no comments on an archived agent’s take', () => {
    useArchive.setState({ byId: { [AGENT]: { ...agent(), archived: true } as never } });
    useAgents.setState({ byId: {} });
    render(<TakePlayer agentId={AGENT} n={2} />);
    expect(screen.getByLabelText('Take 2').tagName).toBe('VIDEO');
    expect(screen.queryByRole('button', { name: 'Comment on take 2 here' })).toBeNull();
  });
});
