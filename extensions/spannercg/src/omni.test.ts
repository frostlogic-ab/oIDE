import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ConfirmOptions } from '@oide/extension-api';
import { describe, expect, it, vi } from 'vitest';
import { CLI_FILES, createInstaller, INSTALL } from '../dist/install.js';
import { CANCEL_SIGN_IN, CONNECT, GET_GCLOUD, GUIDE, SIGN_IN } from '../dist/cloud.js';
import { CHECK, createArgs, createOmni, GET_DOCKER, IMAGE, LICENCE, NAME, pullProgress, READ_LICENCE, REMOVE, startOmni, USE } from '../dist/omni.js';
import { Computer, container, OURS, type World } from './omni-stand-in.test.helper.js';
import { PINNED, standInContext } from './stand-in.test.helper.js';

const TIMEOUT = 60_000;

/** Runs `fn` on a computer of its own, so the tests run side by side. */
const on = (world: Partial<World>, fn: (pc: Computer) => Promise<void>) => async () => {
  const pc = new Computer(world);
  try {
    await fn(pc);
  } finally {
    pc.dispose();
  }
};
const titles = (c: ReturnType<typeof standInContext>) => c.status()?.actions?.map((a) => a.title);
const accepted = (pc: Computer) => JSON.parse(readFileSync(path.join(pc.s.storagePath, 'omni.json'), 'utf8')) as { accepted: Record<string, string> };

/** oIDE with a running Spanner Omni that it set up. */
async function running(pc: Computer, opts?: Parameters<Computer['start']>[1]) {
  const c = await pc.start(() => true, opts);
  await c.omni.use();
  expect(c.status()?.text).toBe('Local Spanner Omni is running');
  return c;
}

describe.concurrent('local Spanner Omni: what projects are indexed into', () => {
  const last = async (pc: Computer, answer = true) => {
    const seen: unknown[] = [];
    const c = await pc.start(() => answer, { onDatabase: (d) => seen.push(d) });
    return { ...c, seen };
  };

  const local = (pc: Computer) => ({ kind: 'local' as const, endpoint: `localhost:${pc.world().container!.port}`, registryDatabase: 'codegraph-registry' });

  it('notices before a job that the person connected spannercg to Cloud Spanner meanwhile', { timeout: TIMEOUT }, on({ reachable: ['team'] }, async (pc) => {
    const c = await last(pc);
    await c.omni.use();
    const db = local(pc);
    expect(await c.omni.isConnected(db)).toBe(true);
    pc.connect({ instance: 'team' });
    expect(await c.omni.isConnected(db)).toBe(false);
    // At once, so that nothing else starts with the old one.
    expect(c.seen.at(-1)).toBeUndefined();
    await vi.waitFor(() => expect(c.seen.at(-1)).toEqual({ kind: 'shared', cloud: { instance: 'team', registryDatabase: 'codegraph-registry' } }), { timeout: 10_000 });
  }));

  it("still notices that after a Connect to Cloud Spanner that failed", { timeout: TIMEOUT }, on({}, async (pc) => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as net.AddressInfo;
    const endpoint = `127.0.0.1:${port}`;
    await new Promise((r) => server.close(r));
    pc.connect({ backend: 'omni', endpoint });
    const c = await pc.start(undefined, { lookAgainMs: 1000 });
    expect(c.status()?.text).toBe("spannercg's database cannot be reached");
    c.settings.set('spannercg.cloudProject', 'acme-prod');
    c.settings.set('spannercg.cloudInstance', 'team-graph');
    // There is no gcloud here.
    await c.omni.connectCloud();
    await vi.waitFor(() => expect(c.status()?.text).toMatch(/needs the Google Cloud CLI/), { timeout: 10_000 });
    expect(c.status()?.actions?.map((a) => a.command)).toContain(CHECK);
    pc.change((w) => w.reachable.push(endpoint));
    const back = net.createServer((s) => s.end());
    await new Promise<void>((r) => back.listen(port, '127.0.0.1', r));
    try {
      await vi.waitFor(() => expect(c.status()?.text).toBe('spannercg is connected to a database'), { timeout: 20_000 });
    } finally {
      back.close();
    }
  }));

  it("notices by itself when the person's own database, which was down at the start, is there", { timeout: TIMEOUT }, on({}, async (pc) => {
    const server = net.createServer((s) => s.destroy());
    const listen = (port: number) => new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
    await listen(0);
    const { port } = server.address() as net.AddressInfo;
    await new Promise((r) => server.close(r));
    const db = { kind: 'local', endpoint: `127.0.0.1:${port}` };
    pc.connect({ backend: 'omni', endpoint: db.endpoint });
    const seen: unknown[] = [];
    const c = await pc.start(() => true, { onDatabase: (d) => seen.push(d), lookAgainMs: 20 });
    expect(c.status()?.text).toBe("spannercg's database cannot be reached");
    // While nothing listens it starts no program to find out.
    await new Promise((r) => setTimeout(r, 300));
    expect(seen).toEqual([undefined, undefined]);
    expect(pc.runs('spannercg')).toHaveLength(1);
    try {
      // The port answers before the database does.
      await listen(port);
      await vi.waitFor(() => expect(pc.runs('spannercg').length).toBeGreaterThan(1), { timeout: 10_000 });
      expect(seen.at(-1)).toBeUndefined();
      pc.change((w) => w.reachable.push(db.endpoint));
      await vi.waitFor(() => expect(seen.at(-1)).toEqual(db), { timeout: 10_000 });
      expect(c.status()?.text).toBe('spannercg is connected to a database');
      const runs = pc.runs('spannercg').length;
      await new Promise((r) => setTimeout(r, 300));
      expect(pc.runs('spannercg')).toHaveLength(runs);
    } finally {
      server.close();
    }
  }));

  it('none, then a local one, and nothing while it is down', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await last(pc);
    expect(c.seen).toEqual([undefined, { kind: 'none' }]);
    await c.omni.use();
    expect(c.seen.slice(2)).toEqual([undefined, local(pc)]);
    pc.docker('stop', NAME);
    await vi.waitFor(() => expect(c.status()?.text).toBe('Local Spanner Omni was stopped'), { timeout: 10_000 });
    await vi.waitFor(() => expect(c.seen.at(-1)).toBeUndefined());
  }));

  it('none when it never worked, so that projects do not wait for it', { timeout: TIMEOUT }, on({ up: false }, async (pc) => {
    const c = await last(pc);
    await c.omni.use();
    expect(c.status()?.text).toBe('Docker is not running');
    expect(c.seen.at(-1)).toEqual({ kind: 'none' });
  }));

  it('still the local one when the person does not remove it after all', { timeout: TIMEOUT }, on({}, async (pc) => {
    let yes = true;
    const seen: unknown[] = [];
    const c = await pc.start(() => yes, { onDatabase: (d) => seen.push(d) });
    await c.omni.use();
    yes = false;
    await c.omni.remove();
    expect(seen.at(-1)).toEqual(local(pc));
  }));

  it.each([
    ["the person's own on this computer", { backend: 'omni', endpoint: 'localhost:15000' }, ['localhost:15000'], { kind: 'local', endpoint: 'localhost:15000' }],
    ["the person's own on this computer, not running", { backend: 'omni', endpoint: 'localhost:15000' }, [], undefined],
    ['one on another computer', { backend: 'omni', endpoint: 'db.example.com:15000' }, ['db.example.com:15000'], { kind: 'shared' }],
    ['Cloud Spanner', { instance: 'team' }, ['team'], { kind: 'shared', cloud: { instance: 'team', registryDatabase: 'codegraph-registry' } }],
    ['Cloud Spanner, not reachable', { instance: 'team' }, [], { kind: 'shared', cloud: { instance: 'team', registryDatabase: 'codegraph-registry' } }],
  ])('%s', { timeout: TIMEOUT }, async (_, config, reachable, expected) => {
    await on({ reachable }, async (pc) => {
      pc.connect(config as Record<string, string>);
      const c = await last(pc);
      expect(c.seen.at(-1)).toEqual(expected);
    })();
  });
});

describe.concurrent('local Spanner Omni: setup', () => {
  it('offers it, and after a yes goes from nothing to a running database that spannercg uses', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await pc.start();
    expect(c.status()).toMatchObject({ state: 'ok', text: 'spannercg is ready; no database is connected', actions: [{ command: USE, title: 'Use local Spanner Omni' }, { command: READ_LICENCE, title: 'Read the licence' }] });
    expect(c.questions).toEqual([]);
    expect(pc.runs('docker')).toEqual([]);

    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'ok', text: 'Local Spanner Omni is running' });
    expect(titles(c)).toEqual(['Remove local Spanner Omni', 'Read the licence']);
    expect(pc.changes()).toEqual(['pull', 'network create', 'volume create', 'create', 'start']);
    const { container: made, volume, network } = pc.world();
    expect(made).toMatchObject({ labels: OURS, image: IMAGE, hostIp: '127.0.0.1', running: true });
    expect([volume?.labels, network?.labels]).toEqual([OURS, OURS]);
    expect(pc.runs('spannercg')).toContain(`setup --backend omni --endpoint localhost:${made!.port}`);
    expect(JSON.parse(readFileSync(pc.config, 'utf8'))).toMatchObject({ backend: 'omni', endpoint: `localhost:${made!.port}` });

    const downloading = c.statuses.filter((s) => s.text.startsWith('Downloading'));
    expect(downloading.map((s) => s.progress)).toEqual([0, 0.5, 1]);
    for (const step of ['Creating', 'Starting', 'Connecting']) expect(c.statuses.some((s) => s.state === 'working' && s.text.startsWith(step))).toBe(true);
  }));

  it('publishes the port on 127.0.0.1 and never on all interfaces', () => {
    const args = createArgs(15010);
    expect(args.filter((a) => a === '-p')).toHaveLength(1);
    expect(args[args.indexOf('-p') + 1]).toBe('127.0.0.1:15010:15000');
    expect(args.slice(0, args.indexOf(IMAGE)).join(' ')).not.toMatch(/0\.0\.0\.0|--publish|-P\b|host/);
    expect(args[args.indexOf('--network') + 1]).toBe(NAME);
  });

  it('replaces a container of its own that is published on all interfaces', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    c.omni.dispose();
    pc.change((w) => (w.container!.hostIp = '0.0.0.0'));
    const next = await pc.start();
    expect(next.status()?.text).toBe('Local Spanner Omni is running');
    expect(pc.world().container).toMatchObject({ hostIp: '127.0.0.1', running: true });
  }));

  it('uses a free port when its own is taken, and gives it to spannercg', { timeout: TIMEOUT }, on({}, async (pc) => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      await running(pc, { port });
    } finally {
      server.close();
    }
    const used = pc.world().container!.port;
    expect(used).not.toBe(port);
    expect(pc.runs('spannercg')).toContain(`setup --backend omni --endpoint localhost:${used}`);
  }));

  it('starts its container again with oIDE, without asking or downloading', { timeout: TIMEOUT }, on({}, async (pc) => {
    const first = await running(pc);
    first.omni.dispose();
    await vi.waitFor(() => expect(pc.world().container?.running).toBe(false), { timeout: 10_000 });
    const before = { changes: pc.changes().length, setups: pc.runs('spannercg').filter((r) => r.startsWith('setup')).length };

    const next = await pc.start();
    expect(next.status()).toMatchObject({ state: 'ok', text: 'Local Spanner Omni is running' });
    expect(next.questions).toEqual([]);
    expect(pc.changes().slice(before.changes)).toEqual(['start']);
    expect(pc.runs('spannercg').filter((r) => r.startsWith('setup'))).toHaveLength(before.setups);
  }));

  it('makes a new container on another port, with the same volume, when the old port is taken at a restart', { timeout: TIMEOUT }, on({}, async (pc) => {
    const first = await running(pc);
    first.omni.dispose();
    await vi.waitFor(() => expect(pc.world().container?.running).toBe(false), { timeout: 10_000 });
    const old = pc.world().container!.port;
    pc.change((w) => w.taken.push(old));

    const next = await pc.start();
    expect(next.status()?.text).toBe('Local Spanner Omni is running');
    const { port } = pc.world().container!;
    expect(port).not.toBe(old);
    expect(JSON.parse(readFileSync(pc.config, 'utf8'))).toMatchObject({ endpoint: `localhost:${port}` });
    expect(pc.changes().filter((r) => r.startsWith('volume'))).toEqual(['volume create']);
  }));

  it('stops only its own container, with two minutes to finish, and does not wait for it', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    const { id } = pc.world().container!;
    c.omni.dispose();
    await vi.waitFor(() => expect(pc.runs('docker')).toContain(`stop -t 120 ${id}`), { timeout: 10_000 });
  }));
});

describe.concurrent('local Spanner Omni: consent', () => {
  it('downloads nothing before the yes, and names the licence and its limits', { timeout: TIMEOUT }, on({}, async (pc) => {
    let atQuestion: string[] | undefined;
    const c = await pc.start(() => ((atQuestion = pc.changes()), true));
    await c.omni.use();
    expect(atQuestion).toEqual([]);
    expect(pc.changes()[0]).toBe('pull');

    const q = c.questions[0] as ConfirmOptions & { detail: string };
    expect(c.questions).toHaveLength(1);
    for (const part of [LICENCE.name, LICENCE.url, 'NOT be used in production or for commercial purposes', 'non-production and non-commercial', '463 MB', '1.2 GB', '8 GB', 'only on this computer']) expect(q.detail).toContain(part);
    // oIDE refuses longer questions.
    expect(q.detail.length).toBeLessThan(2000);
    expect(q.detail.split('\n').length).toBeLessThanOrEqual(20);
  }));

  it('after Cancel changes nothing and offers it again', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await pc.start(() => false);
    await c.omni.use();
    expect(pc.changes()).toEqual([]);
    expect(existsSync(pc.config)).toBe(false);
    expect(titles(c)).toEqual(['Use local Spanner Omni', 'Read the licence']);
  }));

  it('remembers which licence version was accepted and when, and asks again when it or the image changed', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    const file = path.join(pc.s.storagePath, 'omni.json');
    const state = accepted(pc);
    expect(state.accepted).toMatchObject({ licence: LICENCE.url, version: LICENCE.version, image: IMAGE });
    expect(Date.now() - Date.parse(state.accepted['at']!)).toBeLessThan(TIMEOUT);
    c.omni.dispose();
    await vi.waitFor(() => expect(pc.world().container?.running).toBe(false), { timeout: 10_000 });

    for (const change of [{ version: 'April 1, 2020' }, { image: 'spanner-omni:old' }]) {
      writeFileSync(file, JSON.stringify({ ...state, accepted: { ...state.accepted, ...change } }));
      const next = await pc.start(() => true);
      expect(next.status()).toMatchObject({ state: 'attention', text: 'Spanner Omni has a new version or licence' });
      expect(pc.world().container?.running).toBe(false);
      await next.omni.use();
      expect(next.questions).toHaveLength(1);
      expect(next.status()?.text).toBe('Local Spanner Omni is running');
      expect(accepted(pc).accepted).toMatchObject({ version: LICENCE.version, image: IMAGE });
      next.omni.dispose();
      await vi.waitFor(() => expect(pc.world().container?.running).toBe(false), { timeout: 10_000 });
    }
  }));

  it('opens the licence and the Docker page from its buttons', on({}, async (pc) => {
    const c = standInContext(pc.s.storagePath);
    startOmni(c.ctx);
    expect([...c.commands.keys()].sort()).toEqual([USE, CHECK, REMOVE, READ_LICENCE, GET_DOCKER, CONNECT, SIGN_IN, CANCEL_SIGN_IN, GET_GCLOUD, GUIDE].sort());
    await c.commands.get(READ_LICENCE)!();
    await c.commands.get(GET_DOCKER)!();
    expect(c.opened).toEqual([LICENCE.url, 'https://docs.docker.com/get-started/get-docker/']);
  }));
});

describe.concurrent('local Spanner Omni: what is not oIDE\'s', () => {
  it('uses a working connection as it is and starts no Docker', { timeout: TIMEOUT }, on({ reachable: ['localhost:15000', 'team'] }, async (pc) => {
    for (const config of [{ backend: 'omni', endpoint: 'localhost:15000' }, { project: 'p', instance: 'team' }] as Array<Record<string, string>>) {
      const before = pc.connect(config);
      const c = await pc.start();
      expect(c.status()).toMatchObject({ state: 'ok', text: 'spannercg is connected to a database' });
      expect(titles(c)).toEqual([]);
      await c.omni.use();
      expect(c.questions).toEqual([]);
      expect(readFileSync(pc.config, 'utf8')).toBe(before);
    }
    expect(pc.runs('docker')).toEqual([]);
    expect(pc.runs('spannercg').every((r) => r === 'repos --json')).toBe(true);
  }));

  it('says nothing about Cloud Spanner until its settings are filled in, and offers it soon after that', { timeout: TIMEOUT }, on({ reachable: ['localhost:15000'] }, async (pc) => {
    pc.connect({ backend: 'omni', endpoint: 'localhost:15000' });
    const c = await pc.start(undefined, { settingsLookMs: 10 });
    await new Promise((r) => setTimeout(r, 100));
    expect(JSON.stringify(c.statuses)).not.toMatch(/cloud/i);
    c.settings.set('spannercg.cloudInstance', 'team-graph');
    await vi.waitFor(() => expect(c.status()).toMatchObject({ state: 'ok', actions: [{ command: CONNECT, title: 'Connect to Cloud Spanner' }] }));
  }));

  it('does not replace a connection that cannot be reached, or a config it cannot read', { timeout: TIMEOUT }, on({}, async (pc) => {
    pc.connect({ backend: 'omni', endpoint: 'localhost:15000' });
    const c = await pc.start();
    expect(c.status()).toMatchObject({ state: 'attention', text: "spannercg's database cannot be reached", actions: [{ command: CHECK, title: 'Check again' }] });
    writeFileSync(pc.config, '{ not json');
    await c.omni.use();
    expect(c.status()?.state).toBe('attention');
    expect(readFileSync(pc.config, 'utf8')).toBe('{ not json');
    expect(pc.runs('docker')).toEqual([]);
  }));

  it('leaves a connection alone that the person made during the download', { timeout: TIMEOUT }, on({ reachable: ['team'] }, async (pc) => {
    let before = '';
    const c = await pc.start(() => ((before = pc.connect({ project: 'p', instance: 'team' })), true));
    await c.omni.use();
    expect(readFileSync(pc.config, 'utf8')).toBe(before);
    expect(c.status()?.text).toBe('spannercg is connected to a database');
    expect(pc.world().container?.running).toBe(false);
  }));

  it('never starts, stops or removes a container without its label', { timeout: TIMEOUT }, on({}, async (pc) => {
    for (const isRunning of [false, true]) {
      const theirs = container({ running: isRunning });
      pc.change((w) => (w.container = theirs));
      const c = await pc.start(() => true);
      await c.omni.use();
      expect(c.status()).toMatchObject({ state: 'error', text: `A Docker container that is not oIDE's is named ${NAME}` });
      await c.omni.remove();
      expect(c.status()?.state).toBe('error');
      c.omni.dispose();
      expect(pc.world().container).toEqual(theirs);
    }
    expect(pc.changes()).toEqual([]);
  }));
});

describe.concurrent('local Spanner Omni: failures', () => {
  it('says that Docker is missing, with a link', { timeout: TIMEOUT }, on({}, async (pc) => {
    pc.s.remove('docker');
    const c = await pc.start();
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'attention', text: 'Local Spanner Omni needs Docker, which was not found' });
    expect(c.status()?.actions?.slice(0, 2)).toEqual([{ command: GET_DOCKER, title: 'Get Docker' }, { command: USE, title: 'Retry' }]);
    expect(c.questions).toEqual([]);
  }));

  it('says that Docker is not running, and goes on after Retry', { timeout: TIMEOUT }, on({ up: false }, async (pc) => {
    const c = await pc.start();
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'attention', text: 'Docker is not running' });
    expect(titles(c)?.[0]).toBe('Retry');
    expect(c.questions).toEqual([]);
    pc.change((w) => (w.up = true));
    await c.omni.use();
    expect(c.status()?.text).toBe('Local Spanner Omni is running');
  }));

  it('refuses a Docker on another computer', { timeout: TIMEOUT }, on({ host: 'tcp://10.0.0.5:2375' }, async (pc) => {
    const c = await pc.start();
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'error', text: 'Docker is set to use another computer' });
    expect(pc.runs('docker')).toHaveLength(1);
  }));

  it('says that the download failed; Retry does not ask again', { timeout: TIMEOUT }, on({ pull: 'fail' }, async (pc) => {
    const c = await pc.start();
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'error', text: 'The download of Spanner Omni failed' });
    expect(c.status()?.detail).toMatch(/Check the internet connection/);
    expect(titles(c)?.[0]).toBe('Retry');
    // Also after a restart of oIDE it does not go on by itself.
    const next = await pc.start();
    expect(next.status()).toMatchObject({ state: 'attention', text: 'Local Spanner Omni is not set up yet' });
    pc.change((w) => (w.pull = 'ok'));
    await next.omni.use();
    expect(next.status()?.text).toBe('Local Spanner Omni is running');
    expect([...c.questions, ...next.questions]).toHaveLength(1);
  }));

  it('says that it was not ready in time, and waits again after Retry', { timeout: TIMEOUT }, on({ ready: false }, async (pc) => {
    const c = await pc.start(undefined, { readyTimeoutMs: 100 });
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'error', text: 'Local Spanner Omni was not ready in time' });
    expect(c.status()?.detail).toContain('Starting server');
    expect(titles(c)?.[0]).toBe('Retry');
    pc.change((w) => (w.ready = true));
    await c.omni.use();
    expect(c.status()?.text).toBe('Local Spanner Omni is running');
    expect(pc.changes().filter((r) => r === 'start')).toHaveLength(1);
  }));

  it('starts a crashed container again', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    const shown = c.statuses.length;
    pc.change((w) => Object.assign(w.container!, { running: false, exit: 137 }));
    await vi.waitFor(() => expect(c.statuses.slice(shown).at(-1)?.text).toBe('Local Spanner Omni is running'), { timeout: 20_000 });
    expect(c.statuses[shown]).toMatchObject({ state: 'attention', text: 'Local Spanner Omni stopped by itself; starting it again (1 of 3)' });
    expect(pc.world().container).toMatchObject({ running: true, starts: 2 });
  }));

  it('ends in one error when it keeps crashing', { timeout: TIMEOUT }, on({ crashes: 1000 }, async (pc) => {
    const c = await pc.start();
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'error', text: 'Local Spanner Omni keeps stopping by itself' });
    expect(titles(c)?.[0]).toBe('Start again');
    expect(c.statuses.filter((s) => s.state === 'error')).toHaveLength(1);
    expect(pc.changes().filter((r) => r === 'start')).toHaveLength(4);
    const waits = c.statuses.filter((s) => s.text.includes('starting it again')).map((s) => s.text.slice(-8));
    expect(waits).toEqual(['(1 of 3)', '(2 of 3)', '(3 of 3)']);
    const seen = c.statuses.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(c.statuses).toHaveLength(seen);
  }));

  it('counts crashes after it ran, too', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    for (let i = 0; i < 4; i++) {
      const shown = c.statuses.length;
      pc.change((w) => Object.assign(w.container!, { running: false, exit: 137 }));
      await vi.waitFor(() => expect(c.statuses.slice(shown).at(-1)?.text).toMatch(/is running|keeps stopping/), { timeout: 20_000 });
    }
    expect(c.status()).toMatchObject({ state: 'error', text: 'Local Spanner Omni keeps stopping by itself' });
    expect(pc.world().container).toMatchObject({ running: false, starts: 4 });
  }));

  it('says that something else stopped it, and leaves it stopped', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    // Docker's default stop is too short for it and ends in 137, like a crash; a longer one ends in 0.
    for (const [args, exit] of [[[], 137], [['-t', '120'], 0]] as const) {
      const shown = c.statuses.length;
      pc.docker('stop', ...args, NAME);
      await vi.waitFor(() => expect(c.status()).toMatchObject({ state: 'attention', text: 'Local Spanner Omni was stopped' }), { timeout: 20_000 });
      expect(c.statuses.slice(shown).some((s) => s.text.includes('by itself'))).toBe(false);
      expect(pc.world().container).toMatchObject({ running: false, exit });
      expect(titles(c)?.[0]).toBe('Start again');
      await c.omni.use();
      expect(c.status()?.text).toBe('Local Spanner Omni is running');
    }
  }));

  it('goes on by itself after a stop of the last oIDE that is still under way', { timeout: TIMEOUT }, on({}, async (pc) => {
    const first = await running(pc);
    first.omni.dispose();
    await vi.waitFor(() => expect(pc.world().container?.running).toBe(false), { timeout: 10_000 });
    pc.change((w) => (w.container!.running = true));
    const start = pc.start();
    await vi.waitFor(() => expect(pc.runs('docker').filter((r) => r.startsWith('logs')).length).toBeGreaterThan(2), { timeout: 20_000 });
    pc.change((w) => (w.container!.running = false));
    const next = await start;
    expect(next.status()?.text).toBe('Local Spanner Omni is running');
    expect(next.statuses.some((s) => s.state !== 'working' && s.state !== 'ok')).toBe(false);
  }));

  it('keeps a failed update of the CLI as the headline', { timeout: TIMEOUT }, on({}, async (pc) => {
    pc.s.remove('spannercg');
    const { ctx, status, statuses } = standInContext(pc.s.storagePath);
    const older = path.join(pc.s.dir, 'older');
    mkdirSync(older);
    for (const f of ['package.json', 'package-lock.json']) writeFileSync(path.join(older, f), readFileSync(path.join(CLI_FILES, f), 'utf8').replaceAll(`"${PINNED}"`, '"0.1.18"'));
    await createInstaller(ctx, { env: pc.s.env, cliFiles: older }).start();
    expect(status()?.text).toContain('0.1.18 is installed');

    pc.s.npm('ENOTFOUND');
    const omni = createOmni(ctx, { env: pc.s.env });
    let checked: Promise<void> | undefined;
    const installer = createInstaller(ctx, { env: pc.s.env, onReady: (cli) => (checked = omni.cliReady(cli)) });
    await installer.install();
    await checked;
    expect(status()).toMatchObject({ state: 'error', text: 'No connection to the npm registry', actions: [{ command: INSTALL, title: 'Retry the install' }] });
    expect(status()?.detail).toContain('spannercg is connected to a database');
    pc.s.npm('ok');
    const seen = statuses.length;
    await installer.install();
    await checked;
    expect(statuses.length).toBeGreaterThan(seen);
    expect(status()).toMatchObject({ state: 'ok', text: 'spannercg is connected to a database' });
  }));

  it('keeps it also while Spanner Omni runs, until the person turns to that', { timeout: TIMEOUT }, on({}, async (pc) => {
    const c = await running(pc);
    const shown = c.statuses.length;
    await c.omni.cliReady({ program: pc.spannercg, status: { state: 'error', text: 'No connection to the npm registry', actions: [{ command: INSTALL, title: 'Retry' }] } });
    // One error, so one toast.
    expect(new Set(c.statuses.slice(shown).map((s) => `${s.state} ${s.text}`))).toEqual(new Set(['error No connection to the npm registry']));
    expect(c.status()?.detail).toContain('Local Spanner Omni is running');
    expect(titles(c)).toEqual(['Retry the install', 'Remove local Spanner Omni', 'Read the licence']);
    await c.omni.use();
    expect(c.status()).toMatchObject({ state: 'ok', text: 'Local Spanner Omni is running' });
  }));

  it('reads how much of a download is done', () => {
    expect(pullProgress('sha256:22ec: Pulling from spanner-omni/images/spanner-omni\n')).toBe(0);
    expect(pullProgress('ae14a072e71d: Pulling fs layer\ne16a2b501265: Pulling fs layer\nae14a072e71d: Download complete\n')).toBe(0.25);
    expect(pullProgress('ae14a072e71d: Already exists\ne16a2b501265: Pull complete\n')).toBe(1);
  });
});

describe.concurrent('local Spanner Omni: remove', () => {
  it('deletes container, volume, network, image and connection after a danger question', { timeout: TIMEOUT }, on({}, async (pc) => {
    let answer = true;
    const c = await pc.start(() => answer);
    await c.omni.use();
    answer = false;
    await c.omni.remove();
    const q = c.questions[1]!;
    expect(q).toMatchObject({ danger: true, confirmLabel: 'Remove' });
    expect(q.message).toContain('Every local index stored in it is lost');
    expect(pc.world().container?.running).toBe(true);

    answer = true;
    await c.omni.remove();
    const w = pc.world();
    expect([w.container, w.volume, w.network, w.images]).toEqual([undefined, undefined, undefined, []]);
    expect(existsSync(pc.config)).toBe(false);
    expect(titles(c)).toEqual(['Use local Spanner Omni', 'Read the licence']);
    // From nothing again, so it asks again.
    await c.omni.use();
    expect(c.questions).toHaveLength(4);
  }));

  it('deletes the image of an older version in the end, also when the download of the new one failed first', { timeout: TIMEOUT }, on({}, async (pc) => {
    const old = 'us-docker.pkg.dev/spanner-omni/images/spanner-omni@sha256:0123';
    const first = await running(pc);
    first.omni.dispose();
    await vi.waitFor(() => expect(pc.world().container?.running).toBe(false), { timeout: 10_000 });
    // As an oIDE with the older version left it.
    const file = path.join(pc.s.storagePath, 'omni.json');
    const state = accepted(pc);
    writeFileSync(file, JSON.stringify({ ...state, accepted: { ...state.accepted, image: old }, pulled: [old] }));
    pc.change((w) => ((w.images = [old]), (w.container!.image = old), (w.pull = 'fail')));

    const c = await pc.start();
    await c.omni.use();
    expect(c.status()?.text).toBe('The download of Spanner Omni failed');
    expect(pc.world().images).toEqual([old]);
    pc.change((w) => ((w.pull = 'ok'), (w.inUse = [old])));
    await c.omni.use();
    expect(c.status()?.text).toBe('Local Spanner Omni is running');
    expect(pc.world().images).toEqual([old, IMAGE]);
    // Docker did not let it go; Remove tries again.
    pc.change((w) => (w.inUse = []));
    await c.omni.remove();
    expect(pc.world().images).toEqual([]);
  }));

  it('keeps an image that was there before, and a connection the person made since', { timeout: TIMEOUT }, on({ images: [IMAGE], reachable: ['team'] }, async (pc) => {
    const c = await running(pc);
    expect(pc.changes()).not.toContain('pull');
    const theirs = pc.connect({ project: 'p', instance: 'team' });
    await c.omni.remove();
    expect(pc.world()).toMatchObject({ images: [IMAGE] });
    expect(pc.world().container).toBeUndefined();
    expect(readFileSync(pc.config, 'utf8')).toBe(theirs);
  }));
});
