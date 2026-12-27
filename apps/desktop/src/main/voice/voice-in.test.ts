import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, floatToPcm16, STT_LANGUAGES, VOICE_DICTATION_QUIET_MS, VOICE_GAP_MARK, VOICE_MESSAGE_MAX_MS, VOICE_SAMPLE_RATE, VOICE_UTTERANCE_MAX_MS, type OrchestratorSettings, type SttLanguage, type VoiceEvent, type VoiceOutEvent } from '@oide/protocol';
import { loadWhisper, type Transcriber, type WhisperTranscriber } from './sherpa.js';
import { TOGGLE_LISTEN_MS, VoiceInService, WAKE_LISTEN_MS, type VoiceInDeps } from './voice-in.js';
import type { RealtimeLink } from './realtime/realtime-voice.js';
import { readWav } from './wav.js';
import { VoiceOutService } from './voice-out.js';

/** No offered language has a token limit yet; here Welsh has one, to show that `VoiceInService` passes it on. */
vi.mock('@oide/protocol', async (original) => ({
  ...(await original<typeof import('@oide/protocol')>()),
  sttMaxTokensPerSecond: (code: string) => (code === 'cy' ? 20 : undefined),
}));

/**
 * Voice in (ADR 0060): recorded WAV fixtures replayed through main's voice service, 100 ms at a time as the
 * microphone module sends them. The fixtures are speech made with the Windows speech synthesizer, padded with
 * 0.5 s of quiet before and 1.5 s after (wiki voice-in.md › Fixtures).
 */

const FIXTURES = join(import.meta.dirname, 'fixtures');
const wav = (name: string) => {
  const w = readWav(readFileSync(join(FIXTURES, name)));
  expect(w.sampleRate).toBe(VOICE_SAMPLE_RATE);
  return w.samples;
};

/** Loud enough to be speech (the fixtures' quiet is ±40 of 32768). */
const hasSpeech = (a: Float32Array) => a.some((x) => Math.abs(x) > 0.05);

/** A transcriber that knows what the fixture says: the text for audio with speech in it, '' for quiet. */
function scripted(text: string, seen: Float32Array[] = [], languages: string[] = []): Transcriber {
  return {
    async transcribe(samples, language) {
      seen.push(samples);
      languages.push(language);
      return hasSpeech(samples) ? text : '';
    },
  };
}

function setup(o: { settings?: Partial<OrchestratorSettings>; transcriber?: Transcriber; installed?: boolean } = {}) {
  const events: VoiceEvent[] = [];
  const send = vi.fn(async (_text: string) => {});
  const track = vi.fn();
  const listening = vi.fn();
  const transcriber = o.transcriber ?? scripted('Create a design for this brief.');
  const deps: VoiceInDeps = {
    settings: () => ({ ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o.settings }),
    model: {
      isInstalled: async () => o.installed ?? true,
      paths: () => ({ encoder: 'e', decoder: 'd', tokens: 't' }),
    },
    transcriber: vi.fn(async () => transcriber),
    send,
    emit: (e) => events.push(e),
    track,
    listening,
  };
  return { service: new VoiceInService(deps), events, send, track, listening, deps };
}

/** Stream samples like the renderer does: 100 ms chunks, letting decodes run between them. */
async function stream(service: VoiceInService, sessionId: string, samples: Float32Array, chunkMs = 100): Promise<void> {
  const n = (VOICE_SAMPLE_RATE * chunkMs) / 1000;
  for (let i = 0; i < samples.length; i += n) {
    service.audio(sessionId, Buffer.from(floatToPcm16(samples.subarray(i, i + n))).toString('base64'));
    await new Promise((r) => setImmediate(r));
  }
}

const quiet = (ms: number) => new Float32Array((VOICE_SAMPLE_RATE * ms) / 1000);
const finals = (events: VoiceEvent[]) => events.filter((e) => e.kind === 'final');

describe('VoiceInService', () => {
  it('transcribes a recorded WAV fixture and sends it to the orchestrator once (push-to-talk)', async () => {
    const seen: Float32Array[] = [];
    const { service, events, send, track } = setup({ transcriber: scripted('Create a design for this brief.', seen) });
    const audio = wav('create-a-design.wav');
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, audio);
    // Held: pauses do not end it; nothing goes out before the key is let go.
    expect(send).not.toHaveBeenCalled();
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Create a design for this brief.');
    expect(finals(events)).toEqual([{ kind: 'final', sessionId, text: 'Create a design for this brief.', sent: true }]);
    // The final decode got the fixture's whole utterance, sample for sample (after the 16-bit round trip of
    // `voice.audio`), not a slice of it or a garbled copy: what the real engine would hear.
    const last = seen[seen.length - 1]!;
    const loud = (a: Float32Array) => [a.findIndex((x) => Math.abs(x) > 0.05), a.length - [...a].reverse().findIndex((x) => Math.abs(x) > 0.05)];
    const [from, to] = loud(audio);
    // Where the fixture's first sound sits in what the engine got: the pre-roll keeps some quiet before it.
    const offset = loud(last)[0]! - from!;
    expect(from! + offset).toBeGreaterThan(0);
    expect(to! + offset).toBeLessThanOrEqual(last.length);
    let worst = 0;
    for (let i = from!; i < to!; i++) worst = Math.max(worst, Math.abs(last[i + offset]! - audio[i]!));
    expect(worst).toBeLessThan(1 / 16_000);
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'push', outcome: 'sent', early: false }));
    // Partial transcripts were shown while it spoke.
    expect(events.some((e) => e.kind === 'partial')).toBe(true);
    // Closing again, or audio after the close, sends nothing more.
    await service.close(sessionId);
    service.audio(sessionId, Buffer.from(floatToPcm16(audio)).toString('base64'));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('barge-in: speech while the orchestrator speaks stops its voice at once, and the new utterance is heard', async () => {
    const settings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true };
    const out: VoiceOutEvent[] = [];
    const voiceOut = new VoiceOutService({
      settings: () => settings,
      model: {
        isInstalled: async () => true,
        paths: () => ({ model: 'm', voices: 'v', tokens: 't', lexicons: { us: 'u', gb: 'g' }, dir: 'd' }),
        status: async () => ({ model: 'kokoro-v1', label: 'Kokoro voice', bytes: 1, installed: true }),
      },
      synthesizer: async () => ({ synthesize: async (text) => ({ samples: new Float32Array(text.length * 100), sampleRate: 24_000 }) }),
      emit: (e) => out.push(e),
    });
    const { service, send, deps } = setup();
    deps.speechStarted = () => voiceOut.bargeIn();
    await voiceOut.say('I am working on the design now, it takes a moment.');
    await vi.waitFor(() => expect(out.some((e) => e.kind === 'audio')).toBe(true));
    expect(voiceOut.speaking).toBe(true);

    const { sessionId } = await service.open('push');
    // Quiet first: the microphone being open is not barge-in.
    await stream(service, sessionId, quiet(300));
    expect(out.some((e) => e.kind === 'stop')).toBe(false);
    await stream(service, sessionId, wav('create-a-design.wav'));
    expect(out.filter((e) => e.kind === 'stop')).toEqual([{ kind: 'stop', reason: 'barge-in' }]);
    expect(voiceOut.speaking).toBe(false);
    await service.close(sessionId);
    expect(send).toHaveBeenCalledWith('Create a design for this brief.');
  });

  it('push-to-talk: open starts listening, close stops it, and the microphone state follows', async () => {
    const { service, events, listening } = setup();
    const { sessionId } = await service.open('push');
    expect(events).toContainEqual({ kind: 'state', sessionId, state: 'listening' });
    expect(listening).toHaveBeenLastCalledWith(true);
    await service.close(sessionId);
    expect(events.slice(-2)).toEqual([
      { kind: 'state', sessionId, state: 'idle' },
      { kind: 'closed', sessionId, reason: 'ended' },
    ]);
    expect(listening).toHaveBeenLastCalledWith(false);
  });

  it('a push with only quiet sends nothing and never decodes', async () => {
    const seen: Float32Array[] = [];
    const { service, send } = setup({ transcriber: scripted('x', seen) });
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, quiet(1500));
    await service.close(sessionId);
    expect(send).not.toHaveBeenCalled();
    expect(seen).toHaveLength(0);
  });

  it('a tap (toggle) ends at the pause, sends once and closes the session', async () => {
    const { service, events, send } = setup();
    const { sessionId } = await service.open('toggle');
    await stream(service, sessionId, wav('create-a-design.wav'));
    await vi.waitFor(() => expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' }));
    expect(send).toHaveBeenCalledTimes(1);
    // The second tap comes after main closed it: nothing more is sent.
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
  });

  describe('Pause before sending (tapPauseMs)', () => {
    const audio = wav('create-a-design.wav');
    const speech = audio.subarray(0, audio.length - VOICE_SAMPLE_RATE * 1.5);
    /** A tap in oIDE is a push that turns out to be a tap; a press from another app opens a toggle session. */
    const openers = {
      'a tap': async (service: VoiceInService) => {
        const { sessionId } = await service.open('push');
        await service.tap(sessionId);
        return sessionId;
      },
      'a press from another app': async (service: VoiceInService) => (await service.open('toggle')).sessionId,
    };
    const settle = () => new Promise((r) => setTimeout(r, 20));

    describe.each(Object.entries(openers))('%s', (_name, start) => {
      it('5 s: a 4 s pause is part of the message, sent once 5 s after the last speech', async () => {
        const seen: Float32Array[] = [];
        const { service, send, events } = setup({ settings: { tapPauseMs: 5000 }, transcriber: scripted('Create a design for this brief.', seen) });
        const sessionId = await start(service);
        await stream(service, sessionId, speech);
        await stream(service, sessionId, quiet(4000));
        await stream(service, sessionId, speech);
        // Speaking again started the count over: well past 5 s of quiet in all, but not in one stretch.
        await stream(service, sessionId, quiet(4500));
        await settle();
        expect(send).not.toHaveBeenCalled();
        await stream(service, sessionId, quiet(700));
        await vi.waitFor(() => expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' }));
        expect(send).toHaveBeenCalledTimes(1);
        // Both stretches were in the one message.
        const loud = (a: Float32Array) => a.filter((x) => Math.abs(x) > 0.05).length;
        expect(loud(seen.at(-1)!)).toBeGreaterThan(1.9 * loud(speech));
      });

      it('pressing again during the wait sends at once; Esc sends nothing', async () => {
        for (const cancel of [false, true]) {
          const { service, send } = setup({ settings: { tapPauseMs: 5000 } });
          const sessionId = await start(service);
          await stream(service, sessionId, speech);
          await stream(service, sessionId, quiet(2000));
          expect(send).not.toHaveBeenCalled();
          await service.close(sessionId, cancel);
          await stream(service, sessionId, quiet(6000));
          await settle();
          expect(send).toHaveBeenCalledTimes(cancel ? 0 : 1);
        }
      });

      it('by default it sends after 900 ms', async () => {
        const { service, send } = setup();
        const sessionId = await start(service);
        await stream(service, sessionId, speech);
        await stream(service, sessionId, quiet(700));
        await settle();
        expect(send).not.toHaveBeenCalled();
        await stream(service, sessionId, quiet(400));
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      });
    });

    it('a change applies to the next request', async () => {
      const settings: Partial<OrchestratorSettings> = {};
      const { service, send } = setup({ settings });
      const first = await service.open('toggle');
      await stream(service, first.sessionId, speech);
      await stream(service, first.sessionId, quiet(1100));
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      settings.tapPauseMs = 3000;
      const second = await service.open('toggle');
      await stream(service, second.sessionId, speech);
      await stream(service, second.sessionId, quiet(2500));
      await settle();
      expect(send).toHaveBeenCalledTimes(1);
      await stream(service, second.sessionId, quiet(700));
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    });

    it('a tap with no speech still ends after 8 s, a held key still sends on release, the wake word still after 900 ms', async () => {
      const settings = { tapPauseMs: 10_000, wakeWord: true };
      const silent = setup({ settings });
      const tap = await silent.service.open('toggle');
      await stream(silent.service, tap.sessionId, quiet(TOGGLE_LISTEN_MS + 200));
      expect(silent.events).toContainEqual({ kind: 'closed', sessionId: tap.sessionId, reason: 'ended' });

      const held = setup({ settings });
      const push = await held.service.open('push');
      await stream(held.service, push.sessionId, speech);
      await stream(held.service, push.sessionId, quiet(11_000));
      expect(held.send).not.toHaveBeenCalled();
      await held.service.close(push.sessionId);
      expect(held.send).toHaveBeenCalledTimes(1);

      // The fixture ends with 1.5 s of quiet.
      const wake = setup({ settings, transcriber: scripted('Hey oIDE, open the board.') });
      const { sessionId } = await wake.service.open('wake');
      await stream(wake.service, sessionId, wav('hey-oide-open-the-board.wav'));
      await vi.waitFor(() => expect(wake.send).toHaveBeenCalledWith('open the board.'));
    });
  });

  it('cancel drops what was heard', async () => {
    const { service, send, track } = setup();
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, wav('create-a-design.wav'));
    await service.close(sessionId, true);
    expect(send).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'cancelled' }));
  });

  it('startOnPartial sends a clearly complete request before the pause ends, and only once', async () => {
    const { service, send, track } = setup({ settings: { startOnPartial: true } });
    const { sessionId } = await service.open('push');
    const audio = wav('create-a-design.wav');
    // The speech and 400 ms after it: past the short quiet, well before the pause (900 ms) would end it.
    const speechEnd = audio.length - VOICE_SAMPLE_RATE * 1.5;
    await stream(service, sessionId, audio.subarray(0, speechEnd + (VOICE_SAMPLE_RATE * 400) / 1000));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ early: true, outcome: 'sent' }));
    await stream(service, sessionId, quiet(1000));
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('startOnPartial waits for the pause when the request is not complete yet', async () => {
    const { service, send } = setup({ settings: { startOnPartial: true }, transcriber: scripted('Create a design for the') });
    const { sessionId } = await service.open('toggle');
    const audio = wav('create-a-design.wav');
    const speechEnd = audio.length - VOICE_SAMPLE_RATE * 1.5;
    await stream(service, sessionId, audio.subarray(0, speechEnd + (VOICE_SAMPLE_RATE * 500) / 1000));
    expect(send).not.toHaveBeenCalled();
    await stream(service, sessionId, quiet(800));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  /** `startOnPartial` on, and one push-to-talk stretch of speech whose early check is still being decoded. */
  async function heldEarlyCheck() {
    const audio = wav('create-a-design.wav');
    const speech = audio.subarray(0, audio.length - VOICE_SAMPLE_RATE * 1.5);
    const seen: Float32Array[] = [];
    let hold = false;
    let release = () => {};
    const transcriber: Transcriber = {
      async transcribe(samples) {
        seen.push(samples);
        if (hold) {
          hold = false;
          await new Promise<void>((r) => (release = r));
        }
        // Longer than one stretch and its quiet: the second stretch is in it.
        return samples.length > speech.length * 1.5 ? 'Open the board and create a card.' : 'Open the board.';
      },
    };
    const s = setup({ settings: { startOnPartial: true }, transcriber });
    const { sessionId } = await s.service.open('push');
    await stream(s.service, sessionId, speech);
    // The partials of the speech itself are done: the next decode is the early check.
    hold = true;
    const before = seen.length;
    await stream(s.service, sessionId, quiet(400));
    expect(seen).toHaveLength(before + 1);
    return { ...s, sessionId, speech, seen, early: seen[before]!, release: () => release() };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('startOnPartial does not send the first part when the person speaks again while the early check is decoded', async () => {
    const { service, send, track, events, sessionId, speech, seen, early, release } = await heldEarlyCheck();
    await stream(service, sessionId, speech);
    await stream(service, sessionId, quiet(400));
    release();
    await settle();
    // Only shown: the request goes on.
    expect(events.filter((e) => e.kind === 'partial').at(-1)).toEqual({ kind: 'partial', text: 'Open the board.' });
    expect(send).not.toHaveBeenCalled();
    // The same short quiet (still under the pause) is checked again, now with everything that was said.
    await stream(service, sessionId, quiet(100));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith('Open the board and create a card.');
    const loud = (a: Float32Array) => a.filter((x) => Math.abs(x) > 0.05).length;
    expect(loud(early)).toBeGreaterThan(0);
    expect(loud(seen.at(-1)!)).toBe(2 * loud(early));
    await stream(service, sessionId, quiet(1000));
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledTimes(1);
  });

  it('startOnPartial still sends early when only quiet arrives while the early check is decoded', async () => {
    const { service, send, track, sessionId, release } = await heldEarlyCheck();
    await stream(service, sessionId, quiet(300));
    expect(send).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith('Open the board.');
    await stream(service, sessionId, quiet(1000));
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ early: true, outcome: 'sent' }));
  });

  it('wake word: a request that starts with "Hey oIDE" is sent without the wake word', async () => {
    const { service, events, send } = setup({ settings: { wakeWord: true }, transcriber: scripted('Hey oIDE, open the board.') });
    const { sessionId } = await service.open('wake');
    expect(events).toContainEqual({ kind: 'state', sessionId, state: 'spotting' });
    await stream(service, sessionId, wav('hey-oide-open-the-board.wav'));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith('open the board.');
    // Back to waiting for the wake word; the session (the open microphone) stays.
    await vi.waitFor(() => expect(events[events.length - 1]).toEqual({ kind: 'state', sessionId, state: 'spotting' }));
  });

  it('wake word: speech without it is dropped, and no partial text of it is shown', async () => {
    const { service, events, send } = setup({ settings: { wakeWord: true } });
    const { sessionId } = await service.open('wake');
    await stream(service, sessionId, wav('create-a-design.wav'));
    await new Promise((r) => setTimeout(r, 20));
    await service.close(sessionId);
    expect(send).not.toHaveBeenCalled();
    expect(events.some((e) => e.kind === 'partial' || e.kind === 'final')).toBe(false);
  });

  it('asks for English in every decode: partial, final and wake word check', async () => {
    const audio = wav('create-a-design.wav');
    const push: string[] = [];
    const a = setup({ transcriber: scripted('Create a design for this brief.', [], push) });
    const { sessionId } = await a.service.open('push');
    await stream(a.service, sessionId, audio);
    expect(a.events.some((e) => e.kind === 'partial')).toBe(true);
    const partials = push.length;
    expect(partials).toBeGreaterThan(0);
    await a.service.close(sessionId);
    expect(finals(a.events)).toHaveLength(1);
    // One more decode for the final text.
    expect(push).toEqual(Array(partials + 1).fill('en'));

    // Speech without the wake word: every decode here is a wake word check.
    const wake: string[] = [];
    const b = setup({ settings: { wakeWord: true }, transcriber: scripted('Create a design for this brief.', [], wake) });
    const w = await b.service.open('wake');
    await stream(b.service, w.sessionId, audio);
    await vi.waitFor(() => expect(wake.length).toBeGreaterThan(0));
    await b.service.close(w.sessionId);
    expect(b.send).not.toHaveBeenCalled();
    expect(new Set(wake)).toEqual(new Set(['en']));
  });

  describe('with another spoken language', () => {
    const settings = { sttLanguage: 'sv', wakeWord: true } as const;
    /** A person speaking Swedish: decoded as English it is `en`, in Swedish `sv`. */
    const swedish = (en: string, sv: string, languages: string[]): Transcriber => ({
      async transcribe(samples, language) {
        languages.push(language);
        return !hasSpeech(samples) ? '' : language === 'sv' ? sv : en;
      },
    });

    it('partial and final decodes ask for it, wake word checks ask for English', async () => {
      const push: string[] = [];
      const a = setup({ settings, transcriber: swedish('Up now to have line.', 'Öppna tavlan.', push) });
      const { sessionId } = await a.service.open('push');
      await stream(a.service, sessionId, wav('create-a-design.wav'));
      const partials = push.length;
      expect(partials).toBeGreaterThan(0);
      await a.service.close(sessionId);
      expect(push).toEqual(Array(partials + 1).fill('sv'));
      expect(a.events).toContainEqual({ kind: 'partial', text: 'Öppna tavlan.' });
      expect(a.send).toHaveBeenCalledWith('Öppna tavlan.');

      const wake: string[] = [];
      const b = setup({ settings, transcriber: swedish('Up now to have line.', 'Öppna tavlan.', wake) });
      const w = await b.service.open('wake');
      await stream(b.service, w.sessionId, wav('create-a-design.wav'));
      await vi.waitFor(() => expect(wake.length).toBeGreaterThan(0));
      await b.service.close(w.sessionId);
      expect(new Set(wake)).toEqual(new Set(['en']));
      expect(b.send).not.toHaveBeenCalled();
    });

    it('each decode carries the limit of the language it asks for: none for the English wake word check', async () => {
      const decodes: string[] = [];
      const transcriber: Transcriber = {
        async transcribe(samples, language, maxTokensPerSecond) {
          decodes.push(`${language} ${maxTokensPerSecond ?? 'default'}`);
          return hasSpeech(samples) ? 'Hey oIDE, agor y bwrdd.' : '';
        },
      };
      const { service, send } = setup({ settings: { sttLanguage: 'cy', wakeWord: true }, transcriber });
      const { sessionId } = await service.open('wake');
      await stream(service, sessionId, wav('hey-oide-open-the-board.wav'));
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith('agor y bwrdd.'));
      await service.close(sessionId);
      expect(new Set(decodes)).toEqual(new Set(['en default', 'cy 20']));
    });

    it('a change applies to the next utterance, never inside one', async () => {
      const current: Partial<OrchestratorSettings> = { sttLanguage: 'sv' };
      const languages: string[] = [];
      const { service, send } = setup({ settings: current, transcriber: scripted('Create a design for this brief.', [], languages) });
      const audio = wav('create-a-design.wav');
      const first = await service.open('push');
      await stream(service, first.sessionId, audio);
      expect(languages.length).toBeGreaterThan(0);
      current.sttLanguage = 'de';
      await service.close(first.sessionId);
      expect(new Set(languages)).toEqual(new Set(['sv']));

      languages.length = 0;
      const second = await service.open('push');
      await stream(service, second.sessionId, audio);
      await service.close(second.sessionId);
      expect(new Set(languages)).toEqual(new Set(['de']));
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('"Hey oIDE, …" in one breath: what is sent is decoded again in it, and the English text is never shown', async () => {
      const languages: string[] = [];
      const { service, events, send } = setup({ settings, transcriber: swedish('Hey oIDE, up now to have line.', 'Hey oIDE, öppna tavlan.', languages) });
      const { sessionId } = await service.open('wake');
      await stream(service, sessionId, wav('hey-oide-open-the-board.wav'));
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send).toHaveBeenCalledWith('öppna tavlan.');
      expect(languages[0]).toBe('en');
      expect(languages.at(-1)).toBe('sv');
      expect(events.filter((e) => e.kind === 'partial' && /up now/.test(e.text))).toEqual([]);
    });

    /**
     * One short stretch of speech whose first check (at 800 ms) hears only "Hey": the wake word is found at the pause,
     * with the whole request in it.
     */
    async function heardAtThePause(o: Partial<OrchestratorSettings>, text: (language: string) => string) {
      const decodes: { language: string; samples: Float32Array }[] = [];
      const transcriber: Transcriber = {
        async transcribe(samples, language) {
          decodes.push({ language, samples });
          return decodes.length === 1 ? 'Hey' : text(language);
        },
      };
      const r = setup({ settings: { wakeWord: true, ...o }, transcriber });
      const { sessionId } = await r.service.open('wake');
      await stream(r.service, sessionId, quiet(500));
      await stream(r.service, sessionId, wav('hey-oide-open-the-board.wav').subarray(VOICE_SAMPLE_RATE * 0.5, VOICE_SAMPLE_RATE));
      await stream(r.service, sessionId, quiet(1100));
      await vi.waitFor(() => expect(r.send).toHaveBeenCalledTimes(1));
      return { ...r, decodes, languages: decodes.map((d) => d.language) };
    }

    it('"Hey oIDE, …" found at its pause: the same audio is decoded again in it, and sent as heard without a wake word', async () => {
      const { events, send, decodes, languages } = await heardAtThePause({ sttLanguage: 'sv' }, (l) => (l === 'sv' ? 'Hej Åjdi, öppna tavlan.' : 'Hey oIDE, up now.'));
      expect(send).toHaveBeenCalledWith('Hej Åjdi, öppna tavlan.');
      expect(languages).toEqual(['en', 'en', 'sv']);
      expect(decodes[2]!.samples).toEqual(decodes[1]!.samples);
      expect(events.some((e) => e.kind === 'partial')).toBe(false);
    });

    it('in English the text of that check is sent, with no second decode', async () => {
      const { send, languages } = await heardAtThePause({}, () => 'Hey oIDE, open the board.');
      expect(send).toHaveBeenCalledWith('open the board.');
      expect(languages).toEqual(['en', 'en']);
    });

    it('"Hey oIDE, …" with a cloud voice: the words it gets are decoded in it too', async () => {
      const { service, send, deps } = setup({ settings, transcriber: swedish('Hey oIDE, up now to have line.', 'Hey oIDE, öppna tavlan.', []) });
      const ask = vi.fn();
      deps.realtime = { provider: () => 'openai-realtime', open: vi.fn(), ask, audio: vi.fn(), close: vi.fn() };
      const { sessionId } = await service.open('wake');
      await stream(service, sessionId, wav('hey-oide-open-the-board.wav'));
      await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
      expect(ask.mock.calls[0]![0]).toBe('öppna tavlan.');
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('a bare "Hey oIDE" matched before the pause, then the pause', () => {
    const settings = { wakeWord: true } as const;
    const heyOide = wav('hey-oide-open-the-board.wav').subarray(VOICE_SAMPLE_RATE * 0.5, VOICE_SAMPLE_RATE * 1.6);
    const request = wav('create-a-design.wav').subarray(VOICE_SAMPLE_RATE * 0.5);
    /** `audio` holds the 10 ms around the clip's loudest sample (within the 16-bit round trip of `voice.audio`). */
    const holds = (audio: Float32Array, clip: Float32Array) => {
      const peak = clip.reduce((best, x, i) => (Math.abs(x) > Math.abs(clip[best]!) ? i : best), 0);
      const mark = clip.subarray(Math.max(0, peak - 80), peak + 80);
      for (let i = 0; i + mark.length <= audio.length; i++) if (mark.every((x, k) => Math.abs(audio[i + k]! - x) < 1 / 16_000)) return true;
      return false;
    };

    interface Decode {
      language: string;
      wake: boolean;
      request: boolean;
    }
    /** Tells the wake word's audio from the request's; `hold` keeps a decode waiting. */
    function speaker(text: (d: Decode) => string, decodes: Decode[] = [], hold?: (d: Decode) => Promise<void> | undefined): Transcriber {
      return {
        async transcribe(samples, language) {
          const d = { language, wake: holds(samples, heyOide), request: holds(samples, request) };
          decodes.push(d);
          await hold?.(d);
          return text(d);
        },
      };
    }
    const english = (d: Decode) => [d.wake && 'Hey oIDE.', d.request && 'Create a design for this brief.'].filter(Boolean).join(' ');
    const lastState = (events: VoiceEvent[]) => events.filter((e) => e.kind === 'state').at(-1)?.state;
    const settle = () => new Promise((r) => setTimeout(r, 20));

    /** Wake session open, "Hey oIDE" said and matched while it is still being said, then its pause. */
    async function sayHeyOide(service: VoiceInService, events: VoiceEvent[]) {
      const { sessionId } = await service.open('wake');
      await stream(service, sessionId, quiet(500));
      await stream(service, sessionId, heyOide);
      await stream(service, sessionId, quiet(300));
      // Matched before the pause (900 ms) has passed.
      expect(lastState(events)).toBe('listening');
      await stream(service, sessionId, quiet(1000));
      await settle();
      return sessionId;
    }

    function cloud(deps: VoiceInDeps) {
      const streamed: Float32Array[] = [];
      const realtime = {
        provider: () => 'openai-realtime' as const,
        open: vi.fn((_id: string, _link: RealtimeLink, initial?: Float32Array[]) => void streamed.push(...(initial ?? []))),
        ask: vi.fn(),
        audio: vi.fn((_id: string, samples: Float32Array) => void streamed.push(samples)),
        close: vi.fn((_id: string, _cancel: boolean) => realtime.open.mock.calls.at(-1)![1].ended()),
      };
      deps.realtime = realtime;
      return { realtime, sent: () => Float32Array.from(streamed.flatMap((c) => [...c])) };
    }

    it('the request that follows within 8 s is sent once, without the wake word', async () => {
      const { service, events, send, track } = setup({ settings, transcriber: speaker(english) });
      const sessionId = await sayHeyOide(service, events);
      expect(lastState(events)).toBe('listening');
      await stream(service, sessionId, quiet(WAKE_LISTEN_MS - 3000));
      await stream(service, sessionId, request);
      await vi.waitFor(() => expect(lastState(events)).toBe('spotting'));
      expect(send.mock.calls).toEqual([['Create a design for this brief.']]);
      expect(finals(events)).toEqual([{ kind: 'final', sessionId, text: 'Create a design for this brief.', sent: true }]);
      expect(track).toHaveBeenCalledTimes(1);
    });

    it('nothing said for 8 s: back to spotting, nothing sent', async () => {
      const { service, events, send } = setup({ settings, transcriber: speaker(english) });
      const sessionId = await sayHeyOide(service, events);
      await stream(service, sessionId, quiet(WAKE_LISTEN_MS - 1000));
      expect(lastState(events)).toBe('listening');
      await stream(service, sessionId, quiet(1500));
      expect(lastState(events)).toBe('spotting');
      // What is said later has no wake word: dropped.
      await stream(service, sessionId, request);
      await settle();
      expect(send).not.toHaveBeenCalled();
    });

    it('noise after it goes back to spotting: it cannot keep the session listening', async () => {
      const { service, events, send } = setup({ settings, transcriber: speaker((d) => (d.wake ? 'Hey oIDE.' : '[coughs]')) });
      const sessionId = await sayHeyOide(service, events);
      expect(lastState(events)).toBe('listening');
      await stream(service, sessionId, request);
      await vi.waitFor(() => expect(lastState(events)).toBe('spotting'));
      expect(send).not.toHaveBeenCalled();
    });

    it('a request that starts while the wake word is still being transcribed is kept whole', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const decodes: Decode[] = [];
      // The first decode is the check that matches; the second is the one at the pause.
      const { service, events, send, deps } = setup({ settings, transcriber: speaker(english, decodes, () => (decodes.length === 2 ? held : undefined)) });
      const { realtime, sent } = cloud(deps);
      const sessionId = await sayHeyOide(service, events);
      expect(decodes).toHaveLength(2);
      const half = VOICE_SAMPLE_RATE;
      await stream(service, sessionId, request.subarray(0, half));
      release();
      await settle();
      await stream(service, sessionId, request.subarray(half));
      await vi.waitFor(() => expect(lastState(events)).toBe('spotting'));
      const audio = sent();
      expect(holds(audio, request.subarray(0, half))).toBe(true);
      expect(holds(audio, request.subarray(half))).toBe(true);
      expect(holds(audio, heyOide)).toBe(false);
      expect(realtime.ask).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('with a cloud voice: the request streams to the provider, and none of the audio of the wake word does', async () => {
      const { service, events, send, deps } = setup({ settings, transcriber: speaker(english) });
      const { realtime, sent } = cloud(deps);
      const sessionId = await sayHeyOide(service, events);
      expect(realtime.open).toHaveBeenCalledTimes(1);
      await stream(service, sessionId, request);
      await vi.waitFor(() => expect(realtime.close).toHaveBeenCalledWith(sessionId, false));
      expect(holds(sent(), request)).toBe(true);
      expect(holds(sent(), heyOide)).toBe(false);
      expect(realtime.ask).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(lastState(events)).toBe('spotting');
    });

    describe('with a cloud voice that turns out not to be available', () => {
      /** A provider still connecting: it keeps the audio, and `fail` hands it back as `RealtimeVoiceService` does. */
      function connecting(deps: VoiceInDeps) {
        const buffered: Float32Array[] = [];
        let link: RealtimeLink | undefined;
        const realtime = {
          provider: () => 'openai-realtime' as const,
          open: vi.fn((_id: string, l: RealtimeLink, initial: Float32Array[] = []) => {
            link = l;
            buffered.push(...initial);
          }),
          ask: vi.fn(),
          audio: vi.fn((_id: string, samples: Float32Array) => void buffered.push(samples)),
          // Not cancelled: the turn waits for the connection, which here only ever fails.
          close: vi.fn((_id: string, cancel: boolean) => {
            if (cancel) link?.ended();
          }),
        };
        deps.realtime = realtime;
        const fail = async () => {
          const audio = buffered.splice(0);
          link!.fallback(audio, 'unreachable');
          await settle();
          return audio;
        };
        return { realtime, fail };
      }

      /** A session that streams to the provider, with nothing said to it yet; `decoded` is the audio transcribed since. */
      async function start(trigger: 'wake' | 'toggle' | 'push') {
        const decoded: Float32Array[] = [];
        const engine = speaker(english);
        const r = setup({ settings, transcriber: { transcribe: (audio, ...rest) => (decoded.push(audio), engine.transcribe(audio, ...rest)) } });
        const c = connecting(r.deps);
        const sessionId = trigger === 'wake' ? await sayHeyOide(r.service, r.events) : (await r.service.open(trigger)).sessionId;
        expect(c.realtime.open).toHaveBeenCalledTimes(1);
        decoded.length = 0;
        /** The wake session waits for the wake word again; the tapped one closed. */
        const over = () => (trigger === 'wake' ? lastState(r.events) === 'spotting' : r.events.some((e) => e.kind === 'closed'));
        return { ...r, ...c, decoded, sessionId, over };
      }

      describe.each(['wake', 'toggle'] as const)('%s session, fallback', (trigger) => {
        it('before the person speaks: the request that follows is sent once', async () => {
          const { service, send, fail, sessionId, over } = await start(trigger);
          await stream(service, sessionId, quiet(1500));
          const handed = await fail();
          expect(handed.length).toBeGreaterThan(0);
          expect(handed.some(hasSpeech)).toBe(false);
          await stream(service, sessionId, quiet(1500));
          await settle();
          expect(over()).toBe(false);
          await stream(service, sessionId, request);
          await vi.waitFor(() => expect(over()).toBe(true));
          expect(send.mock.calls).toEqual([['Create a design for this brief.']]);
        });

        it('and nothing said after it: nothing is sent, and it ends at its usual limit', async () => {
          const { service, send, fail, decoded, sessionId, over } = await start(trigger);
          await stream(service, sessionId, quiet(1500));
          await fail();
          // Counted from when it began to listen, not from the fallback.
          const limit = trigger === 'wake' ? WAKE_LISTEN_MS : TOGGLE_LISTEN_MS;
          await stream(service, sessionId, quiet(limit - 2500));
          await settle();
          expect(over()).toBe(false);
          await stream(service, sessionId, quiet(1500));
          await settle();
          expect(over()).toBe(true);
          expect(decoded).toEqual([]);
          await stream(service, sessionId, request);
          await settle();
          expect(send).not.toHaveBeenCalled();
        });

        it('in the middle of the request: the whole request is sent once', async () => {
          const { service, send, fail, decoded, sessionId, over } = await start(trigger);
          const half = VOICE_SAMPLE_RATE;
          await stream(service, sessionId, request.subarray(0, half));
          await fail();
          await stream(service, sessionId, request.subarray(half));
          await vi.waitFor(() => expect(over()).toBe(true));
          expect(send.mock.calls).toEqual([['Create a design for this brief.']]);
          expect(holds(decoded.at(-1)!, request.subarray(0, half))).toBe(true);
          expect(holds(decoded.at(-1)!, request.subarray(half))).toBe(true);
        });

        it('after the pause that ended the request: the whole request is sent once', async () => {
          const { service, send, fail, decoded, realtime, sessionId, over } = await start(trigger);
          await stream(service, sessionId, request);
          expect(realtime.close).toHaveBeenCalledWith(sessionId, false);
          expect(over()).toBe(false);
          await fail();
          await vi.waitFor(() => expect(over()).toBe(true));
          expect(send.mock.calls).toEqual([['Create a design for this brief.']]);
          expect(decoded).toHaveLength(1);
        });
      });

      describe('while the speech model is checked', () => {
        const text = 'Create a design for this brief.';
        const half = VOICE_SAMPLE_RATE;
        const errors = (events: VoiceEvent[]) => events.filter((e) => e.kind === 'error');

        /** The first half of the request went to the provider, which fell back; the check waits for `answer`. */
        async function checking(trigger: 'wake' | 'toggle' | 'push') {
          const r = await start(trigger);
          await stream(r.service, r.sessionId, request.subarray(0, half));
          let answer!: (installed: boolean) => void;
          const isInstalled = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
          r.deps.model.isInstalled = isInstalled;
          const handed = await r.fail();
          expect(handed.some(hasSpeech)).toBe(true);
          expect(isInstalled).toHaveBeenCalledTimes(1);
          return { ...r, handed, answer: (installed: boolean) => answer(installed) };
        }

        /** `audio` holds `parts` one after the other, sample for sample (within the 16-bit round trip), and starts with them. */
        const startsWith = (audio: Float32Array, parts: Float32Array[]) => {
          const all = Float32Array.from(parts.flatMap((a) => [...a]));
          return audio.length >= all.length && all.every((x, i) => Math.abs(audio[i]! - x) < 1 / 16_000);
        };

        it.each(['wake', 'toggle'] as const)('%s session: speech that arrives then follows the audio handed back, sent once', async (trigger) => {
          const { service, events, send, decoded, sessionId, over, handed, answer } = await checking(trigger);
          const during = request.subarray(half, half + VOICE_SAMPLE_RATE * 0.3);
          expect(hasSpeech(during)).toBe(true);
          await stream(service, sessionId, during);
          answer(true);
          await settle();
          expect(send).not.toHaveBeenCalled();
          await stream(service, sessionId, request.subarray(half + during.length));
          await vi.waitFor(() => expect(over()).toBe(true));
          expect(send.mock.calls).toEqual([[text]]);
          expect(startsWith(decoded.at(-1)!, [...handed, during])).toBe(true);
          expect(errors(events)).toEqual([]);
        });

        it.each(['wake', 'toggle'] as const)('%s session: a pause that completes then ends the whole request, sent once', async (trigger) => {
          const { service, events, send, decoded, sessionId, over, handed, answer } = await checking(trigger);
          // The rest of the request and the quiet after it: longer than the pause that ends it.
          await stream(service, sessionId, request.subarray(half));
          await settle();
          expect(send).not.toHaveBeenCalled();
          expect(over()).toBe(false);
          answer(true);
          await vi.waitFor(() => expect(over()).toBe(true));
          await settle();
          expect(send.mock.calls).toEqual([[text]]);
          expect(startsWith(decoded.at(-1)!, handed)).toBe(true);
          expect(holds(decoded.at(-1)!, request.subarray(half))).toBe(true);
          expect(errors(events)).toEqual([]);
        });

        it('a push let go then: the whole request is sent once', async () => {
          const { service, events, send, decoded, sessionId, over, handed, answer } = await checking('push');
          const during = request.subarray(half);
          await stream(service, sessionId, during);
          await service.close(sessionId);
          expect(send).not.toHaveBeenCalled();
          answer(true);
          await vi.waitFor(() => expect(over()).toBe(true));
          expect(send.mock.calls).toEqual([[text]]);
          expect(startsWith(decoded.at(-1)!, [...handed, during])).toBe(true);
          expect(errors(events)).toEqual([]);
        });

        it.each([true, false])('a push cancelled then sends nothing (model installed: %s)', async (installed) => {
          const { service, events, send, decoded, sessionId, over, answer } = await checking('push');
          await stream(service, sessionId, request.subarray(half));
          await service.close(sessionId, true);
          expect(over()).toBe(true);
          answer(installed);
          await settle();
          expect(send).not.toHaveBeenCalled();
          expect(decoded).toEqual([]);
          expect(errors(events)).toEqual([]);
        });

        it.each(['wake', 'toggle', 'push'] as const)('%s session, model not installed: it ends with the message that says so, and nothing is sent', async (trigger) => {
          const { service, events, send, decoded, sessionId, answer } = await checking(trigger);
          await stream(service, sessionId, request.subarray(half));
          if (trigger === 'push') await service.close(sessionId);
          answer(false);
          await settle();
          expect(errors(events)).toEqual([{ kind: 'error', sessionId: expect.any(String), message: expect.stringContaining('local voice needs the speech model') }]);
          expect(events.filter((e) => e.kind === 'closed')).toEqual([{ kind: 'closed', sessionId, reason: 'ended' }]);
          expect(send).not.toHaveBeenCalled();
          expect(decoded).toEqual([]);
        });
      });
    });

    // Whisper asked for Swedish may write the wake word in a way `matchWakeWord` does not know.
    it.each(['Hey oIDE.', 'Hej Åjdi.'])('with another spoken language the request is decoded in it (the wake word reads "%s" there)', async (wakeInSwedish) => {
      const decodes: Decode[] = [];
      const swedish = (d: Decode) => (d.language !== 'sv' ? english(d) : d.wake ? wakeInSwedish : d.request ? 'Skapa en design.' : '');
      const { service, events, send } = setup({ settings: { ...settings, sttLanguage: 'sv' }, transcriber: speaker(swedish, decodes) });
      const sessionId = await sayHeyOide(service, events);
      expect(send).not.toHaveBeenCalled();
      await stream(service, sessionId, request);
      await vi.waitFor(() => expect(lastState(events)).toBe('spotting'));
      expect(send.mock.calls).toEqual([['Skapa en design.']]);
      const ofRequest = decodes.filter((d) => d.request);
      expect(ofRequest.length).toBeGreaterThan(0);
      expect(new Set(ofRequest.map((d) => d.language))).toEqual(new Set(['sv']));
    });
  });

  it('a new session ends the one before it without sending, and tells its window to close the microphone', async () => {
    const { service, events, send } = setup();
    const a = await service.open('push');
    await stream(service, a.sessionId, wav('create-a-design.wav'));
    await service.open('push');
    expect(send).not.toHaveBeenCalled();
    expect(events).toContainEqual({ kind: 'closed', sessionId: a.sessionId, reason: 'replaced' });
    // Its audio is ignored from then on.
    await stream(service, a.sessionId, wav('create-a-design.wav'));
    expect(send).not.toHaveBeenCalled();
  });

  // The window closes the earlier session first; another window's press only opens its own.
  it.each([true, false])('a new session during the decode: the earlier request is still sent once, and the new one on its own (closed first: %s)', async (closeFirst) => {
    let release!: () => void;
    const loading = new Promise<void>((r) => (release = r));
    const speech = wav('create-a-design.wav').subarray(0, VOICE_SAMPLE_RATE * 1.5);
    const peak = (a: Float32Array) => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    const loudest = peak(speech);
    // The engine loads its model: every decode waits. The second request is said at half the volume, to tell them apart.
    const transcribe = vi.fn(async (samples: Float32Array) => {
      await loading;
      return peak(samples) > loudest * 0.75 ? 'Open the board.' : 'Create a design for this brief.';
    });
    const { service, events, send, track } = setup({ transcriber: { transcribe } });
    // The request, then the pause that ends a tapped one.
    const say = async (sessionId: string, audio: Float32Array) => {
      await stream(service, sessionId, audio);
      await stream(service, sessionId, quiet(1100));
    };
    const first = await service.open('toggle');
    await say(first.sessionId, speech);
    expect(events).toContainEqual({ kind: 'state', sessionId: first.sessionId, state: 'transcribing' });
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));

    if (closeFirst) void service.close(first.sessionId);
    const second = await service.open('toggle');
    expect(events.filter((e) => e.kind === 'closed')).toEqual([{ kind: 'closed', sessionId: first.sessionId, reason: closeFirst ? 'ended' : 'replaced' }]);
    expect(send).not.toHaveBeenCalled();
    await say(second.sessionId, speech.map((x) => x / 2));
    release();
    await vi.waitFor(() => expect(events).toContainEqual({ kind: 'closed', sessionId: second.sessionId, reason: 'ended' }));
    expect(send.mock.calls).toEqual([['Open the board.'], ['Create a design for this brief.']]);
    expect(finals(events)).toHaveLength(2);
    expect(track.mock.calls.map(([p]) => (p as { outcome: string }).outcome)).toEqual(['sent', 'sent']);
  });

  it('a tap with nothing said ends after TOGGLE_LISTEN_MS and closes, and later speech is never sent', async () => {
    const { service, events, send, track, listening } = setup();
    const { sessionId } = await service.open('toggle');
    await stream(service, sessionId, quiet(TOGGLE_LISTEN_MS - 500));
    expect(events).not.toContainEqual(expect.objectContaining({ kind: 'closed' }));
    await stream(service, sessionId, quiet(1000));
    expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' });
    expect(listening).toHaveBeenLastCalledWith(false);
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'toggle', outcome: 'empty' }));
    // Whatever is said minutes later (the window had not closed its microphone yet) goes nowhere.
    await stream(service, sessionId, wav('create-a-design.wav'));
    await new Promise((r) => setTimeout(r, 20));
    expect(send).not.toHaveBeenCalled();
  });

  it('a held push that was tapped counts the no-speech timeout from the tap', async () => {
    const { service, events } = setup();
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, quiet(TOGGLE_LISTEN_MS + 1000));
    expect(events).not.toContainEqual(expect.objectContaining({ kind: 'closed' }));
    await service.tap(sessionId);
    await stream(service, sessionId, quiet(TOGGLE_LISTEN_MS - 500));
    expect(events).not.toContainEqual(expect.objectContaining({ kind: 'closed' }));
    await stream(service, sessionId, quiet(1000));
    expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' });
  });

  it('refuses a session until the model is downloaded; a cloud voice mode with no realtime service is local voice', async () => {
    await expect(setup({ installed: false }).service.open('push')).rejects.toMatchObject({ code: 'needs_model' });
    await expect(setup({ settings: { voiceMode: 'openai-realtime' } }).service.open('push')).resolves.toMatchObject({ sessionId: expect.any(String) });
  });

  it('a push during the speech model download is kept and sent once the model is ready, with no second press', async () => {
    let installed = false;
    let finish!: () => void;
    const download = new Promise<void>((r) => (finish = r));
    const seen: Float32Array[] = [];
    const { service, events, send, deps } = setup({ transcriber: scripted('Create a design for this brief.', seen) });
    deps.model = { ...deps.model, isInstalled: async () => installed, downloading: () => (installed ? undefined : download) };
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, wav('create-a-design.wav'));
    // Let go: the session ends at once (the microphone closes), what was said waits for the model.
    await service.close(sessionId);
    expect(events).toContainEqual({ kind: 'waiting', sessionId });
    expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' });
    expect(send).not.toHaveBeenCalled();
    // No partial transcripts while the model is not there.
    expect(seen).toEqual([]);
    expect(deps.transcriber).not.toHaveBeenCalled();
    installed = true;
    finish();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith('Create a design for this brief.');
    expect(finals(events)).toEqual([{ kind: 'final', sessionId, text: 'Create a design for this brief.', sent: true }]);
    expect(seen.length).toBe(1);
  });

  it('a tap during the download ends at the pause and is sent after it; a failed download reports and sends nothing', async () => {
    let fail!: (err: Error) => void;
    const download = new Promise<void>((_r, j) => (fail = j));
    const { service, events, send, deps } = setup();
    deps.model = { ...deps.model, isInstalled: async () => false, downloading: () => download };
    const { sessionId } = await service.open('toggle');
    await stream(service, sessionId, wav('create-a-design.wav'));
    await vi.waitFor(() => expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' }));
    expect(events).toContainEqual({ kind: 'waiting', sessionId });
    fail(new Error('fetch failed'));
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'error' && /did not download/.test(e.message))).toBe(true));
    expect(send).not.toHaveBeenCalled();
    // With no download under way, a press is refused as before (the first-use offer).
    deps.model = { ...deps.model, downloading: () => undefined };
    await expect(service.open('push')).rejects.toMatchObject({ code: 'needs_model' });
  });

  it('prewarm loads the speech model once it is on this computer, in local voice only', async () => {
    const { service, deps } = setup();
    await service.prewarm();
    expect(deps.transcriber).toHaveBeenCalledTimes(1);
    const cloud = setup({ settings: { voiceMode: 'gemini-live' } });
    await cloud.service.prewarm();
    expect(cloud.deps.transcriber).not.toHaveBeenCalled();
    const missing = setup({ installed: false });
    await missing.service.prewarm();
    expect(missing.deps.transcriber).not.toHaveBeenCalled();
  });

  describe('a push or a tap with no speech in it', () => {
    it.each(['push', 'toggle'] as const)('%s let go: says once that nothing was heard, before the session closes', async (trigger) => {
      const { service, events, send } = setup();
      const { sessionId } = await service.open(trigger);
      await stream(service, sessionId, quiet(1000));
      await service.close(sessionId);
      expect(finals(events)).toEqual([{ kind: 'final', sessionId, text: '', sent: false }]);
      expect(events.findIndex((e) => e.kind === 'final')).toBeLessThan(events.findIndex((e) => e.kind === 'closed'));
      expect(send).not.toHaveBeenCalled();
    });

    it('a tap that runs out of time says so too; Esc and the wake word say nothing', async () => {
      const { service, events } = setup();
      const tap = await service.open('toggle');
      await stream(service, tap.sessionId, quiet(TOGGLE_LISTEN_MS + 500), 500);
      expect(finals(events)).toEqual([{ kind: 'final', sessionId: tap.sessionId, text: '', sent: false }]);
      const esc = await service.open('push');
      await service.close(esc.sessionId, true);
      const wake = await service.open('wake');
      await service.close(wake.sessionId);
      expect(finals(events)).toHaveLength(1);
    });

    it.each([
      ['let go', false, 1],
      ['Esc', true, 0],
    ] as const)('with a cloud voice, %s', async (_name, cancel, said) => {
      const { service, events, deps } = setup();
      let link: RealtimeLink | undefined;
      deps.realtime = { provider: () => 'openai-realtime', open: (_id, l) => (link = l), ask: () => undefined, audio: () => undefined, close: () => link!.ended() };
      const { sessionId } = await service.open('push');
      await stream(service, sessionId, quiet(500));
      await service.close(sessionId, cancel);
      expect(finals(events)).toHaveLength(said);
      expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' });
    });
  });

  describe('a long message', () => {
    const RATE = VOICE_SAMPLE_RATE;
    const PIECE = (RATE * VOICE_UTTERANCE_MAX_MS) / 1000;
    const MARK = 0.95;
    /**
     * Speech whose every second says its own word: `from`, `from + 1`, … (its loudness is the number, and one marked
     * sample in its middle is where the word is). `pauses`: 300 ms of quiet at the end of every ninth second.
     */
    function talk(seconds: number, { from = 0, pauses = false } = {}): Float32Array {
      const out = new Float32Array(seconds * RATE);
      for (let k = 0; k < seconds; k++) {
        const level = 0.1 + (from + k) * 0.0005;
        const loud = pauses && k % 9 === 8 ? RATE * 0.7 : RATE;
        for (let i = 0; i < loud; i++) out[k * RATE + i] = i % 2 ? -level : level;
        out[k * RATE + RATE / 2] = MARK;
      }
      return out;
    }
    /** Every word whose middle is in `samples`, and where the first one is. */
    function hear(samples: Float32Array): { words: number[]; at: number } {
      const words: number[] = [];
      let at = -1;
      for (let i = 0; i < samples.length; i++) {
        if (samples[i]! < 0.9) continue;
        if (at < 0) at = i;
        words.push(Math.round((Math.abs(samples[i + 1] ?? samples[i - 1]!) - 0.1) / 0.0005));
      }
      return { words, at };
    }
    const say = (words: number[]) => words.map((k) => `w${k}`).join(' ');
    const upTo = (n: number, from = 0) => say(Array.from({ length: n }, (_, i) => from + i));
    const listener = (): Transcriber => ({ transcribe: async (samples) => say(hear(samples).words) });
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const states = (events: VoiceEvent[]) => events.flatMap((e) => (e.kind === 'state' ? [e.state] : []));
    const notices = (events: VoiceEvent[]) => events.flatMap((e) => (e.kind === 'notice' ? [e.notice] : []));

    it.each([
      ['no pause at all', false],
      ['short pauses', true],
    ])('10 minutes held, %s: one message after the release, with every sample in it', { timeout: 60_000 }, async (_name, pauses) => {
      const source = talk(600, { pauses });
      /** Where each decode's audio sits in `source`, in decode order (a partial and its piece start at the same sample). */
      const decodes: { from: number; to: number }[] = [];
      const audio: WeakRef<Float32Array>[] = [];
      let wrong = 0;
      const transcriber: Transcriber = {
        async transcribe(samples) {
          const { words, at } = hear(samples);
          audio.push(new WeakRef(samples));
          // A short partial between two words: there is no telling where it sits. Every piece holds words.
          if (!words.length) return '';
          const from = words[0]! * RATE + RATE / 2 - at;
          decodes.push({ from, to: from + samples.length });
          for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]! - (source[from + i] ?? 0)) > 1 / 16_000) wrong++;
          return say(words);
        },
      };
      const { service, events, send, track } = setup({ transcriber });
      const { sessionId } = await service.open('push');
      await stream(service, sessionId, quiet(1000));
      await stream(service, sessionId, source);
      expect(send).not.toHaveBeenCalled();
      expect(states(events)).toEqual(['listening']);

      // What was transcribed is let go of: only the piece being spoken (and its last partial) may still be in memory.
      setFlagsFromString('--expose-gc');
      await settle();
      (runInNewContext('gc') as () => void)();
      const kept = audio.reduce((n, ref) => n + (ref.deref()?.length ?? 0), 0);
      expect(kept).toBeLessThanOrEqual(2 * PIECE);

      await service.close(sessionId);
      expect(send.mock.calls).toEqual([[upTo(600)]]);
      expect(states(events)).toEqual(['listening', 'transcribing', 'idle']);
      expect(finals(events)).toHaveLength(1);
      expect(notices(events)).toEqual([]);
      expect(track.mock.calls).toEqual([[expect.objectContaining({ trigger: 'push', outcome: 'sent' })]]);

      // The pieces follow each other sample by sample, from before the first sound to the last one.
      expect(wrong).toBe(0);
      let end = Math.min(...decodes.map((d) => d.from));
      expect(end).toBeLessThanOrEqual(0);
      const cuts: number[] = [];
      while (end < source.length) {
        const piece = decodes.filter((d) => d.from === end).at(-1);
        expect(piece, `the piece from sample ${end}`).toBeDefined();
        expect(piece!.to - piece!.from).toBeLessThanOrEqual(PIECE);
        end = piece!.to;
        if (end < source.length) cuts.push(end);
      }
      expect(cuts.length).toBeGreaterThanOrEqual(21);
      if (pauses) expect(cuts.filter((c) => source[c] !== 0)).toEqual([]);
    });

    it('shows the last words, and the time spoken from 30 seconds on', async () => {
      const { service, events } = setup({ transcriber: listener() });
      const { sessionId } = await service.open('push');
      await stream(service, sessionId, talk(29));
      expect(events.some((e) => e.kind === 'spoken')).toBe(false);
      await stream(service, sessionId, talk(4, { from: 29 }));
      expect(events.flatMap((e) => (e.kind === 'spoken' ? [e.seconds] : []))).toEqual([30, 31, 32]);
      // Also the words of the piece before this one.
      expect(events.flatMap((e) => (e.kind === 'partial' ? [e.text] : [])).at(-1)).toMatch(/^w0 w1 .* w27 w28 w29 w30/);
      await service.close(sessionId, true);
    });

    describe('with "When I press again"', () => {
      const settings = { tapSend: 'press', startOnPartial: true } as const;

      it.each(['push', 'toggle'] as const)('pauses of 30 seconds do not send, the next press sends one message (opened with %s)', async (trigger) => {
        const { service, events, send, track } = setup({ settings, transcriber: { transcribe: async (a) => (hear(a).words.length ? `${say(hear(a).words)} is all.` : 'Thank you.') } });
        const { sessionId } = await service.open(trigger);
        if (trigger === 'push') await service.tap(sessionId);
        for (const from of [0, 5, 10]) {
          await stream(service, sessionId, talk(5, { from }));
          await stream(service, sessionId, quiet(30_000), 500);
        }
        await settle();
        expect(send).not.toHaveBeenCalled();
        expect(states(events)).toEqual(['listening']);
        await service.close(sessionId);
        expect(send).toHaveBeenCalledTimes(1);
        const text = send.mock.calls[0]![0];
        expect(text.match(/w\d+/g)!.join(' ')).toBe(upTo(15));
        // Pieces of only quiet are not transcribed: Whisper would write words for them.
        expect(text).not.toContain('Thank you.');
        expect(track.mock.calls).toEqual([[expect.objectContaining({ trigger: 'toggle', outcome: 'sent', early: false, length: '30s-2min' })]]);
      });

      it('holding the key still sends on release, and the wake word at a pause', async () => {
        const { service, send } = setup({ settings: { ...settings, startOnPartial: false, wakeWord: true }, transcriber: scripted('Hey oIDE, open the board.') });
        const held = await service.open('push');
        await stream(service, held.sessionId, talk(2));
        await stream(service, held.sessionId, quiet(3000));
        expect(send).not.toHaveBeenCalled();
        await service.close(held.sessionId);
        expect(send).toHaveBeenCalledTimes(1);
        const wake = await service.open('wake');
        await stream(service, wake.sessionId, wav('hey-oide-open-the-board.wav'));
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      });

      it('a tap with nothing said still ends after TOGGLE_LISTEN_MS', async () => {
        const { service, events, send } = setup({ settings });
        const { sessionId } = await service.open('toggle');
        await stream(service, sessionId, quiet(TOGGLE_LISTEN_MS + 500), 500);
        expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' });
        expect(notices(events)).toEqual([]);
        expect(send).not.toHaveBeenCalled();
      });

      it('2 minutes of quiet stop it: the text is sent once, and it says why', async () => {
        const { service, events, send } = setup({ settings, transcriber: listener() });
        const { sessionId } = await service.open('toggle');
        await stream(service, sessionId, talk(3));
        await stream(service, sessionId, quiet(VOICE_DICTATION_QUIET_MS - 1000), 500);
        expect(notices(events)).toEqual([]);
        await stream(service, sessionId, quiet(2000), 500);
        await vi.waitFor(() => expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' }));
        await stream(service, sessionId, talk(3));
        await service.close(sessionId);
        expect(send.mock.calls).toEqual([[upTo(3)]]);
        expect(notices(events)).toEqual(['quiet']);
      });
    });

    it.each(['toggle', 'push'] as const)('15 minutes stop it: the text is sent once, and it says why (%s)', { timeout: 60_000 }, async (trigger) => {
      const { service, events, send, track } = setup({ settings: { tapSend: 'press' }, transcriber: listener() });
      const { sessionId } = await service.open(trigger);
      const minutes = VOICE_MESSAGE_MAX_MS / 60_000;
      await stream(service, sessionId, talk(minutes * 60 + 5), 1000);
      await vi.waitFor(() => expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' }));
      await service.close(sessionId);
      expect(send).toHaveBeenCalledTimes(1);
      const words = send.mock.calls[0]![0].split(' ');
      expect(words.length).toBeGreaterThanOrEqual(minutes * 60);
      expect(words.join(' ')).toBe(upTo(words.length));
      expect(notices(events)).toEqual(['length']);
      expect(track.mock.calls).toEqual([[expect.objectContaining({ trigger, outcome: 'sent', length: '10min+' })]]);
    });

    it('Esc after several minutes sends nothing, also while the end is still being transcribed', async () => {
      const a = setup({ transcriber: listener() });
      const held = await a.service.open('push');
      await stream(a.service, held.sessionId, talk(200), 500);
      await a.service.close(held.sessionId, true);
      await settle();
      expect(a.send).not.toHaveBeenCalled();
      expect(finals(a.events)).toEqual([]);
      expect(a.track.mock.calls).toEqual([[expect.objectContaining({ outcome: 'cancelled', length: '2-10min' })]]);

      let release!: () => void;
      const slow = new Promise<void>((r) => (release = r));
      const b = setup({ transcriber: { transcribe: async (x) => (await slow, say(hear(x).words)) } });
      const second = await b.service.open('push');
      await stream(b.service, second.sessionId, talk(60), 500);
      const letGo = b.service.close(second.sessionId);
      await b.service.close(second.sessionId, true);
      release();
      await letGo;
      expect(b.send).not.toHaveBeenCalled();
      expect(finals(b.events)).toEqual([]);
      expect(b.track.mock.calls).toEqual([[expect.objectContaining({ outcome: 'cancelled' })]]);
    });

    /** Fails `times` times for the piece (or partial) that holds word 40. */
    function failing(times: number) {
      let left = times;
      const transcribe = vi.fn(async (samples: Float32Array) => {
        const { words } = hear(samples);
        if (words.includes(40) && left-- > 0) throw new Error('The speech helper exited.');
        return say(words);
      });
      return { transcribe };
    }

    it('a piece that fails twice leaves a marked gap and says so; the rest is sent', async () => {
      const { service, events, send } = setup({ transcriber: failing(Infinity) });
      const { sessionId } = await service.open('push');
      await stream(service, sessionId, talk(90));
      expect(notices(events)).toEqual(['gap']);
      expect(states(events)).toEqual(['listening']);
      await service.close(sessionId);
      expect(send.mock.calls).toEqual([[`${upTo(28)} ${VOICE_GAP_MARK} ${upTo(34, 56)}`]]);
      expect(events.some((e) => e.kind === 'error')).toBe(false);
    });

    it('a piece that fails once is tried again: nothing is lost', async () => {
      const { service, events, send, deps } = setup();
      // The first decode of the whole piece fails, not a partial.
      let failed = false;
      deps.transcriber = async () => ({
        transcribe: async (samples) => {
          if (!failed && samples.length === PIECE) {
            failed = true;
            throw new Error('The speech helper exited.');
          }
          return say(hear(samples).words);
        },
      });
      const { sessionId } = await service.open('push');
      await stream(service, sessionId, talk(40));
      await service.close(sessionId);
      expect(failed).toBe(true);
      expect(send.mock.calls).toEqual([[upTo(40)]]);
      expect(notices(events)).toEqual([]);
    });

    it('nothing could be transcribed: an error and no message', async () => {
      const { service, events, send } = setup({ transcriber: { transcribe: () => Promise.reject(new Error('The speech helper exited.')) } });
      const { sessionId } = await service.open('push');
      await stream(service, sessionId, talk(40));
      await service.close(sessionId);
      expect(send).not.toHaveBeenCalled();
      expect(events).toContainEqual({ kind: 'error', sessionId, message: 'The speech helper exited.' });
    });

    it('a cancel word reaches a running countdown while the person dictates', async () => {
      const { service, deps } = setup({ settings: { tapSend: 'press' }, transcriber: { transcribe: async (a) => (hear(a).words.includes(35) ? 'please cancel' : 'and then') } });
      const heard = vi.fn();
      deps.heard = heard;
      const { sessionId } = await service.open('toggle');
      await stream(service, sessionId, talk(34));
      expect(heard).not.toHaveBeenCalledWith('please cancel');
      await stream(service, sessionId, talk(3, { from: 34 }));
      expect(heard).toHaveBeenCalledWith('please cancel');
      await service.close(sessionId, true);
    });

    describe('with a cloud voice and "When I press again"', () => {
      function cloud(o: { installed?: boolean } = {}) {
        const r = setup({ settings: { tapSend: 'press', voiceMode: 'openai-realtime' }, transcriber: listener(), ...o });
        const streamed: Float32Array[] = [];
        const realtime = {
          provider: () => 'openai-realtime' as const,
          open: vi.fn((_id: string, _link: RealtimeLink, initial: Float32Array[] = []) => void streamed.push(...initial)),
          ask: vi.fn(),
          audio: vi.fn((_id: string, samples: Float32Array) => void streamed.push(samples)),
          close: vi.fn((_id: string, _cancel: boolean) => realtime.open.mock.calls.at(-1)![1].ended()),
        };
        r.deps.realtime = realtime;
        const sent = () => streamed.reduce((n, a) => n + a.length, 0);
        return { ...r, realtime, sent };
      }

      it.each(['push', 'toggle'] as const)('a tapped dictation (opened with %s) sends no audio to the provider, and one message to the orchestrator', async (trigger) => {
        const { service, send, realtime } = cloud();
        const { sessionId } = await service.open(trigger);
        if (trigger === 'push') {
          // The key is still down: it is not known yet that this is a tap.
          await stream(service, sessionId, talk(1).subarray(0, RATE * 0.2));
          const tapped = service.tap(sessionId);
          await stream(service, sessionId, talk(1).subarray(RATE * 0.2));
          await tapped;
        } else await stream(service, sessionId, talk(1));
        await stream(service, sessionId, talk(3, { from: 1 }));
        await stream(service, sessionId, quiet(30_000), 500);
        await stream(service, sessionId, talk(4, { from: 4 }));
        expect(send).not.toHaveBeenCalled();
        await service.close(sessionId);
        expect(send.mock.calls).toEqual([[upTo(8)]]);
        expect(realtime.open).not.toHaveBeenCalled();
        expect(realtime.audio).not.toHaveBeenCalled();
        expect(realtime.ask).not.toHaveBeenCalled();
      });

      it('a held key streams from its first sample on, once it is known that it is held', async () => {
        const { service, send, realtime, sent } = cloud();
        const { sessionId } = await service.open('push');
        await stream(service, sessionId, talk(1).subarray(0, RATE * 0.4));
        expect(realtime.open).not.toHaveBeenCalled();
        service.hold(sessionId);
        expect(sent()).toBe(RATE * 0.4);
        await stream(service, sessionId, talk(2));
        expect(sent()).toBe(RATE * 2.4);
        await service.close(sessionId);
        expect(realtime.close).toHaveBeenCalledWith(sessionId, false);
        expect(send).not.toHaveBeenCalled();
      });

      it('let go before that: it was a hold; Esc before that: nothing is streamed', async () => {
        const a = cloud();
        const held = await a.service.open('push');
        await stream(a.service, held.sessionId, talk(1));
        await a.service.close(held.sessionId);
        expect(a.sent()).toBe(RATE);
        expect(a.realtime.close).toHaveBeenCalledWith(held.sessionId, false);

        const b = cloud();
        const esc = await b.service.open('push');
        await stream(b.service, esc.sessionId, talk(1));
        await b.service.close(esc.sessionId, true);
        expect(b.realtime.open).not.toHaveBeenCalled();
        expect(b.events).toContainEqual({ kind: 'closed', sessionId: esc.sessionId, reason: 'ended' });
      });

      it('without the speech model a tap is refused, so the window offers the download; a held key works', async () => {
        const { service, events, realtime } = cloud({ installed: false });
        await expect(service.open('toggle')).rejects.toMatchObject({ code: 'needs_model' });
        const { sessionId } = await service.open('push');
        await expect(service.tap(sessionId)).rejects.toMatchObject({ code: 'needs_model' });
        expect(events).toContainEqual({ kind: 'closed', sessionId, reason: 'ended' });
        expect(realtime.open).not.toHaveBeenCalled();
        const held = await service.open('push');
        service.hold(held.sessionId);
        expect(realtime.open).toHaveBeenCalledTimes(1);
      });
    });
  });

  it('a failed send is reported, not retried', async () => {
    const { service, events, send } = setup();
    send.mockRejectedValueOnce(new Error('Add a project first'));
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, wav('create-a-design.wav'));
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({ kind: 'error', sessionId, message: 'Add a project first' });
  });
});

/**
 * The real engine, when a Whisper model is on this computer: `OIDE_STT_MODEL_DIR` holds `<size>-encoder.int8.onnx`,
 * `<size>-decoder.int8.onnx` and `<size>-tokens.txt` (wiki voice-in.md › Manual checks). Skipped otherwise: tests
 * never download.
 */
const modelDir = process.env.OIDE_STT_MODEL_DIR;
const size = ['tiny', 'base', 'small'].find((s) => modelDir && existsSync(join(modelDir, `${s}-encoder.int8.onnx`)));
describe.skipIf(!size)('VoiceInService with the on-device Whisper model', () => {
  let t: WhisperTranscriber;
  beforeAll(async () => {
    t = await loadWhisper(
      {
        encoder: join(modelDir!, `${size}-encoder.int8.onnx`),
        decoder: join(modelDir!, `${size}-decoder.int8.onnx`),
        tokens: join(modelDir!, `${size}-tokens.txt`),
      },
      4,
    );
  }, 60_000);

  it('transcribes the recorded fixture and sends it once', async () => {
    const { service, send } = setup({ transcriber: t });
    const { sessionId } = await service.open('push');
    await stream(service, sessionId, wav('create-a-design.wav'));
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatch(/create a design for this brief/i);
  }, 60_000);

  it('a message longer than one piece: every sentence of it is in the one message', async () => {
    const { service, events, send } = setup({ transcriber: t });
    const { sessionId } = await service.open('push');
    // Two sentences in turn, each with 2 s of quiet, for more than a minute: at least two cuts. (Whisper writes the very
    // same sentence, said over and over, only once.)
    const both = [wav('create-a-design.wav'), wav('hey-oide-open-the-board.wav')];
    const times = 9;
    for (let i = 0; i < times; i++) for (const audio of both) await stream(service, sessionId, audio, 500);
    await service.close(sessionId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.kind === 'notice')).toBe(false);
    const text = send.mock.calls[0]![0];
    expect(text.match(/create a design for this brief/gi), text).toHaveLength(times);
    expect(text.match(/open the board/gi), text).toHaveLength(times);
  }, 120_000);

  // An unsupported code gives empty text and no error, so only the language the engine reports shows it was taken.
  it('decodes in every offered language: the engine reports the code it was asked for', async () => {
    // Short quiet: what is said does not matter, and each decode stays quick.
    const audio = quiet(200);
    const reported: Record<string, string> = {};
    for (const { code } of STT_LANGUAGES) reported[code] = (await t.decode(audio, code)).language;
    expect(reported).toEqual(Object.fromEntries(STT_LANGUAGES.map(({ code }) => [code, code])));
    // The check can fail: a code Whisper does not know is reported as none.
    expect((await t.decode(audio, 'xx' as SttLanguage)).language).toBe('');
  }, 300_000);
});

describe('VoiceInService: a browser tab owns its session (web mode)', () => {
  function tab(id: string) {
    const told = new Set<() => void>();
    return {
      id,
      onGone: (fn: () => void) => {
        told.add(fn);
        return () => void told.delete(fn);
      },
      /** The tab was closed, or its connection dropped. */
      go: () => [...told].forEach((fn) => fn()),
      watched: () => told.size,
    };
  }
  const closed = (events: VoiceEvent[]) => events.filter((e) => e.kind === 'closed').map((e) => [e.sessionId, e.reason]);
  const speech = () => wav('create-a-design.wav');

  it('sends with the id of the tab, and stops watching it after', async () => {
    const { service, send } = setup();
    const a = tab('a');
    const { sessionId } = await service.open('push', a);
    await stream(service, sessionId, speech());
    await service.close(sessionId);
    expect(send.mock.calls).toEqual([['Create a design for this brief.', 'a']]);
    expect(a.watched()).toBe(0);
  });

  it('a tab that goes away while it listens ends the session, and nothing is sent', async () => {
    const { service, events, send } = setup();
    for (const trigger of ['push', 'toggle', 'wake'] as const) {
      const a = tab('a');
      const { sessionId } = await service.open(trigger, a);
      // Speech, and no pause yet that would end a tap.
      await stream(service, sessionId, speech().subarray(0, VOICE_SAMPLE_RATE));
      a.go();
      expect(closed(events).at(-1), trigger).toEqual([sessionId, 'ended']);
      await service.close(sessionId);
      await new Promise((r) => setTimeout(r, 20));
      expect(a.watched()).toBe(0);
    }
    expect(send).not.toHaveBeenCalled();
    expect(finals(events).filter((e) => e.kind === 'final' && e.sent)).toEqual([]);
  });

  it('one that goes while its words are transcribed: they are dropped too', async () => {
    let decode!: () => void;
    const { service, send, events } = setup({
      transcriber: {
        transcribe: async () => {
          await new Promise<void>((r) => (decode = r));
          return 'Create a design for this brief.';
        },
      },
    });
    const a = tab('a');
    const { sessionId } = await service.open('push', a);
    // Under a second of quiet at the end: no decode has begun before the key goes up.
    service.audio(sessionId, Buffer.from(floatToPcm16(speech().subarray(0, VOICE_SAMPLE_RATE * 2))).toString('base64'));
    const done = service.close(sessionId);
    await vi.waitFor(() => expect(decode).toBeTypeOf('function'));
    a.go();
    decode();
    await vi.waitFor(async () => {
      decode();
      await Promise.race([done, new Promise((_r, j) => setTimeout(() => j(new Error('not yet')), 5))]);
    });
    expect(send).not.toHaveBeenCalled();
    expect(events.some((e) => e.kind === 'final' && e.sent)).toBe(false);
    expect(a.watched()).toBe(0);
  });

  it('one that goes while its words are kept for the speech model: they are dropped too', async () => {
    let installed = false;
    let finish!: () => void;
    const download = new Promise<void>((r) => (finish = r));
    const { service, send, events, deps } = setup();
    deps.model = { ...deps.model, isInstalled: async () => installed, downloading: () => (installed ? undefined : download) };
    const a = tab('a');
    const { sessionId } = await service.open('push', a);
    await stream(service, sessionId, speech());
    await service.close(sessionId);
    expect(events).toContainEqual({ kind: 'waiting', sessionId });
    expect(a.watched()).toBe(1);
    a.go();
    installed = true;
    finish();
    await vi.waitFor(() => expect(a.watched()).toBe(0));
    expect(send).not.toHaveBeenCalled();
  });

  it('one that goes while the session is being opened gets none', async () => {
    const { service, deps, events } = setup();
    const a = tab('a');
    deps.model = {
      ...deps.model,
      isInstalled: async () => {
        a.go();
        return true;
      },
    };
    await expect(service.open('push', a)).rejects.toMatchObject({ code: 'unavailable' });
    expect(events).toEqual([]);
    expect(a.watched()).toBe(0);
  });

  it('the wake word listens in the tab used last; a press takes over from any tab', async () => {
    const { service, deps, events } = setup();
    const a = tab('a');
    const b = tab('b');
    let active = a;
    deps.activeTab = () => active;
    const first = await service.open('wake', a);
    // B opens in the background: A goes on listening.
    await expect(service.open('wake', b)).rejects.toMatchObject({ code: 'conflict' });
    expect(closed(events)).toEqual([]);
    expect(b.watched()).toBe(0);
    // The person goes to B.
    active = b;
    const second = await service.open('wake', b);
    expect(closed(events)).toEqual([[first.sessionId, 'replaced']]);
    // The same tab may always start again.
    active = a;
    const third = await service.open('wake', b);
    expect(closed(events).at(-1)).toEqual([second.sessionId, 'replaced']);
    // A press in another tab, and then no wake word may cut it off, not even in the tab used last.
    const push = await service.open('push', a);
    expect(closed(events).at(-1)).toEqual([third.sessionId, 'replaced']);
    active = b;
    await expect(service.open('wake', b)).rejects.toMatchObject({ code: 'conflict' });
    await service.close(push.sessionId, true);
    await expect(service.open('wake', b)).resolves.toMatchObject({ sessionId: expect.any(String) });
  });
});
