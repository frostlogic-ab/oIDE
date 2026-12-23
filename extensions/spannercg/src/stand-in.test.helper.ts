// A stand-in `node` and `npm` on a PATH of their own, and a stand-in ExtensionContext. No test reaches the network.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommandHandler, ConfirmOptions, ExtensionContext, ProjectFilesChange, ProjectInfo, SettingValue, StatusUpdate } from '@oide/extension-api';
import { afterAll } from 'vitest';
import { programCommand } from '../dist/spannercg.js';

export const WIN = process.platform === 'win32';
export const PINNED = '0.1.19';

/** Folders that could not be deleted right after their test. */
const leftOver = new Set<string>();
afterAll(() => {
  for (const dir of leftOver) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // It is in the temp folder.
    }
  }
  leftOver.clear();
});

/** What the stand-in npm does: `ok` writes a working CLI, `hang` stops halfway, `broken` writes one that does not start, `E…` fails with that npm code. */
export type NpmMode = 'ok' | 'hang' | 'broken' | `E${string}`;

const NPM = `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [mode, log] = process.argv.slice(2, 4);
const args = process.argv.slice(4);
appendFileSync(log, 'npm ' + args.join(' ') + '\\n');
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const version = lock.packages['node_modules/@google-cloud/spannercg'].version;
const bin = path.join('node_modules', '@google-cloud', 'spannercg', 'dist', 'bin');
mkdirSync(bin, { recursive: true });
const cli = mode === 'broken' ? 'console.error("boom"); process.exit(1);' : 'if (process.argv[2] === "--version") console.log(' + JSON.stringify(version) + '); else console.log(JSON.stringify(process.argv.slice(2)));';
if (mode === 'ENOTFOUND') {
  // What npm 11.6.2 prints without a network: no error code.
  console.error('npm http fetch GET https://registry.npmjs.org/x/-/x-1.0.0.tgz attempt 1 failed with ENOTFOUND\\nnpm error Exit handler never called!\\nnpm error This is an error with npm itself.');
  process.exit(1);
}
if (mode.startsWith('E')) {
  console.error('npm error code ' + mode + '\\nnpm error stand-in failure');
  process.exit(1);
}
writeFileSync(path.join(bin, 'codegraph.js'), cli);
if (mode === 'hang') setInterval(() => {}, 1000);
`;

export class StandIn {
  readonly dir = mkdtempSync(path.join(os.tmpdir(), 'oide-spannercg-install-'));
  readonly bin = path.join(this.dir, 'bin');
  readonly storagePath = path.join(this.dir, 'storage of the extension');
  private readonly log = path.join(this.dir, 'runs.log');
  readonly env: Record<string, string | undefined>;

  constructor() {
    mkdirSync(this.bin);
    mkdirSync(this.storagePath);
    writeFileSync(path.join(this.dir, 'npm.mjs'), NPM);
    this.env = { PATH: this.bin, PATHEXT: '.COM;.EXE;.BAT;.CMD', SystemRoot: process.env['SystemRoot'], ComSpec: process.env['ComSpec'] };
    this.node();
    this.npm('ok');
  }

  /** A program on the stand-in PATH: what it runs on Windows, and elsewhere. */
  program(name: string, win: string, sh: string, dir = this.bin): string {
    const file = path.join(dir, WIN ? `${name}.cmd` : name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, WIN ? `@echo off\r\n${win}\r\n` : `#!/bin/sh\n${sh}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  /** The real Node.js, or one that only says it is `version`. */
  node(version?: string): void {
    if (version) this.program('node', `echo ${version}`, `echo ${version}`);
    else this.program('node', `"${process.execPath}" %*`, `exec "${process.execPath}" "$@"`);
  }

  npm(mode: NpmMode): void {
    const args = `"${path.join(this.dir, 'npm.mjs')}" ${mode} "${this.log}"`;
    this.program('npm', `"${process.execPath}" ${args} %*`, `exec "${process.execPath}" ${args} "$@"`);
  }

  /** A CLI the person installed. */
  cli(version: string, dir?: string): string {
    return this.program('spannercg', `echo ${version}`, `echo ${version}`, dir);
  }

  remove(name: string): void {
    rmSync(path.join(this.bin, WIN ? `${name}.cmd` : name));
  }

  /** The npm runs so far. */
  npmRuns(): string[] {
    return existsSync(this.log) ? readFileSync(this.log, 'utf8').trim().split('\n') : [];
  }

  /** Where oIDE's own copy of `version` starts. */
  own(version = PINNED): string {
    return path.join(this.storagePath, 'cli', version, 'bin', WIN ? 'spannercg.cmd' : 'spannercg');
  }

  /** Run a program the way the extension does. */
  output(program: string, args: string[]): string {
    const cmd = programCommand(program, args, process.platform, this.env);
    const r = spawnSync(cmd.file, cmd.args, { env: this.env, encoding: 'utf8', windowsVerbatimArguments: cmd.verbatim });
    return r.status === 0 ? r.stdout.trim() : `exit ${r.status}: ${r.stderr}`;
  }

  dispose(): void {
    try {
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // On a busy Windows a program that was just ended can hold its folder a little longer. That is no failure of the test.
      leftOver.add(this.dir);
    }
  }
}

/** An ExtensionContext that remembers settings, questions and statuses (`projectStatus`: the last one of each project). `answer` is what the person presses. */
export function standInContext(storagePath: string, answer: (q: ConfirmOptions) => boolean | Promise<boolean> = () => true) {
  const settings = new Map<string, SettingValue>();
  const statuses: StatusUpdate[] = [];
  const projects: ProjectInfo[] = [];
  const projectStatus = new Map<string, StatusUpdate>();
  /** What the menu of each project goes by, and every change of it. */
  const projectState = new Map<string, string>();
  const stateChanges: string[] = [];
  const questions: ConfirmOptions[] = [];
  const opened: string[] = [];
  const commands = new Map<string, CommandHandler>();
  const fileListeners = new Set<(change: ProjectFilesChange) => void>();
  const nothing = () => undefined;
  const ctx = {
    extension: { name: '@oide/ext-spannercg', version: '1.0.0', path: '', storagePath },
    subscriptions: [],
    commands: { register: (id: string, fn: CommandHandler) => (commands.set(id, fn), { dispose: nothing }) },
    // Like oIDE: the declared default while nothing is stored, and null once it was cleared.
    settings: { get: async (key: string) => (settings.has(key) ? settings.get(key) : key === 'spannercg.path' ? 'spannercg' : undefined), set: async (key: string, value: SettingValue) => void settings.set(key, value) },
    ui: { confirm: async (q: ConfirmOptions) => (questions.push(q), answer(q)), openExternal: async (url: string) => void opened.push(url) },
    projects: { list: async () => [...projects], onChange: () => ({ dispose: nothing }), onFilesChanged: (fn: (change: ProjectFilesChange) => void) => (fileListeners.add(fn), { dispose: () => void fileListeners.delete(fn) }) },
    menus: {
      setProjectState: async (projectId: string, state: string) => {
        if ((projectState.get(projectId) ?? 'none') !== state) stateChanges.push(`${projectId} ${state}`);
        projectState.set(projectId, state);
      },
    },
    status: {
      set: async (s: StatusUpdate) => void (s.projectId === undefined ? statuses.push(s) : projectStatus.set(s.projectId, s)),
      clear: async (projectId?: string) => void (projectId !== undefined && projectStatus.delete(projectId)),
    },
    log: { debug: nothing, info: nothing, warn: nothing, error: nothing },
  } as unknown as ExtensionContext;
  return { ctx, settings, statuses, projects, projectStatus, projectState, stateChanges, questions, opened, commands, filesChanged: (change: ProjectFilesChange) => fileListeners.forEach((fn) => fn(change)), status: () => statuses.at(-1) };
}
