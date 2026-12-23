import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConfirmOptions } from '@oide/extension-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activate } from '../dist/host.js';
import { existingSetup, programCommand, resolveBinary } from '../dist/spannercg.js';
import { Computer } from './omni-stand-in.test.helper.js';
import { standInContext } from './stand-in.test.helper.js';

const dirs: string[] = [];
const cleanups: (() => void)[] = [];

function tmp(prefix: string): string {
  const d = mkdtempSync(path.join(os.tmpdir(), `oide-spannercg-${prefix}-`));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const soon = { timeout: 30_000, interval: 50 };

/** The extension as oIDE starts it, on a computer with Docker and, unless `cli` is false, spannercg on PATH. */
function start(opts: { cli?: boolean; trusted?: boolean; answer?: (q: ConfirmOptions) => boolean; before?: (dir: string) => void } = {}) {
  const pc = new Computer();
  if (opts.cli === false) pc.s.remove('spannercg');
  for (const key of Object.keys(process.env)) if (/^path$/i.test(key) && key !== 'PATH') vi.stubEnv(key, undefined);
  for (const [key, value] of Object.entries(pc.s.env)) vi.stubEnv(key, value);
  const project = { id: 'p1', name: 'billing', path: path.join(pc.s.dir, 'billing'), trusted: opts.trusted ?? true };
  mkdirSync(project.path);
  opts.before?.(project.path);
  const c = standInContext(pc.s.storagePath, opts.answer);
  c.projects.push(project);
  activate(c.ctx);
  cleanups.push(() => {
    for (const d of c.ctx.subscriptions) d.dispose();
    pc.dispose();
  });
  const setUp = async (projectId = 'p1') => ((await c.commands.get('spannercg.setupProject')!({ projectId, projectPath: 'C:\\somewhere\\else' })) as { message: string }).message;
  return { ...c, pc, project, setUp, projectState: () => c.projectStatus.get('p1') };
}

describe('spannercg host: Set up spannercg', () => {
  it('registers the project-menu command and every button', () => {
    const { commands } = start({ cli: false, answer: () => false });
    expect([...commands.keys()].sort()).toEqual(
      ['spannercg.setupProject', 'spannercg.indexProject', 'spannercg.cancelIndex', 'spannercg.syncProject', 'spannercg.omniUse', 'spannercg.omniCheck', 'spannercg.omniRemove', 'spannercg.omniLicence', 'spannercg.omniGetDocker', 'spannercg.install', 'spannercg.openNodejs'].sort(),
    );
  });

  it('indexes a project by itself once the CLI is found, without a database', { timeout: 60_000 }, async () => {
    const c = start();
    await vi.waitFor(() => expect(c.projectState()?.text).toMatch(/^Indexed/), soon);
    expect(c.questions).toEqual([]);
    // The index is there and the database is not: that is what is missing.
    expect(await c.setUp()).toMatch(/^billing is already indexed\. Setting up what else spannercg needs/);
    await vi.waitFor(() => expect(c.status()?.text).toBe('Local Spanner Omni is running'), soon);
    await vi.waitFor(() => expect(c.projectState()?.detail).toMatch(/^In the database as/), soon);
    expect(await c.setUp()).toMatch(/^billing is already indexed; nothing was changed/);
    expect(c.questions).toHaveLength(1);
  });

  it('installs a missing CLI also when the project has a repoId or an index already, and does not promise agents the tools', { timeout: 60_000 }, async () => {
    const c = start({ cli: false, answer: () => false, before: (dir) => writeFileSync(path.join(dir, 'spannercg.json'), '{"repoId":"acme/billing"}') });
    await vi.waitFor(() => expect(c.projectState()).toMatchObject({ state: 'attention', text: 'Indexed, but there is no spannercg that starts', actions: [{ command: 'spannercg.setupProject' }] }), soon);
    expect(c.questions).toHaveLength(1);
    const message = await c.setUp();
    expect(message).toMatch(/^billing is already indexed\. Setting up what else spannercg needs/);
    expect(message).not.toContain('get spannercg');
    await vi.waitFor(() => expect(c.questions.map((q) => q.title)).toEqual(['Install spannercg', 'Install spannercg']), soon);
  });

  it('starts whatever is missing: the CLI, the database, then the index, and answers at once', { timeout: 60_000 }, async () => {
    let yes = false;
    const c = start({ cli: false, answer: () => yes });
    await vi.waitFor(() => expect(c.status()?.text).toBe('spannercg is not installed'), soon);
    expect(c.projectState()).toBeUndefined();

    yes = true;
    // What the install would bring; its own tests cover how.
    c.settings.set('spannercg.path', c.pc.spannercg);
    c.pc.s.program('spannercg', `"${process.execPath}" "${path.join(c.pc.s.dir, 'spannercg.mjs')}" "${path.join(c.pc.s.dir, 'docker.json')}" "${path.join(c.pc.s.dir, 'spannercg.log')}" %*`, `exec "${process.execPath}" "${path.join(c.pc.s.dir, 'spannercg.mjs')}" "${path.join(c.pc.s.dir, 'docker.json')}" "${path.join(c.pc.s.dir, 'spannercg.log')}" "$@"`);
    expect(await c.setUp()).toMatch(/^Setting up spannercg in billing\. Its status is in/);
    await vi.waitFor(() => expect(c.status()?.text).toBe('Local Spanner Omni is running'), soon);
    await vi.waitFor(() => expect(c.projectState()).toMatchObject({ state: 'ok', detail: expect.stringMatching(/^In the database as "billing-/) }), soon);
    expect(c.questions.map((q) => q.title)).toEqual(['Install spannercg', 'Use local Spanner Omni']);
    expect(existsSync(path.join(c.project.path, '.spannercg'))).toBe(true);
  });

  it('starts nothing for an untrusted project, or for one the extension is off for', { timeout: 60_000 }, async () => {
    const c = start({ trusted: false });
    expect(await c.setUp()).toBe('Trust billing to index it. Nothing was started.');
    await expect(c.setUp('other')).rejects.toThrow('spannercg is not on for this project');
    await vi.waitFor(() => expect(c.projectState()?.text).toBe('Trust this project to index it'), soon);
    expect(c.questions).toEqual([]);
  });

  it('treats a committed spannercg.json with a repoId as set up, but not one with only excludes', async () => {
    const project = tmp('project');
    expect(await existingSetup(project)).toBeUndefined();
    writeFileSync(path.join(project, 'spannercg.json'), JSON.stringify({ excludes: ['fixtures/**'] }));
    expect(await existingSetup(project)).toBeUndefined();
    writeFileSync(path.join(project, 'spannercg.json'), JSON.stringify({ repoId: 'billing' }));
    expect(await existingSetup(project)).toBe('spannercg.json');
    mkdirSync(path.join(project, '.spannercg'));
    expect(await existingSetup(project)).toBe('.spannercg/');
  });
});

describe('spannercg command line', () => {
  it('runs a program with fixed arguments and no shell', () => {
    expect(programCommand('/usr/local/bin/spannercg', ['index'], 'linux')).toEqual({ file: '/usr/local/bin/spannercg', args: ['index'], verbatim: false });
    expect(programCommand('C:\\tools\\spannercg.exe', ['index'], 'win32')).toEqual({ file: 'C:\\tools\\spannercg.exe', args: ['index'], verbatim: false });
  });

  it('runs an npm .cmd shim through cmd.exe with only the quoted shim path and the fixed arguments', () => {
    const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\spannercg.cmd';
    expect(programCommand(shim, ['index'], 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/s', '/c', `""${shim}" index"`],
      verbatim: true,
    });
    expect(() => programCommand('C:\\x\\a&calc.cmd', ['index'], 'win32', {})).toThrow(/cannot run safely/);
    expect(() => programCommand('C:\\x\\%PATH%.cmd', ['index'], 'win32', {})).toThrow(/cannot run safely/);
  });

  it('finds a Windows shim on PATH by PATHEXT, and leaves paths alone', () => {
    const bin = tmp('path');
    writeFileSync(path.join(bin, 'spannercg.cmd'), '@echo off\r\n');
    expect(resolveBinary('spannercg', { PATH: bin, PATHEXT: '.COM;.EXE;.CMD' }, 'win32')).toBe(path.join(bin, 'spannercg.cmd'));
    expect(resolveBinary('spannercg', { PATH: '' }, 'win32')).toBe('spannercg');
    expect(resolveBinary('spannercg', { PATH: bin }, 'linux')).toBe('spannercg');
    expect(resolveBinary('/opt/spannercg', { PATH: bin }, 'win32')).toBe('/opt/spannercg');
  });
});
