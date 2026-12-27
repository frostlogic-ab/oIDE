import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ORCHESTRATOR_SETTINGS,
  KOKORO_MODEL,
  STT_MODELS,
  VOICE_READY_LINE,
  type OrchestratorSettings,
  type VoiceSetupEvent,
  type VoiceSetupStatus,
} from '@oide/protocol';
import { SttModelStore } from './stt-models.js';
import { TtsModelStore } from './tts-model.js';
import { VOICE_CHECK_FAILED_MESSAGE, VoiceSetupService } from './voice-setup.js';

/**
 * Voice setup (wiki voice-in.md › Setting up voice) on the real model stores: small stand-in files with known
 * checksums served by a fake Hugging Face (tests never reach the network).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Swap the default speech model and the Kokoro model for small files; returns every file's contents by name. */
function smallModels(): Record<string, Uint8Array> {
  const contents: Record<string, Uint8Array> = {};
  const small = <F extends { name: string; bytes: number; sha256: string }>(
    files: readonly F[],
    seed: number,
  ): F[] =>
    files.map((f, i) => {
      const data = new Uint8Array(2000 + i * 100).fill(seed + i);
      contents[f.name] = data;
      return { ...f, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    });
  const stt = STT_MODELS['whisper-base'];
  const sttFiles = small(stt.files, 1);
  vi.spyOn(STT_MODELS, 'whisper-base', 'get').mockReturnValue({
    ...stt,
    files: sttFiles,
    bytes: sttFiles.reduce((n, f) => n + f.bytes, 0),
  });
  const ttsFiles = small(KOKORO_MODEL.files, 50);
  vi.spyOn(KOKORO_MODEL, 'files', 'get').mockReturnValue(ttsFiles);
  vi.spyOn(KOKORO_MODEL, 'bytes', 'get').mockReturnValue(ttsFiles.reduce((n, f) => n + f.bytes, 0));
  return contents;
}

/** A fake hub: records each file asked for, in order; `gate` holds the named file until released. */
function hub(
  contents: Record<string, Uint8Array>,
  o: { gate?: { name: string; wait: Promise<void> }; offline?: boolean } = {},
) {
  const asked: string[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const name = String(url).split('/').pop()!;
    asked.push(name);
    if (o.offline) throw new TypeError('fetch failed');
    const body = contents[name];
    if (!body) return new Response('missing', { status: 404 });
    if (o.gate?.name === name) {
      // Half the file arrives, then it waits: a download under way that Cancel can stop.
      const half = body.slice(0, body.length / 2);
      const stream = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(half);
          await o.gate!.wait;
          if (init?.signal?.aborted) return c.error(new DOMException('aborted', 'AbortError'));
          c.enqueue(body.slice(half.length));
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    }
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return new Response(body, { status: 200 });
  });
  return { fetch: fetchFn as unknown as typeof fetch, asked };
}

function setup(o: { settings?: Partial<OrchestratorSettings>; fetch: typeof fetch; available?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-voice-setup-'));
  dirs.push(dir);
  const settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o.settings };
  const events: VoiceSetupEvent[] = [];
  const tracked: Array<{ model: string; outcome: string; source: string }> = [];
  const late: { setup?: VoiceSetupService } = {};
  const stt = new SttModelStore({
    dir: join(dir, 'stt'),
    fetch: o.fetch,
    emit: () => late.setup?.modelChanged(),
    track: (p) => tracked.push({ model: p.model, outcome: p.outcome, source: p.source }),
    progressMs: 0,
  });
  const tts = new TtsModelStore({
    dir: join(dir, 'tts'),
    fetch: o.fetch,
    emit: () => late.setup?.modelChanged(),
    track: (outcome, source) => tracked.push({ model: 'kokoro', outcome, source }),
    progressMs: 0,
  });
  const prewarm = vi.fn(async () => {});
  const check = vi.fn(async () => {});
  const announce = vi.fn();
  const log = vi.fn();
  const service = new VoiceSetupService({
    settings: () => settings,
    available: o.available ?? true,
    stt,
    tts,
    emit: (e) => events.push(e),
    prewarm,
    check,
    announce,
    log,
  });
  late.setup = service;
  const statuses = () => events.map((e) => e.status);
  return { service, settings, dir, stt, tts, events, statuses, tracked, prewarm, check, announce, log };
}

const last = (s: VoiceSetupStatus[]) => s[s.length - 1]!;

describe('VoiceSetupService', () => {
  it('offers both models when they are missing, sized from the model tables, and downloads nothing until Set up', async () => {
    const contents = smallModels();
    const h = hub(contents);
    const { service } = setup({ fetch: h.fetch });
    const s = await service.status();
    expect(s.offer).toBe(true);
    expect(s.bytes).toBe(STT_MODELS['whisper-base'].bytes + KOKORO_MODEL.bytes);
    expect(s.stt.installed).toBe(false);
    expect(s.tts.installed).toBe(false);
    expect(s.download).toBeUndefined();
    expect(h.asked).toEqual([]);
  });

  it('Set up downloads speech-to-text then the voice, with one combined progress, then prewarms and says voice is ready', async () => {
    const contents = smallModels();
    const h = hub(contents);
    const { service, statuses, tracked, prewarm, check, announce, stt, tts } = setup({ fetch: h.fetch });
    await service.start();
    // In order: every speech-to-text file before any Kokoro file.
    const sttNames = STT_MODELS['whisper-base'].files.map((f) => f.name);
    const ttsNames = KOKORO_MODEL.files.map((f) => f.name);
    expect(h.asked).toEqual([...sttNames, ...ttsNames]);
    expect(await stt.isInstalled('whisper-base')).toBe(true);
    expect(await tts.isInstalled()).toBe(true);
    // One progress line: the total is both models, the bytes only ever go up, and the part moves from stt to tts.
    const total = STT_MODELS['whisper-base'].bytes + KOKORO_MODEL.bytes;
    const progress = statuses().filter((s) => s.download);
    expect(progress.length).toBeGreaterThan(2);
    expect(new Set(progress.map((s) => s.download!.total))).toEqual(new Set([total]));
    const received = progress.map((s) => s.download!.received);
    expect(received).toEqual([...received].sort((a, b) => a - b));
    expect(progress.some((s) => s.download!.part === 'stt')).toBe(true);
    expect(
      progress.some(
        (s) => s.download!.part === 'tts' && s.download!.received >= STT_MODELS['whisper-base'].bytes,
      ),
    ).toBe(true);
    // Done: both engines load, the voice makes a piece of audio, then "Voice is ready", no offer any more.
    expect(prewarm).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledTimes(1);
    expect(prewarm.mock.invocationCallOrder[0]!).toBeLessThan(check.mock.invocationCallOrder[0]!);
    expect(check.mock.invocationCallOrder[0]!).toBeLessThan(announce.mock.invocationCallOrder[0]!);
    expect(announce).toHaveBeenCalledWith(VOICE_READY_LINE);
    expect(last(statuses())).toMatchObject({ ready: true, offer: false, bytes: 0 });
    expect(last(statuses()).download).toBeUndefined();
    expect(tracked).toEqual([
      { model: 'whisper-base', outcome: 'done', source: 'setup' },
      { model: 'kokoro', outcome: 'done', source: 'setup' },
    ]);
  });

  it('with the speech model already there, it downloads only the voice', async () => {
    const contents = smallModels();
    const h = hub(contents);
    const { service, dir, statuses } = setup({ fetch: h.fetch });
    mkdirSync(join(dir, 'stt', 'whisper-base'), { recursive: true });
    for (const f of STT_MODELS['whisper-base'].files)
      writeFileSync(join(dir, 'stt', 'whisper-base', f.name), contents[f.name]!);
    const before = await service.status();
    expect(before.offer).toBe(true);
    expect(before.bytes).toBe(KOKORO_MODEL.bytes);
    await service.start();
    expect(h.asked).toEqual(KOKORO_MODEL.files.map((f) => f.name));
    expect(
      new Set(
        statuses()
          .filter((s) => s.download)
          .map((s) => s.download!.total),
      ),
    ).toEqual(new Set([KOKORO_MODEL.bytes]));
    expect(last(statuses()).ready).toBe(true);
  });

  it('Cancel stops the download under way and removes its partial files; the voice is not downloaded', async () => {
    const contents = smallModels();
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const gated = STT_MODELS['whisper-base'].files[1]!.name;
    const h = hub(contents, { gate: { name: gated, wait } });
    const { service, dir, tracked, prewarm } = setup({ fetch: h.fetch });
    const run = service.start();
    await vi.waitFor(() => expect(readdirSync(join(dir, 'stt', 'whisper-base'))).toContain(`${gated}.part`));
    expect((await service.status()).download?.part).toBe('stt');
    service.cancel();
    release();
    await run;
    expect(readdirSync(join(dir, 'stt', 'whisper-base')).filter((n) => n.endsWith('.part'))).toEqual([]);
    expect(h.asked.some((n) => KOKORO_MODEL.files.some((f) => f.name === n))).toBe(false);
    expect(tracked).toEqual([{ model: 'whisper-base', outcome: 'cancelled', source: 'setup' }]);
    expect(prewarm).not.toHaveBeenCalled();
    const s = await service.status();
    expect(s).toMatchObject({ ready: false, offer: true });
    expect(s.download).toBeUndefined();
    expect(s.error).toBeUndefined();
  });

  it('offline: one readable line, no offer meanwhile; Retry downloads it', async () => {
    const contents = smallModels();
    const offline = hub(contents, { offline: true });
    const fetchFn = vi.fn((...args: Parameters<typeof fetch>) => offline.fetch(...args));
    const { service } = setup({ fetch: fetchFn as unknown as typeof fetch });
    await service.start();
    const failed = await service.status();
    expect(failed.error).toMatch(
      /^Voice could not be set up: the speech recognition model did not download \(no connection\)\. Typing to the orchestrator still works\.$/,
    );
    expect(failed.offer).toBe(false);
    const online = hub(contents);
    fetchFn.mockImplementation((...args: Parameters<typeof fetch>) => online.fetch(...args));
    await service.start();
    const s = await service.status();
    expect(s.error).toBeUndefined();
    expect(s.ready).toBe(true);
  });

  it('the orchestrator turned off while it downloads: voice is not said to be ready aloud', async () => {
    const { service, settings, check, announce } = setup({ fetch: hub(smallModels()).fetch });
    check.mockImplementation(async () => void (settings.enabled = false));
    await service.start();
    expect(check).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('a voice that loads but cannot speak: its own error, never "Voice is ready"; the engine text is only logged', async () => {
    const { service, statuses, check, announce, log } = setup({ fetch: hub(smallModels()).fetch });
    check.mockRejectedValue(new Error('TTS settlement failed'));
    await service.start();
    const s = await service.status();
    expect(s).toMatchObject({ ready: false, offer: false, error: VOICE_CHECK_FAILED_MESSAGE });
    expect(last(statuses())).toMatchObject({ ready: false, error: VOICE_CHECK_FAILED_MESSAGE });
    expect(statuses().some((x) => x.ready)).toBe(false);
    expect(announce).not.toHaveBeenCalled();
    expect(JSON.stringify(statuses())).not.toContain('TTS settlement failed');
    expect(s.error).not.toMatch(/did not download/);
    expect(log).toHaveBeenCalledWith('voice check failed', 'TTS settlement failed');
  });

  it('Retry after the voice could not speak downloads nothing, clears the error and ends ready once it can', async () => {
    const h = hub(smallModels());
    const { service, check, announce } = setup({ fetch: h.fetch });
    check.mockRejectedValueOnce(new Error('TTS settlement failed'));
    await service.start();
    expect((await service.status()).error).toBe(VOICE_CHECK_FAILED_MESSAGE);
    const asked = h.asked.length;
    await service.start();
    expect(h.asked).toHaveLength(asked);
    expect(check).toHaveBeenCalledTimes(2);
    const s = await service.status();
    expect(s.error).toBeUndefined();
    expect(s.ready).toBe(true);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('Not now: no offer again this session', async () => {
    const { service } = setup({ fetch: hub(smallModels()).fetch });
    service.dismiss('offer');
    expect((await service.status()).offer).toBe(false);
  });

  it('a cloud voice mode, and a main without voice, never offer it, and Set up does nothing there', async () => {
    const h = hub(smallModels());
    for (const o of [
      { settings: { voiceMode: 'openai-realtime' as const } },
      { settings: { voiceMode: 'gemini-live' as const } },
      { available: false },
    ]) {
      const { service } = setup({ fetch: h.fetch, ...o });
      expect((await service.status()).offer).toBe(false);
      await service.start();
    }
    expect(h.asked).toEqual([]);
  });
});
