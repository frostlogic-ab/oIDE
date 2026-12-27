import { describe, expect, it, vi } from 'vitest';
import { VOICE_PRESS_LINES, VoicePressedInput, type VoicePressFailure } from '@oide/protocol';
import { registerVoiceHandlers } from '../handlers/voice.js';
import { IpcRouter } from '../ipc/router.js';
import type { MainContext } from '../context.js';
import type { Services } from '../services/index.js';
import { voiceAvailability } from './index.js';
import { NOT_LISTENING_TITLE, PushToTalkOutcomes } from './push-to-talk-outcome.js';

/** What came of a press of push-to-talk (wiki voice-in.md): one log line each, and the notification for another app. */

function setup(focused = false) {
  const log = vi.fn();
  const notify = vi.fn();
  const track = vi.fn();
  return { log, notify, track, presses: new PushToTalkOutcomes({ focused: () => focused, log, notify, track }) };
}

const FAILURES = Object.keys(VOICE_PRESS_LINES) as VoicePressFailure[];
const REPORTED = VoicePressedInput.shape.outcome.options;

describe('PushToTalkOutcomes', () => {
  it('writes one line per press with how it was pressed and the outcome, and one event of the same enums', () => {
    const t = setup();
    t.presses.pressed({ source: 'key', outcome: 'listening' });
    t.presses.pressed({ source: 'button', outcome: 'released-early' });
    t.presses.pressed({ source: 'global', outcome: 'mic-blocked' });
    expect(t.log.mock.calls).toEqual([
      ['push to talk: pressed by key, listening'],
      ['push to talk: pressed by button, released-early'],
      ['push to talk: pressed by global shortcut, mic-blocked'],
    ]);
    expect(t.track.mock.calls).toEqual([
      [{ source: 'key', outcome: 'listening' }],
      [{ source: 'button', outcome: 'released-early' }],
      [{ source: 'global', outcome: 'mic-blocked' }],
    ]);
  });

  it.each(REPORTED.filter((o) => o in VOICE_PRESS_LINES))('a press in another app that ends in %s: one notification with the reason', (outcome) => {
    const t = setup();
    t.presses.pressed({ source: 'global', outcome });
    expect(t.notify.mock.calls).toEqual([[NOT_LISTENING_TITLE, VOICE_PRESS_LINES[outcome as VoicePressFailure]]]);
  });

  it.each(['listening', 'ended', 'cancelled'] as const)('a press in another app that ends in %s: no notification', (outcome) => {
    const t = setup();
    t.presses.pressed({ source: 'global', outcome });
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('a press made inside oIDE, or one after which an oIDE window has focus: no notification, the pill says why', () => {
    const t = setup();
    for (const outcome of REPORTED) for (const source of ['key', 'button'] as const) t.presses.pressed({ source, outcome });
    expect(t.notify).not.toHaveBeenCalled();
    const focused = setup(true);
    focused.presses.pressed({ source: 'global', outcome: 'no-mic' });
    expect(focused.log).toHaveBeenCalledTimes(1);
    expect(focused.notify).not.toHaveBeenCalled();
  });

  it('no window open: logged as such, with a notification', () => {
    const t = setup();
    t.presses.noWindow();
    expect(t.log.mock.calls).toEqual([['push to talk: pressed by global shortcut, no-window']]);
    expect(t.notify.mock.calls).toEqual([[NOT_LISTENING_TITLE, VOICE_PRESS_LINES['no-window']]]);
    expect(t.track).toHaveBeenCalledWith({ source: 'global', outcome: 'no-window' });
  });

  it('every reason has a line of its own', () => {
    expect(new Set(FAILURES.map((f) => VOICE_PRESS_LINES[f])).size).toBe(FAILURES.length);
  });
});

describe('voice.pressed', () => {
  function router(web: boolean) {
    const t = setup();
    const r = new IpcRouter({ validateOutput: true });
    registerVoiceHandlers(r, { voiceAvailable: voiceAvailability(web), voicePresses: t.presses } as unknown as Services, {} as MainContext);
    return { ...t, send: (input: unknown) => r.dispatch({ command: 'voice.pressed', input }, 'test' as never) };
  }

  it('takes a press from the window', async () => {
    const t = router(false);
    expect(await t.send({ source: 'global', outcome: 'no-mic' })).toMatchObject({ ok: true });
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it('refuses anything but the enums, so no text can reach the log', async () => {
    const t = router(false);
    for (const input of [
      { source: 'key', outcome: 'failed', message: 'what was said' },
      { source: 'key', outcome: 'USB microphone' },
      { source: 'voice', outcome: 'failed' },
      { source: 'global', outcome: 'no-window' },
    ]) {
      expect(await t.send(input)).toMatchObject({ ok: false });
    }
    expect(t.log).not.toHaveBeenCalled();
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('takes one in web mode too, also when the page may not use the microphone', async () => {
    const t = router(true);
    expect(await t.send({ source: 'key', outcome: 'mic-needs-https' })).toMatchObject({ ok: true });
    expect(t.log.mock.calls).toEqual([['push to talk: pressed by key, mic-needs-https']]);
    expect(t.notify).not.toHaveBeenCalled();
  });
});
