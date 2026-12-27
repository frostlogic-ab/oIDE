import { describe, expect, it, vi } from 'vitest';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { voiceAvailability } from '../voice/index.js';
import { registerVoiceHandlers, VOICE_COMMANDS, VOICE_OUT_COMMANDS, VOICE_SETUP_COMMANDS } from './voice.js';

/** Which voice commands answer where (ADR 0061 decision 7): web mode speaks, and neither listens nor sets voice up. */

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

function router(web: boolean) {
  const out = { status: vi.fn(async () => ({})), played: vi.fn(), stop: vi.fn() };
  const models = { download: vi.fn(async () => undefined), cancel: vi.fn(), remove: vi.fn(async () => undefined) };
  const services = {
    voiceAvailable: voiceAvailability(web),
    voice: { status: async () => ({}) },
    voiceOut: { service: out, models },
    voiceSetup: { status: async () => ({}) },
  } as unknown as Services;
  // The commands' own output is not under test here.
  const r = new IpcRouter({ validateOutput: false });
  registerVoiceHandlers(r, services, {} as MainContext);
  return { out, models, run: (command: string) => r.dispatch({ command, input: INPUT[command] }, { senderId: 1, frameUrl: '' }) };
}

describe('voice commands in web mode', () => {
  it('voice.* and voiceSetup.* answer unavailable, except their status', async () => {
    const t = router(true);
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

  it('the desktop has every part', () => {
    expect(voiceAvailability(false)).toEqual({ out: true, in: true, setup: true });
  });
});
