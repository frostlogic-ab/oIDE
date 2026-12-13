import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VIDEO_EXPORT_LIMITS, VIDEO_SCENE_LIMITS, videoExportBrief, type AgentSummary, type VideoExportOptionsInput } from '../../packages/protocol/src/index.js';
import type { ExportRenderRequest } from '../../apps/desktop/src/main/services/artifact-export.js';
import type { Platform } from '../../apps/desktop/src/main/services/platform.js';
import { cleanup, makeRepo, REPO, startHarness, tempDir, waitFor, type Harness } from './harness.js';

/**
 * Export a design as a video (ADR 0052; apps/desktop/src/main/services/artifact-video-export.ts) through the real
 * IPC router and services, with tools/fake-claude as the agent: artifacts.exportVideo asks for the folder, stages the
 * design, its screenshots and the voice helper into the agent's scratch folder, and spawns a video export agent on
 * the Wall; every ok `finish` is a new take-<n>/ in the session's own folder, never over an earlier one; nothing but
 * an archive ends the session, and its state survives a restart.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

/** A PNG whose IHDR says width × height: what the fake renderer returns for the size it was asked for. */
function png(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), len, Buffer.from('IHDR'), ihdr, Buffer.alloc(4)]);
}
const pngSize = (b: Buffer) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) });

/** An MP4's first box: `ftyp` at offset 4. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-bytes')]);
const LOGO = png(4, 4);

function out(): string {
  const d = tempDir('oide-video-out-');
  dirs.push(d);
  return d;
}

interface Rig {
  h: Harness;
  picked: string;
  pickFolder: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
}

/** A harness whose folder dialog answers `picked` and whose renderer draws every page but `failing`. */
async function rig(opts: { picked?: string | null; failing?: string; userData?: string; platform?: Partial<Platform> } = {}): Promise<Rig> {
  const picked = opts.picked === undefined ? out() : opts.picked;
  const pickFolder = vi.fn(async () => picked);
  const render = vi.fn(async (req: ExportRenderRequest) =>
    opts.failing && req.url.includes(opts.failing) ? { ok: false as const, reason: 'error' as const, message: 'boom' } : { ok: true as const, data: png(req.width * req.scale, req.height * req.scale) },
  );
  const h = await startHarness({ confirm: 'accept', ...(opts.userData ? { userData: opts.userData } : {}), platform: { pickFolder, exportArtifactPage: render, revealPath: vi.fn(), ...opts.platform } });
  open.push(h);
  if (!opts.userData) dirs.push(h.userData);
  return { h, picked: picked ?? '', pickFolder, render };
}

async function project(h: Harness) {
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  return (await h.call('projects.open', { path: repo }))!;
}

/** A design of four files: two pages, a stylesheet and an image. */
async function design(h: Harness, projectId: string) {
  const art = await h.call('artifacts.create', { title: 'Docs site', kind: 'design', projectId, location: 'app-data', content: '<!doctype html><h1>Docs</h1>' });
  return h.call('artifacts.writeFiles', {
    id: art.id,
    files: [
      { path: 'about.html', encoding: 'utf8', data: '<!doctype html><h1>About</h1>' },
      { path: 'site.css', encoding: 'utf8', data: 'h1 { color: red }' },
      { path: 'img/logo.png', encoding: 'base64', data: LOGO.toString('base64') },
    ],
  });
}

const OPTIONS: VideoExportOptionsInput = { goal: 'Give a rundown of all the features', durationSec: 30, aspect: '16:9', voice: null };

const agentOf = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const WORKING = new Set(['queued', 'starting', 'running', 'needs-permission']);

/** Start a session and wait until its agent's first turn ended, its scratch folder filled. */
async function started(h: Harness, id: string, options: VideoExportOptionsInput = OPTIONS): Promise<AgentSummary> {
  const res = await h.call('artifacts.exportVideo', { id, options });
  expect(res.status).toBe('started');
  const agentId = (res as { agentId: string }).agentId;
  return waitFor(async () => {
    const s = await agentOf(h, agentId);
    return s && !WORKING.has(s.status) && s.worktreePath && existsSync(join(s.worktreePath, 'design')) && s;
  }, 'video agent idle with its folder');
}

/** What an agent renders: the video, its storyboard and README, and a Remotion project with installs and caches. */
function render(scratch: string, video: Buffer = MP4): void {
  const v = (...p: string[]) => join(scratch, 'video', ...p);
  mkdirSync(v('out'), { recursive: true });
  writeFileSync(v('out', 'video.mp4'), video);
  writeFileSync(v('storyboard.md'), '# Storyboard\n');
  writeFileSync(v('README.md'), '# Re-render\n');
  for (const [p, text] of [
    [['project', 'package.json'], '{"name":"video"}'],
    [['project', 'src', 'content.ts'], 'export const content = {};'],
    [['project', 'public', 'voice', 'scene-1.wav'], 'RIFF'],
    [['project', 'node_modules', 'remotion', 'index.js'], 'x'],
    [['project', 'out', 'video.mp4'], 'x'],
    [['project', '.cache', 'kokoro', 'model.onnx'], 'x'],
  ] as const) {
    mkdirSync(v(...p.slice(0, -1)), { recursive: true });
    writeFileSync(v(...p), text);
  }
}

/** Three scenes back to back over `seconds`: what an agent writes to video/scenes.json. */
function scenes(seconds = 30) {
  return [
    { id: 'hook', title: 'The hook', startSec: 0, endSec: 4, onScreen: 'Docs, at last', screen: 'assets/screens/index.png' },
    { id: 'sign-in', title: 'Sign in', startSec: 4, endSec: 9 },
    { id: 'closing', title: 'Closing', startSec: 9, endSec: seconds },
  ];
}
const writeScenes = (scratch: string, value: unknown) => writeFileSync(join(scratch, 'video', 'scenes.json'), typeof value === 'string' ? value : JSON.stringify(value));

/** Every file under `dir` (relative, `/`-separated) with its bytes. */
function tree(dir: string): Record<string, string> {
  const outFiles: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), p);
      else outFiles[p] = readFileSync(join(d, e.name)).toString('base64');
    }
  };
  walk(dir, '');
  return outFiles;
}

describe('artifacts.exportVideo', () => {
  it('refuses a doc, board or whiteboard, a design with no files, an extra path key, and web mode; a cancelled dialog spawns nothing', async () => {
    const { h, pickFolder } = await rig({ picked: null });
    const p = await project(h);
    for (const kind of ['doc', 'board', 'whiteboard'] as const) {
      const a = await h.call('artifacts.create', { title: `A ${kind}`, kind, projectId: p.id, location: 'app-data' });
      expect(await h.fails('artifacts.exportVideo', { id: a.id, options: OPTIONS }), kind).toBe('invalid_input');
    }
    const empty = await h.services.artifacts.createLinked({ url: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm', projectId: p.id, location: 'app-data' });
    expect(empty.version).toBe(0);
    expect(await h.fails('artifacts.exportVideo', { id: empty.id, options: OPTIONS })).toBe('invalid_input');
    const art = await design(h, p.id);
    expect(await h.fails('artifacts.exportVideo', { id: art.id, options: OPTIONS, path: out() } as never)).toBe('invalid_input');
    expect(await h.fails('artifacts.exportVideo', { id: art.id, options: { ...OPTIONS, path: out() } } as never)).toBe('invalid_input');
    expect(await h.fails('artifacts.exportVideo', { id: 'missing', options: OPTIONS })).toBe('not_found');
    expect(pickFolder).not.toHaveBeenCalled();

    // The folder dialog closed: cancelled, and no agent.
    expect(await h.call('artifacts.exportVideo', { id: art.id, options: OPTIONS })).toEqual({ status: 'cancelled' });
    expect(pickFolder).toHaveBeenCalledWith('Choose where to save the video of Docs site');
    expect(await h.call('agents.list', undefined)).toEqual([]);

    const web = await rig({ platform: { web: true } });
    const wp = await project(web.h);
    const wart = await design(web.h, wp.id);
    expect(await web.h.fails('artifacts.exportVideo', { id: wart.id, options: OPTIONS })).toBe('unavailable');
    expect(web.pickFolder).not.toHaveBeenCalled();
  }, 60_000);

  it('stages the design, screenshots at the frame size and no voice helper, and spawns the brief as a video export agent', async () => {
    const { h, render: renderFn } = await rig({ failing: 'about.html' });
    const p = await project(h);
    const art = await design(h, p.id);
    const agent = await started(h, art.id, { ...OPTIONS, aspect: '9:16' });
    const scratch = agent.worktreePath!;

    // design/: every file of the current version.
    expect(tree(join(scratch, 'design'))).toEqual({
      'index.html': Buffer.from('<!doctype html><h1>Docs</h1>').toString('base64'),
      'about.html': Buffer.from('<!doctype html><h1>About</h1>').toString('base64'),
      'site.css': Buffer.from('h1 { color: red }').toString('base64'),
      'img/logo.png': LOGO.toString('base64'),
    });
    // Half size at scale 2: the PNG is the 9:16 frame. The failing page has none.
    expect(renderFn.mock.calls.map(([r]) => ({ width: r.width, height: r.height, scale: r.scale, as: r.as }))).toEqual([
      { width: 540, height: 960, scale: 2, as: 'png' },
      { width: 540, height: 960, scale: 2, as: 'png' },
    ]);
    expect(readdirSync(join(scratch, 'assets', 'screens'))).toEqual(['index.png']);
    expect(pngSize(readFileSync(join(scratch, 'assets', 'screens', 'index.png')))).toEqual(VIDEO_EXPORT_LIMITS.frames['9:16']);
    expect(existsSync(join(scratch, 'tools'))).toBe(false);

    const spec = h.services.agents.supervisor.spec(agent.id)!;
    expect(spec).toMatchObject({ purpose: 'video-export', workIn: 'artifact-folder', artifactId: art.id, title: 'Video of Docs site' });
    expect(spec.mode).not.toBe('bypassPermissions');
    expect(spec.goal).toBe(
      videoExportBrief({
        artifactId: art.id,
        title: 'Docs site',
        options: { goal: OPTIONS.goal!, durationSec: 30, aspect: '9:16', voice: null },
        pages: [
          { path: 'index.html', screenshot: 'assets/screens/index.png' },
          { path: 'about.html', screenshot: null },
        ],
        assets: ['img/logo.png'],
      }),
    );
    expect(spec.goal).toContain('`design/about.html`: no screenshot');
    expect(agent).toMatchObject({ purpose: 'video-export', videoExport: { artifactId: art.id, artifactTitle: 'Docs site', takes: [] } });
    expect(agent.videoExport!.picked).toBeTruthy();
  }, 60_000);

  it('with a voice, tools/speak.mjs is the packaged helper', async () => {
    const { h } = await rig();
    const p = await project(h);
    const art = await design(h, p.id);
    const agent = await started(h, art.id, { ...OPTIONS, voice: { id: 'af_heart', speed: 1 } });
    expect(readFileSync(join(agent.worktreePath!, 'tools', 'speak.mjs'), 'utf8')).toBe(readFileSync(join(REPO, 'apps', 'desktop', 'resources', 'video', 'speak.mjs'), 'utf8'));
    // electron-builder packages the helper as <resources>/video/speak.mjs.
    expect(readFileSync(join(REPO, 'apps', 'desktop', 'electron-builder.yml'), 'utf8')).toMatch(/- from: resources\/video\s+to: video/);
  }, 60_000);
});

describe('video export takes', () => {
  it('saves take-1, then take-2 without touching take-1; a second session gets its own folder; nothing ends the session but an archive', async () => {
    const { h, picked } = await rig();
    const p = await project(h);
    const art = await design(h, p.id);
    const agent = await started(h, art.id);
    // Its turn ended without a take: still on the Wall, nothing failed.
    expect(agent.archived).toBeUndefined();
    expect(agent.videoExport!.lastFailure).toBeUndefined();

    render(agent.worktreePath!);
    const one = await h.services.videoExport.finish(agent.id, art.id, { ok: true, note: 'First cut' });
    const session = join(picked, 'docs-site-video');
    expect(one).toMatchObject({ saved: true, take: 1, path: join(session, 'take-1') });
    const take1 = tree(join(session, 'take-1'));
    expect(Object.keys(take1).sort()).toEqual(['README.md', 'project/package.json', 'project/public/voice/scene-1.wav', 'project/src/content.ts', 'storyboard.md', 'video.mp4']);
    expect(take1['video.mp4']).toBe(MP4.toString('base64'));

    // The next take, from the same project: take-1 stays byte for byte.
    render(agent.worktreePath!, Buffer.concat([MP4, Buffer.from('take two')]));
    const two = await h.services.videoExport.finish(agent.id, art.id, { ok: true, note: 'Slower intro' });
    expect(two).toMatchObject({ saved: true, take: 2, path: join(session, 'take-2') });
    expect(tree(join(session, 'take-1'))).toEqual(take1);
    const s = (await agentOf(h, agent.id))!;
    expect(s.videoExport).toMatchObject({ folder: session, takes: [{ n: 1, path: join(session, 'take-1'), note: 'First cut' }, { n: 2, note: 'Slower intro' }] });

    // A failed take is recorded; the agent stays as it is.
    expect(await h.services.videoExport.finish(agent.id, art.id, { ok: false, reason: 'kokoro-js failed to install.' })).toEqual({ saved: false });
    const failed = (await agentOf(h, agent.id))!;
    expect(failed.videoExport).toMatchObject({ lastFailure: { reason: 'kokoro-js failed to install.' } });
    expect(failed.archived).toBeUndefined();

    // Another session of the same design: its own folder next to the first.
    const other = await started(h, art.id);
    render(other.worktreePath!);
    expect(await h.services.videoExport.finish(other.id, art.id, { ok: true })).toMatchObject({ take: 1, path: join(picked, 'docs-site-video (2)', 'take-1') });
    // Only a session's own agent, for its own design.
    await expect(h.services.videoExport.finish(other.id, 'another-design', { ok: true })).rejects.toThrow(/Only the video export agent/);

    // Show in folder: a recorded take; never another path.
    expect(await h.call('artifacts.revealExport', { path: join(session, 'take-1') })).toEqual({ ok: true });
    expect(await h.fails('artifacts.revealExport', { path: join(picked, 'elsewhere') })).toBe('forbidden_path');

    // oIDE never archives it; the user does, and the takes stay.
    await new Promise((r) => setTimeout(r, 300));
    expect((await agentOf(h, agent.id))?.archived).toBeUndefined();
    await h.call('agents.archive', { agentId: agent.id });
    expect(await agentOf(h, agent.id)).toBeUndefined();
    await expect(h.services.videoExport.finish(agent.id, art.id, { ok: true })).rejects.toThrow(/Only the video export agent/);
    expect(tree(join(session, 'take-1'))).toEqual(take1);
    expect(existsSync(join(session, 'take-2', 'video.mp4'))).toBe(true);
  }, 90_000);

  it('a missing file, a non-MP4, a file over the limit or a symlink out of the scratch folder is a tool error and writes nothing', async () => {
    const { h, picked } = await rig();
    const p = await project(h);
    const art = await design(h, p.id);
    const agent = await started(h, art.id);
    const scratch = agent.worktreePath!;
    const nothing = () => expect(readdirSync(picked)).toEqual([]);

    await expect(h.services.videoExport.finish(agent.id, art.id, { ok: true })).rejects.toThrow(/does not exist/);
    nothing();

    render(scratch, Buffer.from('not a video at all'));
    await expect(h.services.videoExport.finish(agent.id, art.id, { ok: true })).rejects.toThrow(/not an MP4/);
    nothing();

    const big = join(scratch, 'video', 'out', 'video.mp4');
    writeFileSync(big, MP4);
    truncateSync(big, VIDEO_EXPORT_LIMITS.mp4Bytes + 1);
    await expect(h.services.videoExport.finish(agent.id, art.id, { ok: true })).rejects.toThrow(/larger than/);
    nothing();

    // video/out is a link to a folder outside the scratch folder (a junction: no privilege needed on Windows).
    const outside = out();
    writeFileSync(join(outside, 'video.mp4'), MP4);
    cleanup(join(scratch, 'video', 'out'));
    symlinkSync(outside, join(scratch, 'video', 'out'), 'junction');
    await expect(h.services.videoExport.finish(agent.id, art.id, { ok: true })).rejects.toThrow(/not inside your working folder/);
    nothing();
    expect((await agentOf(h, agent.id))?.videoExport?.takes).toEqual([]);
  }, 60_000);

  it('a valid video/scenes.json lands in take-N/scenes.json and on the take; an invalid, oversized or linked-out one saves the take without scenes and says why', async () => {
    const { h, picked } = await rig();
    const p = await project(h);
    const art = await design(h, p.id);
    const agent = await started(h, art.id);
    const scratch = agent.worktreePath!;
    const session = join(picked, 'docs-site-video');
    const takes = async () => (await agentOf(h, agent.id))!.videoExport!.takes;

    // Take 1: valid scenes, copied byte for byte and recorded on the take.
    render(scratch);
    writeScenes(scratch, scenes());
    expect(await h.services.videoExport.finish(agent.id, art.id, { ok: true })).toEqual({ saved: true, take: 1, path: join(session, 'take-1'), scenes: 3 });
    expect(readFileSync(join(session, 'take-1', 'scenes.json'), 'utf8')).toBe(JSON.stringify(scenes()));
    expect((await takes())[0]?.scenes).toEqual(scenes());

    // Take 2: no scenes.json. The take is saved; the agent is told to write it.
    cleanup(join(scratch, 'video', 'scenes.json'));
    const two = await h.services.videoExport.finish(agent.id, art.id, { ok: true });
    expect(two).toMatchObject({ saved: true, take: 2, scenesProblem: 'video/scenes.json does not exist: write it before the next render.' });
    expect(existsSync(join(session, 'take-2', 'scenes.json'))).toBe(false);

    // Invalid: overlapping, past the video's length + 10%, an extra key, not JSON, oversized. Saved without scenes; the result says why.
    const bad: Array<[unknown, RegExp]> = [
      [[scenes()[0], { ...scenes()[1], startSec: 3 }], /not valid: \[1\]\.startSec: Scene "sign-in" starts at 3 s, before "hook" ends/],
      [scenes(34), /"closing" ends at 34 s, past the video's 30 s \(at most 33 s\)/],
      [[{ ...scenes()[0], extra: true }], /not valid: .*extra/],
      ['{ not json', /is not valid JSON/],
      [JSON.stringify(scenes()) + ' '.repeat(VIDEO_SCENE_LIMITS.fileBytes), /larger than 64 KB/],
    ];
    for (const [i, [value, why]] of bad.entries()) {
      writeScenes(scratch, value);
      const r = await h.services.videoExport.finish(agent.id, art.id, { ok: true });
      expect(r, String(i)).toMatchObject({ saved: true, take: i + 3 });
      expect((r as { scenesProblem?: string }).scenesProblem, String(i)).toMatch(why);
      expect((r as { scenes?: number }).scenes, String(i)).toBeUndefined();
      expect(existsSync(join(session, `take-${i + 3}`, 'video.mp4'))).toBe(true);
      expect(existsSync(join(session, `take-${i + 3}`, 'scenes.json'))).toBe(false);
    }
    // A UTF-8 byte order mark is fine.
    writeScenes(scratch, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(scenes()))]).toString('utf8'));
    expect(await h.services.videoExport.finish(agent.id, art.id, { ok: true })).toMatchObject({ take: 8, scenes: 3 });

    // A link to a scenes.json outside the scratch folder is refused (a file link may need a privilege on Windows).
    const outside = out();
    writeFileSync(join(outside, 'scenes.json'), JSON.stringify(scenes()));
    cleanup(join(scratch, 'video', 'scenes.json'));
    let linked = true;
    try {
      symlinkSync(join(outside, 'scenes.json'), join(scratch, 'video', 'scenes.json'), 'file');
    } catch (e) {
      if (!/EPERM|EACCES/.test(String(e))) throw e;
      linked = false;
    }
    if (linked) {
      expect(await h.services.videoExport.finish(agent.id, art.id, { ok: true })).toMatchObject({ saved: true, take: 9, scenesProblem: 'video/scenes.json is not inside your working folder.' });
      expect(existsSync(join(session, 'take-9', 'scenes.json'))).toBe(false);
    }
    expect((await takes()).map((t) => t.scenes?.length ?? 0)).toEqual([3, 0, 0, 0, 0, 0, 0, 3, ...(linked ? [0] : [])]);
  }, 90_000);

  it('with fake-claude as the video agent, take 1 is saved with its 3 scenes', async () => {
    const { h, picked } = await rig();
    const p = await project(h);
    const art = await design(h, p.id);
    const res = await h.call('artifacts.exportVideo', { id: art.id, options: { ...OPTIONS, goal: `${OPTIONS.goal} [fake-scenario:video-export]` } });
    expect(res.status).toBe('started');
    const agentId = (res as { agentId: string }).agentId;
    const s = await waitFor(async () => {
      const a = await agentOf(h, agentId);
      return a?.videoExport?.takes.length ? a : undefined;
    }, 'take 1 from fake-claude');
    const take = s.videoExport!.takes[0]!;
    expect(take).toMatchObject({ n: 1, note: 'First cut' });
    expect(take.scenes?.map((x) => [x.id, x.startSec, x.endSec])).toEqual([
      ['intro', 0, 4],
      ['features', 4, 27],
      ['closing', 27, 30],
    ]);
    expect(JSON.parse(readFileSync(join(picked, 'docs-site-video', 'take-1', 'scenes.json'), 'utf8'))).toEqual(take.scenes);
  }, 90_000);

  it('after a restart, the next finish of the same agent is take-3 and Show in folder still opens take-1', async () => {
    const r1 = await rig();
    const p = await project(r1.h);
    const art = await design(r1.h, p.id);
    const agent = await started(r1.h, art.id);
    render(agent.worktreePath!);
    await r1.h.services.videoExport.finish(agent.id, art.id, { ok: true });
    await r1.h.services.videoExport.finish(agent.id, art.id, { ok: true });
    open.splice(open.indexOf(r1.h), 1);
    await r1.h.close();

    const r2 = await rig({ userData: r1.h.userData });
    const back = await waitFor(async () => agentOf(r2.h, agent.id), 'video agent restored');
    expect(back.videoExport?.takes.map((t) => t.n)).toEqual([1, 2]);
    const session = join(r1.picked, 'docs-site-video');
    expect(await r2.h.services.videoExport.finish(agent.id, art.id, { ok: true, note: 'After the restart' })).toMatchObject({ saved: true, take: 3, path: join(session, 'take-3') });
    expect(readdirSync(session).sort()).toEqual(['take-1', 'take-2', 'take-3']);
    expect(await r2.h.call('artifacts.revealExport', { path: join(session, 'take-1') })).toEqual({ ok: true });
    expect(r2.h.services.platform.revealPath).toHaveBeenCalledWith(resolve(session, 'take-1'));
  }, 90_000);
});
