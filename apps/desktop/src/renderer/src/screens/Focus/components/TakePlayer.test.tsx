// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentEvent, AgentSummary, type AgentEventDraft, type OideBridge } from '@oide/protocol';
import * as fixtures from '../../../lib/mock/fixtures';
import { useAgents } from '../../../stores/agents';
import { useSettings } from '../../../stores/settings';
import { buildRows } from '../model/transcript';
import { RowView, type StableRowContext } from './rows';

const AGENT = 'agt-0f6d3c1e-1111-4222-8333-444455556666';
const NOW = Date.now();

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'artifacts.revealExport' || command === 'telemetry.track') return { ok: true };
  throw new Error(`[not_implemented] ${command}`);
});

const agent = AgentSummary.parse({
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
    options: { goal: 'Show the sign-up flow', durationSec: 15, voice: null, aspect: '9:16' },
    picked: '/videos',
    folder: '/videos/Site video',
    takes: [
      { n: 1, path: '/videos/Site video/take-1', at: NOW - 3_600_000, note: 'First cut' },
      { n: 2, path: '/videos/Site video/take-2', at: NOW - 120_000, note: 'Shorter intro' },
    ],
  },
});

const finish = (id: string, note: string, content: string, isError = false): AgentEventDraft[] => [
  { type: 'tool-use', toolUseId: id, name: 'mcp__oide__video_export_finish', input: { id: 'art-site', ok: true, note } },
  { type: 'tool-result', toolUseId: id, isError, content },
];

const ctx: StableRowContext = { agentId: AGENT, subagents: {}, onOpenSubagent: () => {}, onOpenReview: () => {} };

function renderTranscript(drafts: AgentEventDraft[]) {
  const events = drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: AGENT, seq: i, ts: 1000 + i }));
  const rows = buildRows(events);
  return render(
    <div>
      {rows.map((row) => (
        <RowView key={row.key} row={row} ctx={ctx} />
      ))}
    </div>,
  );
}

const TRANSCRIPT: AgentEventDraft[] = [
  { type: 'user-text', text: 'Make a video' },
  ...finish('f0', 'Broken', '{"ok":false,"recorded":true,"next":"End your turn."}'),
  { type: 'assistant-text', text: 'Rendering failed; trying again.' },
  ...finish('f1', 'First cut', '{"ok":true,"take":1,"path":"/videos/Site video/take-1","next":"Take 1 is saved."}'),
  { type: 'assistant-text', text: 'Take 1 is ready.' },
  { type: 'user-text', text: 'Shorter intro' },
  ...finish('f2', 'Shorter intro', '{"ok":true,"take":2,"path":"/videos/Site video/take-2","next":"Take 2 is saved."}'),
  ...finish('f3', 'Nope', '{"ok":true,"take":3}', true),
];

beforeEach(() => {
  invoke.mockClear();
  window.oide = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
  useAgents.setState({ byId: { [AGENT]: agent } });
  useSettings.setState({ settings: { ...fixtures.settings, privacy: { ...fixtures.settings.privacy, usageAnalytics: true } } });
});
afterEach(() => {
  cleanup();
  delete window.oide;
});

describe('takes in the Focus transcript (ADR 0052)', () => {
  it('plays each delivered take under its call, with the take line and Show in folder; a failed attempt shows none', async () => {
    renderTranscript(TRANSCRIPT);
    const players = screen.getAllByTestId('take-player');
    expect(players).toHaveLength(2);
    expect(screen.getByText('Deliver take 1')).toBeTruthy();
    expect(screen.getByText('Deliver take 2')).toBeTruthy();
    const [one, two] = players as [HTMLElement, HTMLElement];
    const video1 = within(one).getByLabelText('Take 1') as HTMLVideoElement;
    expect(video1.tagName).toBe('VIDEO');
    expect(video1.getAttribute('src')).toBe(`oide-video://${AGENT}/take-1.mp4`);
    expect(video1.getAttribute('preload')).toBe('metadata');
    expect(video1.controls).toBe(true);
    // 9:16 at most 360 px high: 203 px wide.
    expect(video1.style.aspectRatio).toBe('1080 / 1920');
    expect(video1.style.width).toBe('min(100%, 203px)');
    expect(within(one).getByText('Take 1 · 1 h ago · First cut')).toBeTruthy();
    expect(within(two).getByText('Take 2 · 2 min ago · Shorter intro')).toBeTruthy();
    expect((within(two).getByLabelText('Take 2') as HTMLVideoElement).getAttribute('src')).toBe(`oide-video://${AGENT}/take-2.mp4`);

    await act(async () => {
      fireEvent.click(within(two).getByRole('button', { name: 'Show take 2 in folder' }));
    });
    expect(invoke).toHaveBeenCalledWith('artifacts.revealExport', { path: '/videos/Site video/take-2' });
  });

  it('Open large shows the take in a dialog', () => {
    renderTranscript(TRANSCRIPT);
    fireEvent.click(screen.getByRole('button', { name: 'Open take 1 large' }));
    const dialog = screen.getByRole('dialog', { name: 'Take 1' });
    const big = within(dialog).getByLabelText('Take 1') as HTMLVideoElement;
    expect(big.getAttribute('src')).toBe(`oide-video://${AGENT}/take-1.mp4`);
    expect(within(dialog).getByRole('button', { name: 'Show take 1 in folder' })).toBeTruthy();
  });

  it('plays one take at a time, and reports the first play of each player (bucket and where only)', () => {
    renderTranscript(TRANSCRIPT);
    const v1 = screen.getByLabelText('Take 1') as HTMLVideoElement;
    const v2 = screen.getByLabelText('Take 2') as HTMLVideoElement;
    const pause = vi.fn();
    Object.defineProperty(v1, 'paused', { configurable: true, get: () => false });
    v1.pause = pause;
    fireEvent.play(v1);
    fireEvent.play(v2);
    expect(pause).toHaveBeenCalledTimes(1);
    fireEvent.play(v2);
    const tracked = invoke.mock.calls.filter(([c]) => c === 'telemetry.track').map(([, i]) => i);
    expect(tracked).toEqual([
      { type: 'event', name: 'artifact_video_take_played', props: { take: '1', where: 'focus' } },
      { type: 'event', name: 'artifact_video_take_played', props: { take: '2-5', where: 'focus' } },
    ]);
  });

  it('says the take is gone instead of a broken player when the file cannot load, or with no oide-video scheme', () => {
    renderTranscript(TRANSCRIPT);
    // The first failure loads it once more without CORS (comments then go without frames); the second says it is gone.
    const cors = screen.getByLabelText('Take 1');
    expect(cors.getAttribute('crossorigin')).toBe('anonymous');
    fireEvent.error(cors);
    const plain = screen.getByLabelText('Take 1');
    expect(plain.getAttribute('crossorigin')).toBeNull();
    fireEvent.error(plain);
    expect(screen.getByRole('note', { name: 'Take 1 unavailable' }).textContent).toBe('This take is no longer in /videos/Site video.');
    expect(screen.getByLabelText('Take 2').tagName).toBe('VIDEO');
    cleanup();
    delete window.oide;
    const { container } = renderTranscript(TRANSCRIPT);
    expect(container.querySelector('video')).toBeNull();
    expect(screen.getAllByRole('note').map((n) => n.textContent)).toEqual(['This take is no longer in /videos/Site video.', 'This take is no longer in /videos/Site video.']);
  });

  it('the buttons under a take wrap; on a phone the take line has a row of its own', () => {
    renderTranscript(TRANSCRIPT);
    const line = screen.getByText('Take 1 · 1 h ago · First cut');
    expect(line.className).toContain('phone:basis-full');
    const row = line.parentElement!;
    expect(row.className).toContain('flex-wrap');
    expect(within(row).getByRole('button', { name: 'Show take 1 in folder' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Open take 1 large' })).toBeTruthy();
  });
});
