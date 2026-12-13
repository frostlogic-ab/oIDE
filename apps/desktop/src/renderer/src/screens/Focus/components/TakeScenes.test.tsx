// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, type OideBridge, type VideoScene } from '@oide/protocol';
import * as fixtures from '../../../lib/mock/fixtures';
import { useAgents } from '../../../stores/agents';
import { useArchive } from '../../../stores/archive';
import { useSettings } from '../../../stores/settings';
import { useVideoComments } from '../videoComments';
import { TakePlayer } from './TakePlayer';

const AGENT = 'agt-0f6d3c1e-1111-4222-8333-444455556666';
const NOW = Date.now();
const JPEG = '/9j/4AAQSkZJRg==';

const SCENES: VideoScene[] = [
  { id: 'hook', title: 'Ship faster', startSec: 0, endSec: 4, onScreen: 'Headline: Ship faster with oIDE', narration: 'Every agent, one window.', screen: 'assets/screens/home.png' },
  { id: 'sign-in', title: 'Sign in in one tap', startSec: 4, endSec: 9, onScreen: 'The sign-in page, one button', narration: 'Sign in with the CLI you already use.', screen: 'sign-in.html' },
  { id: 'closing', title: 'oIDE', startSec: 9, endSec: 14 },
];

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'telemetry.track' || command === 'agents.send') return { ok: true };
  throw new Error(`[not_implemented] ${command}`);
});

const agent = (scenes: VideoScene[] | null = SCENES) =>
  AgentSummary.parse({
    id: AGENT,
    projectId: 'docs-site',
    title: 'Video of Site',
    status: 'ready-for-review',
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
      options: { goal: 'Show the sign-up flow', durationSec: 15, voice: null, aspect: '16:9' },
      picked: '/videos',
      folder: '/videos/Site video',
      takes: [{ n: 2, path: '/videos/Site video/take-2', at: NOW - 120_000, ...(scenes ? { scenes } : {}) }],
    },
  });

/** Make the jsdom `<video>` behave like a loaded 14 s take at `at` seconds, playing. */
function loaded(at: number) {
  const v = screen.getByLabelText('Take 2') as HTMLVideoElement;
  let t = at;
  let paused = false;
  const pause = vi.fn(() => {
    paused = true;
  });
  const seeks: number[] = [];
  Object.defineProperties(v, {
    duration: { configurable: true, get: () => 14 },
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
  /** The take plays on to `x` (a `timeupdate`). */
  const play = (x: number) => {
    t = x;
    paused = false;
    fireEvent.timeUpdate(v);
  };
  return { v, pause, seeks, play };
}

const chips = () => within(screen.getByRole('group', { name: 'Scene strip of take 2' })).getAllByRole('button', { name: /^Scene \d/ });
const currentChip = () => chips().find((c) => c.getAttribute('aria-current') === 'true')?.getAttribute('aria-label') ?? null;

beforeEach(() => {
  invoke.mockClear();
  window.oide = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
  useAgents.setState({ byId: { [AGENT]: agent() } });
  useArchive.setState({ byId: {} });
  useVideoComments.getState().reset();
  useSettings.setState({ settings: { ...fixtures.settings, privacy: { ...fixtures.settings.privacy, usageAnalytics: true } } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { drawImage: () => {} } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:image/jpeg;base64,${JPEG}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.oide;
});

describe('step through a take scene by scene (Focus)', () => {
  it('shows one chip per scene with its title and range; a chip seeks to the scene start and pauses', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(1);
    expect(chips().map((c) => c.getAttribute('aria-label'))).toEqual(['Scene 1: Ship faster, 0:00–0:04', 'Scene 2: Sign in in one tap, 0:04–0:09', 'Scene 3: oIDE, 0:09–0:14']);
    expect(chips()[1]!.textContent).toBe('Sign in in one tap0:04–0:09');
    p.play(2);
    fireEvent.click(chips()[1]!);
    expect(p.pause).toHaveBeenCalled();
    expect(p.seeks).toEqual([4]);
    expect(currentChip()).toBe('Scene 2: Sign in in one tap, 0:04–0:09');
  });

  it('the current chip follows timeupdate, and no chip is current outside the scenes', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(0);
    p.play(0.5);
    expect(currentChip()).toBe('Scene 1: Ship faster, 0:00–0:04');
    p.play(6.2);
    expect(currentChip()).toBe('Scene 2: Sign in in one tap, 0:04–0:09');
    p.play(12);
    expect(currentChip()).toBe('Scene 3: oIDE, 0:09–0:14');
    p.play(14.5);
    expect(currentChip()).toBeNull();
  });

  it('Previous / Next scene and [ / ] on the player step between scenes, and stop at the ends', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(0);
    const prev = screen.getByRole('button', { name: 'Previous scene' }) as HTMLButtonElement;
    const next = screen.getByRole('button', { name: 'Next scene' }) as HTMLButtonElement;
    p.play(1);
    expect(prev.disabled).toBe(true);
    fireEvent.click(next);
    expect(p.seeks).toEqual([4]);
    expect(currentChip()).toMatch(/^Scene 2/);
    fireEvent.keyDown(p.v, { key: ']' });
    expect(p.seeks).toEqual([4, 9]);
    expect(currentChip()).toMatch(/^Scene 3/);
    expect(next.disabled).toBe(true);
    fireEvent.keyDown(p.v, { key: ']' });
    expect(p.seeks).toEqual([4, 9]);
    fireEvent.keyDown(p.v, { key: '[' });
    expect(p.seeks).toEqual([4, 9, 4]);
    fireEvent.click(prev);
    expect(p.seeks).toEqual([4, 9, 4, 0]);
    expect(currentChip()).toMatch(/^Scene 1/);
    // The keys work on the strip too, not with a modifier, and never while typing.
    fireEvent.keyDown(chips()[0]!, { key: ']' });
    expect(p.seeks).toEqual([4, 9, 4, 0, 4]);
    fireEvent.keyDown(p.v, { key: ']', ctrlKey: true });
    expect(p.seeks).toHaveLength(5);
  });

  it('a comment made from the player inside a scene carries its scene id; the message names the scene', async () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(0);
    p.play(6.4);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    const editor = screen.getByRole('group', { name: 'Comment at 0:06 in scene Sign in in one tap' });
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: 'The button is hard to read.' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(useVideoComments.getState().byAgent[AGENT]).toEqual([expect.objectContaining({ take: 2, atSec: 6.4, sceneId: 'sign-in' })]);
    expect(within(screen.getByRole('region', { name: 'Your comments on take 2' })).getByText('Scene: Sign in in one tap')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send to agent' }));
    });
    const sent = invoke.mock.calls.find(([c]) => c === 'agents.send')?.[1] as { message: { text: string } };
    expect(sent.message.text).toBe('Comments on take 2:\n1. At 0:06 · Scene sign-in "Sign in in one tap" (0:04–0:09): The button is hard to read. [frame 1]');
    expect(invoke.mock.calls.filter(([c]) => c === 'telemetry.track').map(([, i]) => i)).toEqual([
      { type: 'event', name: 'artifact_video_comments_sent', props: { comments: '1', withFrames: true, withScenes: true } },
    ]);
  });

  it('the Scenes view lists each scene’s copy, narration and screen, and adds a comment tagged with that scene', () => {
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(1);
    const toggle = screen.getByRole('button', { name: 'Scenes view of take 2' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Scenes of take 2' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const view = screen.getByRole('region', { name: 'Scenes of take 2' });
    const rows = within(view).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const two = within(view).getByRole('listitem', { name: 'Scene 2: Sign in in one tap' });
    expect(two.textContent).toContain('0:04–0:09');
    expect(two.textContent).toContain('On screen: The sign-in page, one button');
    expect(two.textContent).toContain('Narration: Sign in with the CLI you already use.');
    expect(two.textContent).toContain('Shows: sign-in.html');
    expect(rows[0]!.textContent).toContain('Headline: Ship faster with oIDE');
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');

    // Its frame (a click seeks to the scene start).
    fireEvent.click(within(two).getByRole('button', { name: 'Go to scene Sign in in one tap at 0:04' }));
    expect(p.seeks).toEqual([4]);

    fireEvent.click(within(two).getByRole('button', { name: 'Comment on scene Sign in in one tap' }));
    const editor = within(two).getByRole('group', { name: 'Comment at 0:04 in scene Sign in in one tap' });
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: 'Make the button bigger.' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(useVideoComments.getState().byAgent[AGENT]).toEqual([expect.objectContaining({ take: 2, atSec: 4, sceneId: 'sign-in', body: 'Make the button bigger.' })]);
    expect(within(two).getByRole('list', { name: 'Your comments on scene Sign in in one tap' }).textContent).toContain('Make the button bigger.');
    // It also joins the take's comments, ready to send.
    expect(screen.getByRole('region', { name: 'Your comments on take 2' }).textContent).toContain('Make the button bigger.');
  });

  it('grabs each scene’s frame from its middle on a second, hidden video, never moving the one on screen', () => {
    const created: HTMLVideoElement[] = [];
    const make = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, o?: ElementCreationOptions) => {
      const el = make(tag, o);
      if (tag === 'video') created.push(el as HTMLVideoElement);
      return el;
    }) as typeof document.createElement);
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(1);
    fireEvent.click(screen.getByRole('button', { name: 'Scenes view of take 2' }));
    // React's own `<video>` is created this way too; the frame grabber's is the one never put in the page.
    const hidden = created.find((v) => !v.isConnected && v.getAttribute('src') === `oide-video://${AGENT}/take-2.mp4`)!;
    expect(hidden).toBeTruthy();
    expect(hidden.muted).toBe(true);
    expect(hidden.crossOrigin).toBe('anonymous');
    const at: number[] = [];
    let t = 0;
    Object.defineProperties(hidden, {
      videoWidth: { configurable: true, get: () => 1920 },
      videoHeight: { configurable: true, get: () => 1080 },
      currentTime: {
        configurable: true,
        get: () => t,
        set: (x: number) => {
          t = x;
          at.push(x);
        },
      },
    });
    act(() => {
      hidden.dispatchEvent(new Event('loadeddata'));
    });
    for (let i = 0; i < 3; i++) act(() => void hidden.dispatchEvent(new Event('seeked')));
    expect(at).toEqual([2, 6.5, 11.5]);
    expect(p.seeks).toEqual([]);
    expect((screen.getByRole('img', { name: 'Frame of scene Sign in in one tap' }) as HTMLImageElement).src).toBe(`data:image/jpeg;base64,${JPEG}`);
    expect(hidden.getAttribute('src')).toBeNull();
  });

  it('a take without scenes shows no strip and no Scenes toggle; time comments still work', () => {
    useAgents.setState({ byId: { [AGENT]: agent(null) } });
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(6);
    expect(screen.queryByRole('group', { name: 'Scene strip of take 2' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scenes view of take 2' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next scene' })).toBeNull();
    fireEvent.keyDown(p.v, { key: ']' });
    expect(p.seeks).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on take 2 here' }));
    fireEvent.change(screen.getByRole('textbox', { name: /what is wrong/ }), { target: { value: 'Brighter.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const [c] = useVideoComments.getState().byAgent[AGENT] ?? [];
    expect(c).toMatchObject({ atSec: 6, body: 'Brighter.' });
    expect(c?.sceneId).toBeUndefined();
  });

  it('an archived agent’s take still steps through its scenes, with no comment boxes', () => {
    useArchive.setState({ byId: { [AGENT]: { ...agent(), archived: true } as never } });
    useAgents.setState({ byId: {} });
    render(<TakePlayer agentId={AGENT} n={2} />);
    const p = loaded(0);
    fireEvent.keyDown(p.v, { key: ']' });
    expect(p.seeks).toEqual([4]);
    fireEvent.click(screen.getByRole('button', { name: 'Scenes view of take 2' }));
    expect(screen.getByRole('region', { name: 'Scenes of take 2' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Comment on scene/ })).toBeNull();
  });
});
