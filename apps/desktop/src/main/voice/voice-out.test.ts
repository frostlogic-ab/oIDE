import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, notificationsPausedUntil, pcm16ToFloat, Settings, type OrchestratorSettings, type VoiceOutEvent } from '@oide/protocol';
import type { KokoroPaths, Synthesizer } from './kokoro.js';
import type { BrowserTab } from '../context.js';
import { TAB_GRACE_MS, VOICE_FAILED_MESSAGE, VoiceOutService, type VoiceOutDeps } from './voice-out.js';

const PATHS: KokoroPaths = { model: 'm', voices: 'v', tokens: 't', lexicons: { us: 'us', gb: 'gb' }, dir: 'd' };

/** A scripted Kokoro: each sentence becomes one sample per character (its text is kept to check the order). */
function harness(opts: { settings?: Partial<OrchestratorSettings>; installed?: boolean; delays?: Record<string, number>; relay?: (text: string) => boolean; downloading?: () => Promise<void> | undefined; isInstalled?: () => boolean; fails?: (text: string) => boolean; silent?: boolean; paused?: () => boolean; activeTab?: VoiceOutDeps['activeTab']; now?: () => number } = {}) {
  let settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...opts.settings };
  const events: VoiceOutEvent[] = [];
  const spoken: Array<{ text: string; speaker: number; speed: number }> = [];
  const lines: Array<{ source: string; outcome: string }> = [];
  const stops: string[] = [];
  const loads: string[] = [];
  const logs: Array<[string, unknown]> = [];
  /** Sentences whose synthesis waits for `release(text)`. */
  const held = new Map<string, () => void>();
  const synth: Synthesizer = {
    async synthesize(text, speaker, speed) {
      spoken.push({ text, speaker, speed });
      if (opts.delays?.[text] === -1) await new Promise<void>((r) => held.set(text, r));
      else if (opts.delays?.[text]) await new Promise((r) => setTimeout(r, opts.delays![text]));
      if (opts.fails?.(text)) throw new Error('TTS settlement failed');
      return { samples: new Float32Array(opts.silent ? 0 : text.length).fill(0.25), sampleRate: 24_000 };
    },
  };
  const deps: VoiceOutDeps = {
    settings: () => settings,
    model: {
      isInstalled: async () => opts.isInstalled?.() ?? opts.installed ?? true,
      paths: () => PATHS,
      status: async () => ({ model: 'kokoro-v1', label: 'Kokoro voice', bytes: 1, installed: opts.isInstalled?.() ?? opts.installed ?? true }),
      ...(opts.downloading ? { downloading: opts.downloading } : {}),
    },
    synthesizer: async (_p, accent) => {
      loads.push(accent);
      return synth;
    },
    emit: (e) => events.push(e),
    ...(opts.relay ? { relay: opts.relay } : {}),
    ...(opts.paused ? { paused: opts.paused } : {}),
    ...(opts.activeTab ? { activeTab: opts.activeTab } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    trackLine: (p) => lines.push(p),
    trackStop: (p) => stops.push(p.by),
    log: (message, detail) => logs.push([message, detail]),
  };
  const service = new VoiceOutService(deps);
  const audio = () => events.filter((e): e is Extract<VoiceOutEvent, { kind: 'audio' }> => e.kind === 'audio');
  return {
    service,
    events,
    spoken,
    lines,
    stops,
    loads,
    logs,
    audio,
    errors: () => events.filter((e) => e.kind === 'error'),
    release: (text: string) => held.get(text)?.(),
    set: (patch: Partial<OrchestratorSettings>) => (settings = { ...settings, ...patch }),
    /** Let the queue run. */
    settle: () => vi.waitFor(() => expect(service['pumping']).toBe(false)),
  };
}

describe('VoiceOutService', () => {
  it('say queues lines and speaks them in order, sentence by sentence, even when one is slow to make', async () => {
    const h = harness({ delays: { 'First line, a slow one.': 30 } });
    expect(await h.service.say('First line, a slow one.')).toEqual({ spoken: true });
    expect(await h.service.say('Second. Two sentences here!')).toEqual({ spoken: true });
    expect(await h.service.say('Third.')).toEqual({ spoken: true });
    await h.settle();

    expect(h.spoken.map((s) => s.text)).toEqual(['First line, a slow one.', 'Second.', 'Two sentences here!', 'Third.']);
    const audio = h.audio();
    // One audio event per sentence, in order; `last` closes each line.
    expect(audio.map((a) => [a.id, a.last])).toEqual([
      ['s1', true],
      ['s2', false],
      ['s2', true],
      ['s3', true],
    ]);
    expect(pcm16ToFloat(Buffer.from(audio[0]!.pcm, 'base64')).length).toBe('First line, a slow one.'.length);
    // Settings › Orchestrator's voice (Heart, speaker 3) and speed; the American lexicon.
    expect(h.spoken[0]).toMatchObject({ speaker: 3, speed: 1 });
    expect(h.loads[0]).toBe('us');
    expect(h.service.speaking).toBe(true);

    for (const id of ['s1', 's2', 's3']) h.service.played(id);
    expect(h.service.speaking).toBe(false);
    expect(h.lines).toEqual([
      { source: 'say', outcome: 'played', latency: expect.any(String) },
      { source: 'say', outcome: 'played', latency: expect.any(String) },
      { source: 'say', outcome: 'played', latency: expect.any(String) },
    ]);
  });

  it('uses the picked voice, its speed and its accent', async () => {
    const h = harness({ settings: { voice: { id: 'bm_george', speed: 1.1 } } });
    await h.service.say('Hello there.');
    await h.settle();
    expect(h.spoken[0]).toMatchObject({ speaker: 26, speed: 1.1 });
    expect(h.loads).toEqual(['gb']);
  });

  it('barge-in stops playback at once: the stop goes out, waiting lines are dropped and late audio is not sent', async () => {
    const h = harness({ delays: { 'Second sentence.': -1 } });
    await h.service.say('First sentence. Second sentence.');
    await h.service.say('Never spoken.');
    await vi.waitFor(() => expect(h.spoken.map((s) => s.text)).toContain('Second sentence.'));
    // The first sentence is already playing in the window.
    expect(h.audio().map((a) => a.id)).toEqual(['s1']);

    expect(h.service.bargeIn()).toBe(true);
    expect(h.events.at(-1)).toEqual({ kind: 'stop', reason: 'barge-in' });
    expect(h.service.speaking).toBe(false);

    h.release('Second sentence.');
    await h.settle();
    expect(h.audio().map((a) => a.id)).toEqual(['s1']);
    expect(h.spoken.map((s) => s.text)).not.toContain('Never spoken.');
    expect(h.stops).toEqual(['barge-in']);
    expect(h.lines.map((l) => l.outcome)).toEqual(['stopped', 'stopped']);

    // Nothing speaking: barge-in does nothing and sends no stop.
    expect(h.service.bargeIn()).toBe(false);
    expect(h.events.filter((e) => e.kind === 'stop')).toHaveLength(1);
  });

  it('a later line is spoken after a stop', async () => {
    const h = harness();
    await h.service.say('One.');
    await h.settle();
    h.service.stop('esc');
    await h.service.say('Two.');
    await h.settle();
    expect(h.audio().map((a) => a.id)).toEqual(['s1', 's2']);
    expect(h.stops).toEqual(['esc']);
  });

  it('speaks a reply cut to its first two sentences when speak replies is on', async () => {
    const h = harness();
    await h.service.reply('I created the design. Its agent is asking about colours. Here is a long third sentence that stays in the panel.');
    await h.settle();
    expect(h.spoken.map((s) => s.text)).toEqual(['I created the design.', 'Its agent is asking about colours.']);
  });

  it('with speak replies off, only say lines are spoken', async () => {
    const h = harness({ settings: { speakReplies: false } });
    await h.service.reply('The whole reply. Not spoken.');
    await h.service.say('Working on it.');
    await h.service.reply('Another reply.');
    await h.settle();
    expect(h.spoken.map((s) => s.text)).toEqual(['Working on it.']);
  });

  it('speaks nothing without a voice or in a cloud voice mode, and says why', async () => {
    const none = harness({ settings: { voice: null } });
    expect(await none.service.say('Hi.')).toEqual({ spoken: false, reason: 'no-voice' });
    await none.service.reply('Hi.');
    const cloud = harness({ settings: { voiceMode: 'openai-realtime' } });
    expect(await cloud.service.say('Hi.')).toEqual({ spoken: false, reason: 'cloud-voice' });
    expect([...none.spoken, ...cloud.spoken]).toEqual([]);
  });

  it('in a cloud voice mode, a say line goes to the connected cloud voice (wiki realtime-voice.md)', async () => {
    const relayed: string[] = [];
    let connected = true;
    const cloud = harness({ settings: { voiceMode: 'gemini-live' }, relay: (t) => connected && relayed.push(t) > 0 });
    expect(await cloud.service.say('Merging the login branch now.')).toEqual({ spoken: true });
    connected = false;
    expect(await cloud.service.say('Hi.')).toEqual({ spoken: false, reason: 'cloud-voice' });
    expect(relayed).toEqual(['Merging the login branch now.']);
    expect(cloud.spoken).toEqual([]);
  });

  it('offers the model download when a line cannot be spoken for lack of it', async () => {
    const h = harness({ installed: false });
    expect(await h.service.say('Hi.')).toEqual({ spoken: false, reason: 'needs-model' });
    await h.service.reply('A reply.');
    expect(h.events.filter((e) => e.kind === 'needs-model')).toHaveLength(2);
    expect(h.spoken).toEqual([]);
    expect(h.lines.map((l) => [l.source, l.outcome])).toEqual([
      ['say', 'needs-model'],
      ['reply', 'needs-model'],
    ]);
  });

  it("offers no download for a countdown's line with Speak replies off, and still does for the orchestrator's own say", async () => {
    const h = harness({ installed: false, settings: { speakReplies: false } });
    const offers = () => h.events.filter((e) => e.kind === 'needs-model').length;
    expect(await h.service.say('Approve "Fix login" for work', 'oide')).toEqual({ spoken: false, reason: 'needs-model' });
    expect(offers()).toBe(0);
    expect(h.lines).toMatchObject([{ source: 'say', outcome: 'needs-model' }]);
    await h.service.say('Looking at the board.');
    expect(offers()).toBe(1);
    h.set({ speakReplies: true });
    await h.service.say('Approve "Fix login" for work', 'oide');
    expect(offers()).toBe(2);
  });

  it('reads Markdown, code and links as speech', async () => {
    const h = harness();
    await h.service.say('Opened **3 PRs** in `oIDE`: see [the board](https://example.com/b).');
    await h.settle();
    expect(h.spoken.map((s) => s.text)).toEqual(['Opened three P R in o I D E: see the board.']);
  });

  it('acks a voice request with the earcon', () => {
    const h = harness();
    h.service.ack();
    expect(h.events).toEqual([{ kind: 'ack' }]);
  });

  describe('a line that fails', () => {
    const LOGGED = ['voice line failed', 'TTS settlement failed'];

    it('tells the person once, in plain words, while every failure is logged with its reason and tracked', async () => {
      const h = harness({ fails: () => true });
      for (const text of ['One.', 'Two.', 'Three.']) await h.service.say(text);
      await h.settle();
      expect(h.spoken.map((s) => s.text)).toEqual(['One.', 'Two.', 'Three.']);
      expect(h.errors()).toEqual([{ kind: 'error', message: VOICE_FAILED_MESSAGE }]);
      expect(VOICE_FAILED_MESSAGE).not.toContain('TTS settlement failed');
      expect(h.logs).toEqual([LOGGED, LOGGED, LOGGED]);
      expect(h.lines.map((l) => l.outcome)).toEqual(['failed', 'failed', 'failed']);
    });

    it('tells the person again when a line fails after one that was spoken', async () => {
      const h = harness({ fails: (text) => text.startsWith('Bad') });
      for (const text of ['Bad one.', 'Good.', 'Bad two.']) await h.service.say(text);
      await h.settle();
      expect(h.events.map((e) => e.kind)).toEqual(['error', 'audio', 'error']);
    });

    it('stays quiet when lines keep failing after their first sentence', async () => {
      const h = harness({ fails: (text) => text.startsWith('Bad') });
      await h.service.say('Good. Bad one.');
      await h.service.say('Good. Bad two.');
      await h.settle();
      expect(h.events.map((e) => e.kind)).toEqual(['audio', 'error', 'end', 'audio', 'end']);
    });

    describe('after its first sentence', () => {
      const failed = async () => {
        const h = harness({ fails: (text) => text.startsWith('Bad') });
        await h.service.say('Good. Bad one.');
        await h.settle();
        return h;
      };

      it('ends the line in the window, and is quiet once the window has played what it got', async () => {
        const h = await failed();
        expect(h.events.at(-1)).toEqual({ kind: 'end', id: 's1' });
        // The first sentence still plays.
        expect(h.service.speaking).toBe(true);
        h.service.played('s1');
        expect(h.service.speaking).toBe(false);
        expect((await h.service.status()).speaking).toBe(false);
        expect(h.lines.map((l) => l.outcome)).toEqual(['failed']);

        // An announcement (core.ts: only while it is quiet) is spoken again.
        await h.service.reply('Voice is ready.');
        await h.settle();
        expect(h.audio().map((a) => a.id)).toEqual(['s1', 's2']);
      });

      it('a barge-in while the first sentence plays silences it, and the line is tracked once, as failed', async () => {
        const h = await failed();
        expect(h.service.bargeIn()).toBe(true);
        expect(h.events.at(-1)).toEqual({ kind: 'stop', reason: 'barge-in' });
        expect(h.service.speaking).toBe(false);
        expect(h.stops).toEqual(['barge-in']);
        h.service.played('s1');
        expect(h.lines.map((l) => l.outcome)).toEqual(['failed']);
      });

      it('a line that fails on its first sentence sends no end: the window has nothing of it', async () => {
        const h = harness({ fails: () => true });
        await h.service.say('Bad one.');
        await h.settle();
        expect(h.events.map((e) => e.kind)).toEqual(['error']);
        expect(h.service.speaking).toBe(false);
      });
    });

    it.each(['barge-in', 'esc'] as const)('emits nothing when it fails after a stop (%s)', async (reason) => {
      const h = harness({ delays: { 'Slow.': -1 }, fails: () => true });
      await h.service.say('Slow.');
      await vi.waitFor(() => expect(h.spoken).toHaveLength(1));
      h.service.stop(reason);
      h.release('Slow.');
      await h.settle();
      expect(h.events).toEqual([{ kind: 'stop', reason }]);
      expect(h.logs).toEqual([]);
      expect(h.lines.map((l) => l.outcome)).toEqual(['stopped']);
    });
  });

  describe('while notifications are paused (Do not disturb)', () => {
    it('says nothing, plays no earcon and sends no event; once the end time passes the next line is spoken', async () => {
      const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: { snoozedUntil: 5_000 } }, permissions: {}, ui: {} });
      let now = 1_000;
      const h = harness({ paused: () => notificationsPausedUntil(settings.agents.notifications, now) !== undefined });
      expect(await h.service.say('Creating the design.')).toEqual({ spoken: false, reason: 'paused' });
      await h.service.reply('The design is ready.');
      h.service.ack();
      await h.settle();
      expect(h.events).toEqual([]);
      expect(h.spoken).toEqual([]);
      expect(h.lines).toEqual([]);

      now = 5_000;
      expect(await h.service.say('The checks passed.')).toEqual({ spoken: true });
      await h.settle();
      expect(h.audio().map((a) => a.last)).toEqual([true]);
      expect(h.spoken.map((s) => s.text)).toEqual(['The checks passed.']);
    });

    it('offers no model download, and hands the cloud voice no line', async () => {
      const missing = harness({ installed: false, paused: () => true });
      expect(await missing.service.say('Hi.')).toEqual({ spoken: false, reason: 'paused' });
      await missing.service.reply('Hi.');
      expect(missing.events).toEqual([]);
      const relay = vi.fn(() => true);
      const cloud = harness({ settings: { voiceMode: 'openai-realtime' }, relay, paused: () => true });
      expect(await cloud.service.say('Hi.')).toEqual({ spoken: false, reason: 'paused' });
      expect(relay).not.toHaveBeenCalled();
    });

    it('a pause that starts while a line is on its way in still silences it', async () => {
      let paused = false;
      const h = harness({ paused: () => paused });
      const said = h.service.say('Creating the design.');
      const replied = h.service.reply('The design is ready.');
      paused = true;
      h.service.stop('paused');
      expect(await said).toEqual({ spoken: false, reason: 'paused' });
      await replied;
      await h.settle();
      expect(h.events).toEqual([]);
    });

    it('starting one stops what is being said at once', async () => {
      const h = harness();
      await h.service.say('A long answer.');
      await h.settle();
      expect(h.service.stop('paused')).toBe(true);
      expect(h.events.at(-1)).toEqual({ kind: 'stop', reason: 'paused' });
      expect(h.stops).toEqual(['paused']);
      expect(h.service.speaking).toBe(false);
    });

    it('check still makes audio and prewarm still loads the voice', async () => {
      const h = harness({ paused: () => true });
      await h.service.check();
      expect(h.spoken).toHaveLength(1);
      await h.service.prewarm();
      expect(h.loads).toHaveLength(2);
      const silent = harness({ silent: true, paused: () => true });
      await expect(silent.service.check()).rejects.toThrow('no audio');
    });
  });

  describe('check (voice setup, before "Voice is ready")', () => {
    /** Nothing reached the window, nothing was tracked, nothing plays. */
    const quiet = (h: ReturnType<typeof harness>) => {
      expect(h.events).toEqual([]);
      expect(h.lines).toEqual([]);
      expect(h.service.speaking).toBe(false);
    };

    it('makes one short piece of audio with the picked voice, speed and accent, and plays nothing', async () => {
      const h = harness({ settings: { voice: { id: 'bm_george', speed: 1.1 } } });
      await h.service.check();
      expect(h.loads).toEqual(['gb']);
      expect(h.spoken).toEqual([{ text: expect.any(String), speaker: 26, speed: 1.1 }]);
      quiet(h);
    });

    it('rejects with the engine reason when synthesis throws', async () => {
      const h = harness({ fails: () => true });
      await expect(h.service.check()).rejects.toThrow('TTS settlement failed');
      quiet(h);
    });

    it('rejects when synthesis returns no samples', async () => {
      const h = harness({ silent: true });
      await expect(h.service.check()).rejects.toThrow('no audio');
      quiet(h);
    });

    it.each([{ voice: null }, { voiceMode: 'openai-realtime' as const }])('resolves without synthesizing when the local voice is not used (%o)', async (settings) => {
      const h = harness({ settings });
      await expect(h.service.check()).resolves.toBeUndefined();
      expect(h.loads).toEqual([]);
      expect(h.spoken).toEqual([]);
      quiet(h);
    });
  });

  describe('a reply while the Kokoro model downloads (voice setup)', () => {
    function downloading(paused?: () => boolean) {
      let installed = false;
      let finish!: () => void;
      const download = new Promise<void>((r) => (finish = r));
      const h = harness({ isInstalled: () => installed, downloading: () => (installed ? undefined : download), ...(paused ? { paused } : {}) });
      return {
        ...h,
        done: async () => {
          installed = true;
          finish();
          await download;
          await new Promise((r) => setImmediate(r));
        },
      };
    }

    it('is spoken (its first two sentences) once the model is ready, with no download offer meanwhile', async () => {
      const h = downloading();
      await h.service.reply('The design is ready. I opened it for you. Want me to start an agent on it?');
      expect(h.events.some((e) => e.kind === 'needs-model')).toBe(false);
      expect(h.audio()).toEqual([]);
      // A say line mid-download is not spoken and offers nothing either: the setup line shows the progress.
      await expect(h.service.say('Working on it.')).resolves.toEqual({ spoken: false, reason: 'needs-model' });
      expect(h.events.some((e) => e.kind === 'needs-model')).toBe(false);
      await h.done();
      await h.settle();
      expect(h.spoken.map((s) => s.text)).toEqual(['The design is ready.', 'I opened it for you.']);
    });

    it('is not spoken when a newer turn started before the model was ready', async () => {
      const h = downloading();
      await h.service.reply('The design is ready. I opened it for you.');
      h.service.turnStarted();
      await h.done();
      await h.settle();
      expect(h.spoken).toEqual([]);
    });

    it('is not spoken when the download ends while notifications are paused', async () => {
      let paused = false;
      const h = downloading(() => paused);
      await h.service.reply('The design is ready.');
      paused = true;
      await h.done();
      await h.settle();
      expect(h.spoken).toEqual([]);
      expect(h.events).toEqual([]);
      // It is dropped, not said later.
      paused = false;
      await h.service.say('Next.');
      await h.settle();
      expect(h.spoken.map((s) => s.text)).toEqual(['Next.']);
    });

    it('is not spoken after a stop (barge-in, Esc twice) either', async () => {
      const h = downloading();
      await h.service.reply('The design is ready.');
      h.service.bargeIn();
      await h.done();
      await h.settle();
      expect(h.spoken).toEqual([]);
    });
  });
});

describe('VoiceOutService in web mode: each line plays in one browser tab', () => {
  function tab(id: string) {
    const got: VoiceOutEvent[] = [];
    const gone = new Set<() => void>();
    const t: BrowserTab = {
      id,
      emit: (_event, payload) => got.push(payload as VoiceOutEvent) > 0,
      onGone: (fn) => {
        gone.add(fn);
        return () => void gone.delete(fn);
      },
    };
    return { t, lines: () => got.map((e) => (e.kind === 'audio' || e.kind === 'end' ? `${e.id} ${e.kind}` : e.kind)), close: () => [...gone].forEach((fn) => fn()) };
  }
  const outcomes = (h: ReturnType<typeof harness>) => h.lines.map((l) => l.outcome);

  it('sends a whole line to the tab used last, also when another one is used meanwhile', async () => {
    const [a, b] = [tab('a'), tab('b')];
    let active = a;
    const h = harness({ activeTab: () => active.t, delays: { 'Two.': -1 } });
    await h.service.say('One. Two.');
    await vi.waitFor(() => expect(h.spoken).toHaveLength(2));
    active = b;
    h.release('Two.');
    await h.settle();
    expect(a.lines()).toEqual(['s1 audio', 's1 audio']);
    expect(b.lines()).toEqual([]);
    // A stop goes out through `emit` (every tab), not to the tab used last.
    expect(h.service.stop('button')).toBe(true);
    expect(h.events).toEqual([{ kind: 'stop', reason: 'button' }]);
  });

  it('a line for another tab waits until the one before it has played, so two tabs never speak at once', async () => {
    const [a, b] = [tab('a'), tab('b')];
    let active = a;
    const h = harness({ activeTab: () => active.t });
    await h.service.say('One.');
    await h.settle();
    active = b;
    await h.service.say('Two.');
    await vi.waitFor(() => expect(h.spoken).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(b.lines()).toEqual([]);
    h.service.played('s1');
    await h.settle();
    expect(b.lines()).toEqual(['s2 audio']);
    expect(a.lines()).toEqual(['s1 audio']);
  });

  it('a stop also drops a line that waits for the other tab', async () => {
    const [a, b] = [tab('a'), tab('b')];
    let active = a;
    const h = harness({ activeTab: () => active.t });
    await h.service.say('One.');
    await h.settle();
    active = b;
    await h.service.say('Two.');
    await vi.waitFor(() => expect(h.spoken).toHaveLength(2));
    h.service.stop('paused');
    await h.settle();
    expect(b.lines()).toEqual([]);
    expect(h.service.speaking).toBe(false);
  });

  it('closing the tab during a reply ends that line, and the next one is spoken in the tab that is left', async () => {
    const [a, b] = [tab('a'), tab('b')];
    let active = a;
    const h = harness({ activeTab: () => active.t, delays: { 'Two.': -1 } });
    await h.service.reply('One. Two.');
    await h.service.say('Next.');
    await vi.waitFor(() => expect(h.spoken).toHaveLength(2));
    active = b;
    a.close();
    h.release('Two.');
    await h.settle();
    expect(a.lines()).toEqual(['s1 audio']);
    // Not the rest of the reply: the next line, whole.
    expect(b.lines()).toEqual(['s2 audio']);
    expect(outcomes(h)).toEqual(['stopped']);
    h.service.played('s2');
    expect(h.service.speaking).toBe(false);
    expect(h.errors()).toEqual([]);
  });

  it('closing the tab while its last audio plays frees a line that waits', async () => {
    const [a, b] = [tab('a'), tab('b')];
    let active = a;
    const h = harness({ activeTab: () => active.t });
    await h.service.say('One.');
    await h.settle();
    active = b;
    await h.service.say('Two.');
    await vi.waitFor(() => expect(h.spoken).toHaveLength(2));
    a.close();
    await h.settle();
    expect(b.lines()).toEqual(['s2 audio']);
  });

  it('a tab that never reports back holds the next line only until its audio must be over', async () => {
    const [a, b] = [tab('a'), tab('b')];
    let active = a;
    let now = 1_000;
    const h = harness({ activeTab: () => active.t, now: () => now });
    await h.service.say('One.');
    await h.settle();
    active = b;
    now += TAB_GRACE_MS + 1_000;
    await h.service.say('Two.');
    await h.settle();
    expect(b.lines()).toEqual(['s2 audio']);
    expect(outcomes(h)).toEqual(['stopped']);
  });

  it('with no tab open nothing is made, and nothing is said later', async () => {
    const a = tab('a');
    let active: BrowserTab | null = null;
    const h = harness({ activeTab: () => active });
    await h.service.say('Into the void.');
    await h.settle();
    expect(h.spoken).toEqual([]);
    expect(h.service.speaking).toBe(false);
    active = a.t;
    await h.service.say('Hello.');
    await h.settle();
    expect(a.lines()).toEqual(['s2 audio']);
  });
});

describe("VoiceOutService: oIDE's internal ids are never spoken", () => {
  const AGENT = 'agt-dd46ee21-3637-4d03-9384-5d8d8b4ad229';
  const UUID = '45255dff-70ef-474f-a289-24a0266cdf70';

  it('with the local voice, in say lines (countdowns and dialog questions too) and replies', async () => {
    const h = harness({ settings: { speakReplies: true } });
    await h.service.say('Approving c_mebex13qc1 and the well-known sign-in card now.');
    await h.service.say(`Merge ${AGENT} into main? Answer in the dialog.`);
    await h.service.reply(`Approved 2 cards: c_mebex13qc1, c_escrdtxzwm. The board (${UUID}) is up-to-date.`);
    await h.settle();
    expect(h.spoken.map((s) => s.text)).toEqual(['Approving and the well known sign in card now.', 'Merge into main?', 'Answer in the dialog.', 'Approved two cards.', 'The board is up to date.']);
  });

  it('in a line handed to the cloud voice', async () => {
    const relayed: string[] = [];
    const h = harness({ settings: { voiceMode: 'openai-realtime' }, relay: (text) => relayed.push(text) > 0 });
    expect(await h.service.say(`Started ${AGENT} for 2 well-known cards.`)).toEqual({ spoken: true });
    expect(relayed).toEqual(['Started for 2 well-known cards.']);
  });

  it('a line or reply of only ids is not spoken, and say tells why', async () => {
    const h = harness({ settings: { speakReplies: true } });
    expect(await h.service.say('c_mebex13qc1')).toEqual({ spoken: false, reason: 'only-ids' });
    await h.service.reply(UUID);
    await h.settle();
    expect(h.spoken).toEqual([]);
  });
});
