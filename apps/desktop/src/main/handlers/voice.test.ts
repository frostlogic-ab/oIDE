import { describe, expect, it, vi } from 'vitest';
import type { BrowserTab, MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { voiceAvailability } from '../voice/index.js';
import { registerVoiceHandlers, VOICE_COMMANDS, VOICE_OUT_COMMANDS, VOICE_SETUP_COMMANDS } from './voice.js';

/** Which voice commands answer where: in web mode (ADR 0060 and 0061, amendments) a session belongs to the tab that opens it. */

const INPUT: Record<string, unknown> = {
  'voice.open': { trigger: 'push' },
  'voice.audio': { sessionId: 'v1', pcm: '' },
  'voice.tap': { sessionId: 'v1' },
  'voice.hold': { sessionId: 'v1' },
  'voice.close': { sessionId: 'v1' },
  'voice.pressed': { source: 'key', outcome: 'listening' },
  'voiceOut.played': { id: 's1' },
  'voiceSetup.dismiss': { what: 'offer' },
};

const TAB = { id: 'tab-aaaaaaaa', emit: () => true, onGone: () => () => undefined } as BrowserTab;

function router(web: boolean, available = voiceAvailability(web)) {
  const out = { status: vi.fn(async () => ({})), played: vi.fn(), stop: vi.fn() };
  const listen = { open: vi.fn(async () => ({ sessionId: 'v1' })), audio: vi.fn(), tap: vi.fn(async () => undefined), hold: vi.fn(), close: vi.fn(async () => undefined) };
  const models = { download: vi.fn(async () => undefined), cancel: vi.fn(), remove: vi.fn(async () => undefined) };
  const services = {
    voiceAvailable: available,
    voice: { status: async () => ({}), models, service: listen },
    voicePresses: { pressed: vi.fn() },
    voiceOut: { service: out, models },
    voiceSetup: { status: async () => ({}), start: vi.fn(async () => undefined), cancel: vi.fn(), dismiss: vi.fn() },
    store: { settings: { get: () => ({ orchestrator: { sttModel: 'whisper-base' } }) } },
  } as unknown as Services;
  // As http.ts: the tab with that id while it is connected, else the one used last.
  const ctx = (web ? { activeTab: () => TAB } : {}) as MainContext;
  // The commands' own output is not under test here.
  const r = new IpcRouter({ validateOutput: false });
  registerVoiceHandlers(r, services, ctx);
  return { out, models, listen, run: (command: string, tab?: string) => r.dispatch({ command, input: INPUT[command] }, { senderId: 1, frameUrl: '', ...(tab ? { tab } : {}) }) };
}

describe('voice commands in web mode', () => {
  it('voice.* and voiceSetup.* all work from a connected tab', async () => {
    const t = router(true);
    for (const command of [...VOICE_COMMANDS, ...VOICE_SETUP_COMMANDS]) expect((await t.run(command, TAB.id)).ok, command).toBe(true);
    expect(t.listen.open).toHaveBeenCalledWith('push', TAB);
  });

  it('voice.open is refused without a connected tab: nothing would end the session when the tab goes', async () => {
    const t = router(true);
    for (const tab of [undefined, 'tab-bbbbbbbb']) expect(await t.run('voice.open', tab)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(t.listen.open).not.toHaveBeenCalled();
  });

  it('on the desktop a session belongs to no tab', async () => {
    const t = router(false);
    await t.run('voice.open');
    expect(t.listen.open).toHaveBeenCalledWith('push', undefined);
  });

  it('where voice in does not run, voice.* and voiceSetup.* answer unavailable, except their status', async () => {
    const t = router(true, { out: true, in: false, cloud: false, setup: false });
    for (const command of [...VOICE_COMMANDS, ...VOICE_SETUP_COMMANDS]) {
      const answer = await t.run(command);
      if (command.endsWith('.status')) expect(answer.ok, command).toBe(true);
      else expect(answer, command).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    }
  });

  it('voiceOut.* all work', async () => {
    const t = router(true);
    for (const command of VOICE_OUT_COMMANDS) expect((await t.run(command)).ok, command).toBe(true);
    expect(t.models.download).toHaveBeenCalledWith('prompt');
    expect(t.models.remove).toHaveBeenCalledTimes(1);
    expect(t.out.played).toHaveBeenCalledWith('s1');
    expect(t.out.stop).toHaveBeenCalledWith('button');
  });

  it('the desktop has every part; web mode all but the cloud realtime voice', () => {
    expect(voiceAvailability(false)).toEqual({ out: true, in: true, cloud: true, setup: true });
    expect(voiceAvailability(true)).toEqual({ out: true, in: true, cloud: false, setup: true });
  });
});
