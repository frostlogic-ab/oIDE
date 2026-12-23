import { afterEach, describe, expect, it } from 'vitest';
import { VOICE_PRESS_LINES } from '../../packages/protocol/src/index.js';
import { cleanup, startHarness, type Harness } from './harness.js';

/**
 * What came of a press of push-to-talk, through the real IPC router and services (the rules themselves:
 * apps/desktop/src/main/voice/push-to-talk-outcome.test.ts).
 */

let h: Harness | undefined;
afterEach(async () => {
  await h?.close().catch(() => undefined);
  if (h) cleanup(h.userData);
  h = undefined;
});

describe('voice.pressed', () => {
  it('a failed press in another app is logged once and notifies, also while notifications are paused; one in oIDE only logs', async () => {
    const desktop: string[] = [];
    h = await startHarness({ platform: { notify: (_title, body) => void desktop.push(body) } });
    await h.call('settings.update', { patch: { agents: { notifications: { snoozedUntil: Date.now() + 60 * 60_000 } } } });
    const lines: unknown[][] = [];
    h.ctx.log = { ...h.ctx.log, info: (...a) => void lines.push(a) };

    await h.call('voice.pressed', { source: 'global', outcome: 'no-mic' });
    expect(desktop).toEqual([VOICE_PRESS_LINES['no-mic']]);
    await h.call('voice.pressed', { source: 'key', outcome: 'no-mic' });
    expect(desktop).toHaveLength(1);
    // What `toggle` in main/index.ts calls when no window took the press.
    h.services.voicePresses.noWindow();
    expect(desktop).toEqual([VOICE_PRESS_LINES['no-mic'], VOICE_PRESS_LINES['no-window']]);
    expect(lines).toEqual([
      ['[voice]', 'push to talk: pressed by global shortcut, no-mic'],
      ['[voice]', 'push to talk: pressed by key, no-mic'],
      ['[voice]', 'push to talk: pressed by global shortcut, no-window'],
    ]);
  });
});
