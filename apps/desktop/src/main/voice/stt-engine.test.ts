import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sttLanguageOrEnglish, sttMaxTokensPerSecond, type SttLanguageInfo } from '@oide/protocol';
import { isRunning, WORKER_EXEC_ARGV, workerSource } from './node-helper.testing.js';
import { nodeSttHelper, SttEngine, type SttHelper, type SttReply, type SttRequest } from './stt-engine.js';

/**
 * Main's side of the speech helper process (ADR 0060): what the voice service relies on to recover when the native
 * engine crashes. The helper here is a fake that answers like stt-worker.ts.
 */

interface FakeHelper extends SttHelper {
  requests: SttRequest[];
  killed: boolean;
  reply(r: SttReply): void;
  exit(code: number | null): void;
}

function fakeFork(auto = true) {
  const helpers: FakeHelper[] = [];
  const fork = vi.fn((): SttHelper => {
    let onMsg: (m: unknown) => void = () => {};
    let onExit: (c: number | null) => void = () => {};
    const h: FakeHelper = {
      requests: [],
      killed: false,
      postMessage(m) {
        h.requests.push(m);
        if (!auto) return;
        // Answer on the next turn, as a real process would.
        queueMicrotask(() => onMsg(m.type === 'load' ? { id: m.id, ok: true, text: '' } : { id: m.id, ok: true, text: `heard ${m.samples.length}` }));
      },
      onMessage: (cb) => (onMsg = cb),
      onExit: (cb) => (onExit = cb),
      kill() {
        h.killed = true;
      },
      reply: (r) => onMsg(r),
      exit: (c) => onExit(c),
    };
    helpers.push(h);
    return h;
  });
  return { fork, helpers };
}

const PATHS = { encoder: 'e.onnx', decoder: 'd.onnx', tokens: 't.txt' };
const OTHER = { encoder: 'e2.onnx', decoder: 'd2.onnx', tokens: 't2.txt' };

afterEach(() => vi.useRealTimers());

describe('sttLanguageOrEnglish (what stt-worker.ts decodes in)', () => {
  it('keeps an offered code and turns anything else into English, Russian included', () => {
    expect(['en', 'sv', 'jw'].map(sttLanguageOrEnglish)).toEqual(['en', 'sv', 'jw']);
    expect([undefined, null, '', 'auto', 'EN', 'xx', 'ru', 7, {}].map(sttLanguageOrEnglish)).toEqual(Array(9).fill('en'));
  });
});

describe('SttEngine', () => {
  it('starts one helper on first use, loads the model once and transcribes', async () => {
    const { fork, helpers } = fakeFork();
    const engine = new SttEngine({ fork });
    const t = await engine.transcriber(PATHS);
    expect(await t.transcribe(new Float32Array(16), 'en')).toBe('heard 16');
    expect(await t.transcribe(new Float32Array(8), 'en')).toBe('heard 8');
    await engine.transcriber(PATHS);
    expect(fork).toHaveBeenCalledTimes(1);
    expect(helpers[0]!.requests.map((r) => r.type)).toEqual(['load', 'transcribe', 'transcribe']);
    expect(helpers[0]!.requests[0]).toMatchObject({ type: 'load', paths: PATHS, threads: 2 });
    engine.dispose();
  });

  it('sends the language with each transcribe request; another language does not load the model again', async () => {
    const { fork, helpers } = fakeFork();
    const engine = new SttEngine({ fork });
    const t = await engine.transcriber(PATHS);
    await t.transcribe(new Float32Array(16), 'en');
    await t.transcribe(new Float32Array(8), 'sv');
    expect(helpers[0]!.requests.map((r) => (r.type === 'transcribe' ? `transcribe ${r.language}` : r.type))).toEqual(['load', 'transcribe en', 'transcribe sv']);
    engine.dispose();
  });

  it('sends a language’s token limit with the request; a language without one sends none', async () => {
    const languages: SttLanguageInfo[] = [
      { code: 'en', name: 'English' },
      { code: 'pl', name: 'Polish', maxTokensPerSecond: 20 },
    ];
    const { fork, helpers } = fakeFork();
    const engine = new SttEngine({ fork });
    const t = await engine.transcriber(PATHS);
    for (const code of ['pl', 'en'] as const) await t.transcribe(new Float32Array(16), code, sttMaxTokensPerSecond(code, languages));
    const [, polish, english] = helpers[0]!.requests;
    expect(polish).toMatchObject({ type: 'transcribe', language: 'pl', maxTokensPerSecond: 20 });
    expect(english).toMatchObject({ type: 'transcribe', language: 'en' });
    expect(english).not.toHaveProperty('maxTokensPerSecond');
    engine.dispose();
  });

  it('a helper that crashes fails what it was doing; the next request starts a new helper and reloads the model', async () => {
    const { fork, helpers } = fakeFork(false);
    const engine = new SttEngine({ fork });
    const loading = engine.transcriber(PATHS);
    helpers[0]!.reply({ id: (helpers[0]!.requests[0] as { id: number }).id, ok: true, text: '' });
    const t = await loading;
    const pending = t.transcribe(new Float32Array(4), 'en');
    await Promise.resolve();
    helpers[0]!.exit(3221225477);
    await expect(pending).rejects.toThrow(/speech helper exited/);

    // The next utterance: a new helper, and the model is loaded into it before it decodes.
    const next = t.transcribe(new Float32Array(4), 'en');
    await Promise.resolve();
    expect(fork).toHaveBeenCalledTimes(2);
    const h2 = helpers[1]!;
    expect(h2.requests[0]).toMatchObject({ type: 'load', paths: PATHS });
    h2.reply({ id: h2.requests[0]!.id, ok: true, text: '' });
    await vi.waitFor(() => expect(h2.requests).toHaveLength(2));
    expect(h2.requests[1]!.type).toBe('transcribe');
    h2.reply({ id: h2.requests[1]!.id, ok: true, text: 'again' });
    expect(await next).toBe('again');
    engine.dispose();
  });

  it('a failed load or decode rejects with the helper’s message', async () => {
    const { fork, helpers } = fakeFork(false);
    const engine = new SttEngine({ fork });
    const loading = engine.transcriber(PATHS);
    helpers[0]!.reply({ id: helpers[0]!.requests[0]!.id, ok: false, error: 'model file is corrupt' });
    await expect(loading).rejects.toThrow('model file is corrupt');
    engine.dispose();
  });

  it('a transcriber for another model loads that model first', async () => {
    const { helpers, fork } = fakeFork();
    const engine = new SttEngine({ fork });
    const a = await engine.transcriber(PATHS);
    await engine.transcriber(OTHER);
    await a.transcribe(new Float32Array(2), 'en');
    expect(helpers[0]!.requests.map((r) => (r.type === 'load' ? `load ${r.paths.encoder}` : r.type))).toEqual(['load e.onnx', 'load e2.onnx', 'load e.onnx', 'transcribe']);
    engine.dispose();
  });

  it('stops the helper after the idle time (its memory goes with it), and starts it again when needed', async () => {
    vi.useFakeTimers();
    const { fork, helpers } = fakeFork();
    const engine = new SttEngine({ fork, idleMs: 1000 });
    const t = await engine.transcriber(PATHS);
    await t.transcribe(new Float32Array(1), 'en');
    vi.advanceTimersByTime(999);
    expect(helpers[0]!.killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(helpers[0]!.killed).toBe(true);
    expect(await t.transcribe(new Float32Array(1), 'en')).toBe('heard 1');
    expect(fork).toHaveBeenCalledTimes(2);
    expect(helpers[1]!.requests.map((r) => r.type)).toEqual(['load', 'transcribe']);
    engine.dispose();
  });

  it('after dispose it kills the helper, fails what was pending and refuses new work', async () => {
    const { fork, helpers } = fakeFork(false);
    const engine = new SttEngine({ fork });
    const loading = engine.transcriber(PATHS);
    engine.dispose();
    expect(helpers[0]!.killed).toBe(true);
    await expect(loading).rejects.toThrow(/stopped/);
    await expect(engine.transcriber(PATHS)).rejects.toThrow(/quitting/);
    expect(fork).toHaveBeenCalledTimes(1);
  });
});

describe('nodeSttHelper (the web server: stt-worker.ts in a real Node child process, a fake engine in it)', () => {
  const fork = nodeSttHelper(workerSource('stt-worker'), { execArgv: WORKER_EXEC_ARGV });
  interface Heard {
    pid: number;
    env: string[];
    type: string;
    bytes: string;
  }

  it('gets the samples across intact, and none of the server’s environment', async () => {
    vi.stubEnv('OIDE_TEST_SECRET', 'x');
    const engine = new SttEngine({ fork });
    try {
      const t = await engine.transcriber(PATHS);
      for (const length of [3, 16_001, 448_000]) {
        const samples = Float32Array.from({ length }, (_, i) => Math.sin(i));
        const heard = JSON.parse(await t.transcribe(samples, 'en')) as Heard;
        expect(heard.type).toBe('Float32Array');
        expect(heard.bytes === Buffer.from(samples.buffer).toString('base64')).toBe(true);
        expect(heard.pid).not.toBe(process.pid);
        expect(heard.env).not.toContain('OIDE_TEST_SECRET');
      }
    } finally {
      engine.dispose();
      vi.unstubAllEnvs();
    }
  });

  it('a helper that crashes fails only its request; the next one starts another, and dispose leaves none running', async () => {
    const log = vi.fn();
    const engine = new SttEngine({ fork, log });
    try {
      const t = await engine.transcriber(PATHS);
      const first = JSON.parse(await t.transcribe(new Float32Array(2), 'en')) as Heard;
      // One sample: the fake engine kills its process.
      await expect(t.transcribe(new Float32Array(1), 'en')).rejects.toThrow(/speech helper exited/);
      expect(log).toHaveBeenCalledTimes(1);
      const second = JSON.parse(await t.transcribe(new Float32Array(2), 'en')) as Heard;
      expect(second.pid).not.toBe(first.pid);
      engine.dispose();
      await vi.waitFor(() => expect([first.pid, second.pid].filter(isRunning)).toEqual([]), 10_000);
    } finally {
      engine.dispose();
    }
  });

  it('a helper that cannot start fails its request, not the server', async () => {
    const engine = new SttEngine({ fork: nodeSttHelper('/no/such/folder/stt-worker.js') });
    await expect(engine.transcriber(PATHS)).rejects.toThrow(/speech helper exited \(/);
    engine.dispose();
  });

  it('ends with a server that was killed before it could stop its helper', async () => {
    const script = `
      const { forkNodeHelper } = await import(process.argv[1]);
      const helper = forkNodeHelper(process.argv[2], { execArgv: process.argv.slice(3) });
      helper.onMessage((m) => (m.id === 2 ? console.log(JSON.parse(m.text).pid) : helper.postMessage({ id: 2, type: 'transcribe', samples: new Float32Array(2) })));
      helper.postMessage({ id: 1, type: 'load', paths: ${JSON.stringify(PATHS)} });`;
    const server = spawn(process.execPath, [...WORKER_EXEC_ARGV, '--input-type=module', '-e', script, '--', new URL('./node-helper.ts', import.meta.url).href, workerSource('stt-worker'), ...WORKER_EXEC_ARGV], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const helper = Number(await new Promise<string>((resolve, reject) => {
        server.stdout.once('data', (d: Buffer) => resolve(d.toString()));
        server.once('exit', (code) => reject(new Error(`the stand-in server exited (${code})`)));
      }));
      expect(isRunning(helper)).toBe(true);
      server.kill('SIGKILL');
      await vi.waitFor(() => expect(isRunning(helper)).toBe(false), 10_000);
    } finally {
      server.kill('SIGKILL');
    }
  });
});
