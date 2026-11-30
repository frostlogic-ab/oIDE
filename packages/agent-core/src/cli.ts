import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, posix, resolve, win32 } from 'node:path';
import { TESTED_CLI_RANGE, type CliInfo } from '@oide/protocol';
import { allowListEnv, cliCommand, findOnPath, nodeBinary } from './args.js';

export { findOnPath } from './args.js';

/**
 * CLI discovery and health. Runs `claude --version` and `claude --help` (no model call, no
 * credentials touched) and derives feature flags used to hide unsupported controls.
 */

export interface SpawnTarget {
  file: string;
  args: string[];
  /** Needed for `.cmd`/`.bat` shims on Windows: args were quoted for cmd.exe by us. */
  windowsVerbatimArguments?: boolean;
}

// cmd.exe quoting, after cross-spawn: escape for CommandLineToArgvW, then caret-escape metacharacters.
const META = /([()\][%!^"`<>&|;, *?])/g;

export function escapeCmdArgument(arg: string, doubleEscape = true): string {
  let a = `${arg}`;
  a = a.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  a = a.replace(/(?=(\\+?)?)\1$/, '$1$1');
  a = `"${a}"`;
  a = a.replace(META, '^$1');
  if (doubleEscape) a = a.replace(META, '^$1');
  return a;
}

export function escapeCmdCommand(cmd: string): string {
  return cmd.replace(META, '^$1');
}

/**
 * How to spawn a command without a shell. On Windows a `.cmd`/`.bat` shim cannot be executed
 * directly, so it goes through `cmd.exe /d /s /c` with every argument escaped (no expansion).
 */
export function resolveSpawn(command: string, args: string[], platform: NodeJS.Platform = process.platform): SpawnTarget {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    // cmd.exe cannot carry a newline inside an argument (it ends the command line, dropping every
    // later flag), and --append-system-prompt is multi-line. npm-style shims just run a Node script:
    // run that script with Node directly instead.
    if (args.some((a) => /[\r\n]/.test(a))) {
      const script = cmdShimTarget(command);
      if (script) return { file: nodeBinary(), args: [script, ...args] };
      args = args.map((a) => a.replace(/\r?\n/g, ' '));
    }
    const line = [escapeCmdCommand(command), ...args.map((a) => escapeCmdArgument(a, true))].join(' ');
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
  }
  return { file: command, args };
}

/** The Node script an npm-style `.cmd` shim runs (`"%dp0%\node_modules\…\cli.js"` or `"%~dp0x.mjs"`), if any. */
export function cmdShimTarget(shim: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(shim, 'utf8');
  } catch {
    return undefined;
  }
  const m = /"%~?dp0%?[\\/]?([^"%]+\.(?:js|mjs|cjs))"/i.exec(text);
  if (!m) return undefined;
  const target = resolve(dirname(shim), m[1]!);
  return existsSync(target) ? target : undefined;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function inTestedRange(version: string): boolean {
  return compareVersions(version, TESTED_CLI_RANGE.min) >= 0 && compareVersions(version, TESTED_CLI_RANGE.max) <= 0;
}

/** Flags oIDE cares about; each becomes `features[name]`. */
const FLAG_FEATURES = [
  'effort',
  'forward-subagent-text',
  'include-partial-messages',
  'permission-prompt-tool',
  'permission-prompts',
  'agents',
  'append-system-prompt',
  'mcp-config',
  'session-id',
  'resume',
  'fork-session',
  'replay-user-messages',
  'allowedTools',
  'disallowedTools',
  'input-format',
  'include-hook-events',
  'setting-sources',
  'strict-mcp-config',
  'settings',
  'allow-dangerously-skip-permissions',
];

/** Parse `claude --help` into feature flags (`effort`, `mode:auto`, …). */
export function parseHelpFeatures(help: string): Record<string, boolean> {
  const features: Record<string, boolean> = {};
  for (const f of FLAG_FEATURES) features[f] = new RegExp(`--${f.replace(/[-]/g, '\\-')}\\b`).test(help);
  const modeMatch = /--permission-mode <mode>[\s\S]*?\(choices:([^)]*)\)/.exec(help);
  const modes = modeMatch ? [...modeMatch[1]!.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]!) : [];
  for (const m of ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']) features[`mode:${m}`] = modes.includes(m);
  // `default` is accepted as a hidden alias of `manual` (verified on 2.1.325).
  if (features['mode:manual']) features['mode:default'] = true;
  const effortMatch = /--effort <level>[\s\S]*?\(([^)]*)\)/.exec(help);
  if (effortMatch) for (const e of effortMatch[1]!.split(/[,\s]+/).filter(Boolean)) features[`effort:${e}`] = true;
  return features;
}

function run(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const target = resolveSpawn(file, args);
  return new Promise((resolve) => {
    execFile(
      target.file,
      target.args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        env: allowListEnv(process.env),
        maxBuffer: 4 * 1024 * 1024,
        ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : err ? 1 : 0;
        resolve({ stdout: String(stdout), stderr: String(stderr), code });
      },
    );
  });
}

/**
 * Where Claude Code's installers put `claude`, tried after PATH: an app opened from the Dock or
 * Finder starts with launchd's PATH (main adds the login shell's, but the shell can be slow or
 * fail), and the Windows native installer does not add its folder to PATH. In order: the native
 * installer (`~/.local/bin`), the older per-user npm install (`~/.claude/local`), Homebrew on Apple
 * silicon, and `/usr/local/bin` (Homebrew on Intel, npm's default global prefix).
 */
export function knownCliPaths(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') {
    const home = env.USERPROFILE || homedir();
    return win32.isAbsolute(home) ? [win32.join(home, '.local', 'bin', 'claude.exe')] : [];
  }
  const home = env.HOME || homedir();
  const user = posix.isAbsolute(home) ? [posix.join(home, '.local', 'bin', 'claude'), posix.join(home, '.claude', 'local', 'claude')] : [];
  return [...user, '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
}

/** The first of `candidates` that is a file (executable, outside Windows). */
export function firstExecutable(candidates: readonly string[], platform: NodeJS.Platform = process.platform): string | undefined {
  for (const p of candidates) {
    try {
      const st = statSync(p);
      if (st.isFile() && (platform === 'win32' || (st.mode & 0o111) !== 0)) return p;
    } catch {
      /* not installed there */
    }
  }
  return undefined;
}

export interface DetectOptions {
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  /** Install folders to try when `claude` is not on PATH (default `knownCliPaths(env)`). */
  knownPaths?: readonly string[];
}

/** Find the CLI (Settings path, else PATH, else the installers' folders), read its version and help, and report what it supports. */
export async function detectCli(pathOverride?: string, opts: DetectOptions = {}): Promise<CliInfo> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  let path = pathOverride;
  if (path && !isAbsolute(path) && !extname(path)) path = findOnPath(path, opts.env) ?? path;
  if (!path) path = findOnPath('claude', opts.env) ?? firstExecutable(opts.knownPaths ?? knownCliPaths(opts.env));
  if (!path || (isAbsolute(path) && !existsSync(path))) return { found: false, inTestedRange: false, signedIn: 'unknown', features: {} };

  const cmd = cliCommand(path);
  const ver = await run(cmd.command, [...cmd.args, '--version'], timeoutMs);
  const version = /(\d+\.\d+\.\d+)/.exec(ver.stdout)?.[1];
  if (ver.code !== 0 || !version) return { found: false, path, inTestedRange: false, signedIn: 'unknown', features: {} };
  const help = await run(cmd.command, [...cmd.args, '--help'], timeoutMs);
  return {
    found: true,
    path,
    version,
    inTestedRange: inTestedRange(version),
    // Learned later from the first init event or an auth error; oIDE never reads credential stores.
    signedIn: 'unknown',
    features: help.code === 0 ? parseHelpFeatures(help.stdout) : {},
  };
}
