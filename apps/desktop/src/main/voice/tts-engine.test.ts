import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { KokoroPaths } from './kokoro.js';
import { isRunning, WORKER_EXEC_ARGV, workerSource } from './node-helper.testing.js';
import { nodeTtsHelper, TtsEngine, type TtsHelper, type TtsRequest } from './tts-engine.js';

const PATHS: KokoroPaths = { model: 'm', voices: 'v', tokens: 't', lexicons: { us: 'u', gb: 'g' }, dir: 'd' };

/** A fake voice helper process: answers loads and lines, records what it was asked, can crash. */
function fakeHelpers() {
  const forks: Array<{ requests: TtsRequest[]; exit: (code: number) => void; killed: boolean }> = [];
  const fork = (): TtsHelper => {
    let onMsg: (m: unknown) => void = () => undefined;
    let onExit: (c: number | null) => void = () => undefined;
    const f = { requests: [] as TtsRequest[], exit: (code: number) => onExit(code), killed: false };
    forks.push(f);
    return {
      postMessage: (m) => {
        f.requests.push(m);
        if (m.type === 'load') return void queueMicrotask(() => onMsg({ id: m.id, ok: true }));
        if (m.text === 'crash') return;
        const n = m.text.length;
        queueMicrotask(() => onMsg({ id: m.id, ok: true, samples: new Float32Array(n), sampleRate: 24_000 }));
      },
      onMessage: (cb) => (onMsg = cb),
      onExit: (cb) => (onExit = cb),
      kill: () => void (f.killed = true),
    };
  };
  return { fork, forks };
}

describe('TtsEngine (the long-lived voice helper)', () => {
  it('loads Kokoro once and speaks every line with it', async () => {
    const h = fakeHelpers();
    const engine = new TtsEngine({ fork: h.fork });
    const s = await engine.synthesizer(PATHS, 'us');
    const a = await s.synthesize('Hello.', 3, 1);
    await s.synthesize('Again.', 3, 1);
    await (await engine.synthesizer(PATHS, 'us')).synthesize('Third.', 3, 1);
    expect(a.samples.length).toBe(6);
    expect(h.forks).toHaveLength(1);
    expect(h.forks[0]!.requests.map((r) => r.type)).toEqual(['load', 'synthesize', 'synthesize', 'synthesize']);
    // Another accent loads the other lexicon in the same helper.
    await (await engine.synthesizer(PATHS, 'gb')).synthesize('Cheers.', 26, 1);
    expect(h.forks[0]!.requests.filter((r) => r.type === 'load').map((r) => (r as { accent: string }).accent)).toEqual(['us', 'gb']);
    engine.dispose();
    expect(h.forks[0]!.killed).toBe(true);
  });

  it('a helper that exits fails its line; the next line starts another and loads again', async () => {
    const h = fakeHelpers();
    const engine = new TtsEngine({ fork: h.fork });
    const s = await engine.synthesizer(PATHS, 'us');
    const pending = s.synthesize('crash', 3, 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.forks[0]!.requests.at(-1)).toMatchObject({ type: 'synthesize', text: 'crash' });
    h.forks[0]!.exit(1);
    await expect(pending).rejects.toThrow(/voice helper exited/);
    await s.synthesize('Back.', 3, 1);
    expect(h.forks).toHaveLength(2);
    expect(h.forks[1]!.requests.map((r) => r.type)).toEqual(['load', 'synthesize']);
    engine.dispose();
  });
});

describe('nodeTtsHelper (the web server: tts-worker.ts in a real Node child process, a fake engine in it)', () => {
  const fork = nodeTtsHelper(workerSource('tts-worker'), { execArgv: WORKER_EXEC_ARGV });
  // The worker derives its inflections lexicon from the model's own: one word is enough.
  const dir = mkdtempSync(join(tmpdir(), 'oide-tts-node-'));
  const lexicon = join(dir, 'lexicon.txt');
  writeFileSync(lexicon, 'open o p\n');
  const paths: KokoroPaths = { ...PATHS, lexicons: { us: lexicon, gb: lexicon }, dir };
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('gets the samples across intact', async () => {
    const engine = new TtsEngine({ fork });
    try {
      const s = await engine.synthesizer(paths, 'us');
      for (const length of [3, 24_001, 480_000]) {
        const out = await s.synthesize(String(length), 3, 1);
        expect(out.samples).toBeInstanceOf(Float32Array);
        expect(out.sampleRate).toBe(24_000);
        const want = Float32Array.from({ length }, (_, i) => Math.sin(i));
        expect(Buffer.from(out.samples.buffer, out.samples.byteOffset, out.samples.byteLength).equals(Buffer.from(want.buffer))).toBe(true);
      }
    } finally {
      engine.dispose();
    }
  });

  it('a helper that crashes fails only its line; the next line starts another, and dispose leaves none running', async () => {
    const log = vi.fn();
    const engine = new TtsEngine({ fork, log });
    try {
      const s = await engine.synthesizer(paths, 'us');
      const first = (await s.synthesize('pid', 3, 1)).samples[0]!;
      await expect(s.synthesize('crash', 3, 1)).rejects.toThrow(/voice helper exited/);
      expect(log).toHaveBeenCalledTimes(1);
      const second = (await s.synthesize('pid', 3, 1)).samples[0]!;
      expect(second).not.toBe(first);
      expect(second).not.toBe(process.pid);
      engine.dispose();
      await vi.waitFor(() => expect([first, second].filter(isRunning)).toEqual([]), 10_000);
    } finally {
      engine.dispose();
    }
  });
});
