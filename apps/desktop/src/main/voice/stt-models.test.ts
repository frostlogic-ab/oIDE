import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STT_MODELS, type VoiceModelStatus } from '@oide/protocol';
import { SttModelStore } from './stt-models.js';

/** A Hugging Face that serves small stand-ins for the model files (tests never reach the network). */
function fakeHub(files: Record<string, Uint8Array>, o: { delayFirst?: Promise<void> } = {}) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const name = String(url).split('/').pop()!;
    const body = files[name];
    if (!body) return new Response('missing', { status: 404 });
    if (o.delayFirst) await o.delayFirst;
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return new Response(body, { status: 200 });
  });
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Swap the catalogue's tiny model for three small files with known checksums. */
function useSmallModel(bad = false) {
  const m = STT_MODELS['whisper-tiny'];
  const contents: Record<string, Uint8Array> = {};
  const files = m.files.map((f, i) => {
    const data = new Uint8Array(1000 + i * 10).fill(i + 1);
    contents[f.name] = data;
    return { ...f, bytes: data.length, sha256: bad && i === 1 ? '0'.repeat(64) : createHash('sha256').update(data).digest('hex') };
  });
  vi.spyOn(STT_MODELS, 'whisper-tiny', 'get').mockReturnValue({ ...m, files, bytes: files.reduce((n, f) => n + f.bytes, 0) });
  return contents;
}

function store(fetchFn: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-stt-'));
  dirs.push(dir);
  const statuses: VoiceModelStatus[] = [];
  const track = vi.fn();
  const s = new SttModelStore({ dir, fetch: fetchFn, emit: (st) => statuses.push(st), track, progressMs: 0 });
  return { s, dir, statuses, track };
}

describe('SttModelStore', () => {
  it('downloads each file from its pinned revision, checks it and reports progress', async () => {
    const contents = useSmallModel();
    const hub = fakeHub(contents);
    const { s, dir, statuses, track } = store(hub as never);
    expect(await s.isInstalled('whisper-tiny')).toBe(false);
    await s.download('whisper-tiny');
    expect(await s.isInstalled('whisper-tiny')).toBe(true);
    expect(hub.mock.calls.map((c) => String(c[0]))).toEqual(
      STT_MODELS['whisper-tiny'].files.map((f) => `https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny/resolve/${STT_MODELS['whisper-tiny'].revision}/${f.name}`),
    );
    for (const f of STT_MODELS['whisper-tiny'].files) expect(readFileSync(join(dir, 'whisper-tiny', f.name))).toEqual(Buffer.from(contents[f.name]!));
    expect(readdirSync(join(dir, 'whisper-tiny')).some((n) => n.endsWith('.part'))).toBe(false);
    expect(statuses.some((st) => st.download && st.download.received > 0)).toBe(true);
    expect(statuses[statuses.length - 1]).toMatchObject({ installed: true });
    expect(statuses[statuses.length - 1]!.download).toBeUndefined();
    expect(track).toHaveBeenCalledWith({ model: 'whisper-tiny', outcome: 'done', source: 'prompt' });
    expect(s.paths('whisper-tiny').encoder).toBe(join(dir, 'whisper-tiny', 'tiny-encoder.int8.onnx'));
  });

  it('a file that does not match its checksum is not kept, and the model is not installed', async () => {
    const contents = useSmallModel(true);
    const { s, dir, statuses, track } = store(fakeHub(contents) as never);
    await expect(s.download('whisper-tiny')).rejects.toThrow(/checksum/);
    expect(await s.isInstalled('whisper-tiny')).toBe(false);
    expect(readdirSync(join(dir, 'whisper-tiny')).some((n) => n.endsWith('.part'))).toBe(false);
    expect(statuses[statuses.length - 1]!.error).toMatch(/did not download/);
    expect(track).toHaveBeenCalledWith({ model: 'whisper-tiny', outcome: 'failed', source: 'prompt' });
  });

  it('cancel stops it and removes the partial files', async () => {
    const contents = useSmallModel();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { s, track } = store(fakeHub(contents, { delayFirst: gate }) as never);
    const p = s.download('whisper-tiny');
    s.cancel();
    release();
    await p;
    expect(await s.isInstalled('whisper-tiny')).toBe(false);
    expect(track).toHaveBeenCalledWith({ model: 'whisper-tiny', outcome: 'cancelled', source: 'prompt' });
  });

  it('remove deletes the model to free the space; it is refused while that model downloads', async () => {
    const contents = useSmallModel();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { s, dir, statuses, track } = store(fakeHub(contents, { delayFirst: gate }) as never);
    const p = s.download('whisper-tiny', 'settings');
    expect(s.downloading('whisper-tiny')).toBe(p);
    expect(s.downloading('whisper-base')).toBeUndefined();
    await expect(s.remove('whisper-tiny')).rejects.toThrow(/downloading/);
    release();
    await p;
    expect(track).toHaveBeenCalledWith({ model: 'whisper-tiny', outcome: 'done', source: 'settings' });
    expect(s.downloading('whisper-tiny')).toBeUndefined();
    expect(await s.isInstalled('whisper-tiny')).toBe(true);
    await s.remove('whisper-tiny');
    expect(await s.isInstalled('whisper-tiny')).toBe(false);
    expect(readdirSync(dir)).not.toContain('whisper-tiny');
    expect(statuses[statuses.length - 1]).toMatchObject({ model: 'whisper-tiny', installed: false });
  });

  it('a check under way while the model is removed does not bring it back', async () => {
    const contents = useSmallModel();
    const { s, dir } = store(fakeHub(contents) as never);
    // The check and the removal race on the file system, so more than once.
    for (let i = 0; i < 50; i++) {
      mkdirSync(join(dir, 'whisper-tiny'), { recursive: true });
      for (const [name, data] of Object.entries(contents)) writeFileSync(join(dir, 'whisper-tiny', name), data);
      const check = s.isInstalled('whisper-tiny');
      await Promise.all([check, s.remove('whisper-tiny')]);
      expect(await s.isInstalled('whisper-tiny')).toBe(false);
    }
  });
});
