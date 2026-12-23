import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommandHandler, ExtensionContext } from '@oide/extension-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activate, notInstalledMessage, SETTING_UP, setupProjectHandler } from '../dist/host.js';
import { existingSetup, resolveBinary, SETUP_ARGS, setupCommand } from '../dist/spannercg.js';

const WIN = process.platform === 'win32';
const dirs: string[] = [];

function tmp(prefix: string): string {
  const d = mkdtempSync(path.join(os.tmpdir(), `oide-spannercg-${prefix}-`));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A stand-in `spannercg` program: `ok` makes `.spannercg/` in its working folder; `fail` prints to stderr and exits 1. */
function stub(kind: 'ok' | 'fail'): string {
  const bin = tmp('bin');
  if (WIN) {
    const file = path.join(bin, 'spannercg.cmd');
    const body =
      kind === 'ok'
        ? '@echo off\r\nif not "%~1"=="index" exit /b 9\r\nmkdir .spannercg\r\necho No remote backend configured - building local knowledge only\r\n'
        : '@echo off\r\necho Failed to index: boom 1>&2\r\nexit /b 1\r\n';
    writeFileSync(file, body);
    return file;
  }
  const file = path.join(bin, 'spannercg');
  const body =
    kind === 'ok'
      ? '#!/bin/sh\n[ "$1" = index ] || exit 9\nmkdir .spannercg\necho "No remote backend configured - building local knowledge only"\n'
      : '#!/bin/sh\necho "Failed to index: boom" >&2\nexit 1\n';
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

function fakeCtx(spannercgPath: string) {
  const commands = new Map<string, CommandHandler>();
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const ctx = {
    subscriptions: [],
    commands: { register: (id: string, fn: CommandHandler) => (commands.set(id, fn), { dispose() {} }) },
    settings: { get: async (key: string) => (key === 'spannercg.path' ? spannercgPath : undefined) },
    extension: { storagePath: tmp('storage') },
    log,
  } as unknown as ExtensionContext;
  return { ctx, commands, log };
}

const missing = () => path.join(os.tmpdir(), 'no-such-spannercg-binary-oide', WIN ? 'spannercg.cmd' : 'spannercg');

describe('spannercg host: Set up spannercg', () => {
  it('registers the project-menu command and the buttons of the install and of Spanner Omni', () => {
    // A path to nothing: activation then starts no process and asks nothing.
    const { ctx, commands } = fakeCtx(missing());
    activate(ctx);
    expect([...commands.keys()]).toEqual(['spannercg.setupProject', 'spannercg.omniUse', 'spannercg.omniCheck', 'spannercg.omniRemove', 'spannercg.omniLicence', 'spannercg.omniGetDocker', 'spannercg.install', 'spannercg.openNodejs']);
    for (const d of ctx.subscriptions) d.dispose();
  });

  it('refuses a relative or missing project folder', async () => {
    const run = setupProjectHandler(fakeCtx(missing()).ctx);
    await expect(run({ projectId: 'p', projectPath: 'relative/dir' })).rejects.toThrow(/absolute/);
    await expect(run({ projectId: 'p' })).rejects.toThrow(/absolute/);
    await expect(run({ projectId: 'p', projectPath: path.join(os.tmpdir(), 'does-not-exist-oide-spannercg') })).rejects.toThrow(/Not a folder/);
  });

  it('says spannercg is missing, and where to correct or install it', async () => {
    const project = tmp('project');
    const result = (await setupProjectHandler(fakeCtx(missing()).ctx)({ projectId: 'p', projectPath: project })) as { message: string };
    expect(result.message).toContain(`spannercg is not at ${missing()}`);
    expect(notInstalledMessage('spannercg')).toMatch(/^spannercg is not installed\. Choose Install in Settings/);
    expect(existsSync(path.join(project, '.spannercg'))).toBe(false);
  });

  it('runs the setup in the project folder, then reports it is already set up', async () => {
    const project = tmp('project');
    const run = setupProjectHandler(fakeCtx(stub('ok')).ctx);
    const first = (await run({ projectId: 'p', projectPath: project, projectName: 'billing' })) as { message: string };
    expect(existsSync(path.join(project, '.spannercg'))).toBe(true);
    expect(first.message).toMatch(/^spannercg is set up in billing: wrote \.spannercg\//);
    expect(first.message).toMatch(/Local index only/);
    expect(first.message).toMatch(/New agents in this project get spannercg's tools/);
    const again = (await run({ projectId: 'p', projectPath: project, projectName: 'billing' })) as { message: string };
    expect(again.message).toMatch(/billing is already set up for spannercg \(\.spannercg\/ is there\)/);
  });

  it('throws spannercg’s own error text, trimmed', async () => {
    const project = tmp('project');
    await expect(setupProjectHandler(fakeCtx(stub('fail')).ctx)({ projectId: 'p', projectPath: project })).rejects.toThrow(/^Failed to index: boom$/);
  });

  it('answers at once when the setup takes longer, and logs the outcome', async () => {
    const project = tmp('project');
    const { ctx, log } = fakeCtx(stub('ok'));
    const run = setupProjectHandler(ctx, { answerWithinMs: 0 });
    expect(await run({ projectId: 'p', projectPath: project, projectName: 'billing' })).toEqual({ message: SETTING_UP });
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/^spannercg is set up in billing/)), { timeout: 10_000 });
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

describe('spannercg setup command line', () => {
  it('runs `spannercg index` with fixed arguments and no shell', () => {
    expect(SETUP_ARGS).toEqual(['index']);
    expect(setupCommand('/usr/local/bin/spannercg', 'linux')).toEqual({ file: '/usr/local/bin/spannercg', args: ['index'], verbatim: false });
    expect(setupCommand('C:\\tools\\spannercg.exe', 'win32')).toEqual({ file: 'C:\\tools\\spannercg.exe', args: ['index'], verbatim: false });
  });

  it('runs an npm .cmd shim through cmd.exe with only the quoted shim path and the fixed arguments', () => {
    const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\spannercg.cmd';
    expect(setupCommand(shim, 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/s', '/c', `""${shim}" index"`],
      verbatim: true,
    });
    expect(() => setupCommand('C:\\x\\a&calc.cmd', 'win32', {})).toThrow(/cannot run safely/);
    expect(() => setupCommand('C:\\x\\%PATH%.cmd', 'win32', {})).toThrow(/cannot run safely/);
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
