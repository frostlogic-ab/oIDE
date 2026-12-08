import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, posix, resolve, win32 } from 'node:path';
import { TESTED_AGY_RANGE, TESTED_CLI_RANGE, TESTED_CODEX_RANGE, type CliInfo, type CliModel, type FigmaConnectorStatus } from '@oide/protocol';
import { allowListEnv, cliCommand, findOnPath, nodeBinary } from './args.js';
import { AGY_ENV_ALLOW_LIST } from './acp/launch.js';
import { CODEX_ENV_ALLOW_LIST } from './codex/launch.js';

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
  'tools',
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

function run(file: string, args: string[], timeoutMs: number, extraEnvKeys: readonly string[] = [], cwd?: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const env = allowListEnv(process.env);
  for (const k of extraEnvKeys) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  const target = resolveSpawn(file, args);
  return new Promise((resolve) => {
    execFile(
      target.file,
      target.args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        env,
        maxBuffer: 4 * 1024 * 1024,
        ...(cwd ? { cwd } : {}),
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

// ---------------------------------------------------------------- MCP servers (`claude mcp list`)

/** The health `claude mcp list` reports for one MCP server. */
export type McpServerHealth = 'connected' | 'needs-auth' | 'failed' | 'not-configured' | 'unknown';

export interface ListedMcpServer {
  name: string;
  /** Its URL or command, as the CLI prints it ('' when it has none). */
  target: string;
  health: McpServerHealth;
}

/**
 * One server line of `claude mcp list` (recorded with 2.1.333):
 * `claude.ai Figma: https://mcp.figma.com/mcp - ✔ Connected`,
 * `plugin:product-management:figma: https://mcp.figma.com/mcp (HTTP) - ! Needs authentication`,
 * `plugin:sales:gmail:  (HTTP) - - Not configured`, `x: cmd  - ✘ Failed to connect — …`.
 */
const MCP_LIST_LINE = /^(.+?): (.*?) - ([✔✓!✘✗⚠-]) (.+)$/u;

function mcpHealth(mark: string, text: string): McpServerHealth {
  if (/^connected/i.test(text)) return 'connected';
  if (/needs auth/i.test(text)) return 'needs-auth';
  if (/^failed/i.test(text)) return 'failed';
  if (/not configured/i.test(text)) return 'not-configured';
  if (mark === '✔' || mark === '✓') return 'connected';
  if (mark === '✘' || mark === '✗') return 'failed';
  return 'unknown';
}

/** Parse `claude mcp list`: one entry per server line; the "Checking MCP server health…" line and blanks are skipped. */
export function parseMcpList(stdout: string): ListedMcpServer[] {
  const out: ListedMcpServer[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const m = MCP_LIST_LINE.exec(raw.trim());
    if (!m) continue;
    out.push({ name: m[1]!.trim(), target: m[2]!.replace(/\s*\((?:HTTP|SSE|stdio)\)\s*$/i, '').trim(), health: mcpHealth(m[3]!, m[4]!.trim()) });
  }
  return out;
}

/** A Figma MCP server: named for Figma, or Figma's remote server, or the Figma desktop app's local one (port 3845). */
export function isFigmaServer(s: Pick<ListedMcpServer, 'name' | 'target'>): boolean {
  return /figma/i.test(s.name) || /(^|[/.])figma\.com(?=[:/]|$)/i.test(s.target) || /^https?:\/\/(127\.0\.0\.1|localhost):3845(\/|$)/i.test(s.target);
}

/** The best Figma server in a `claude mcp list` (ADR 0047): a connected one first, then one waiting for sign-in, then a failing one. */
export function figmaConnectorFrom(servers: readonly ListedMcpServer[]): FigmaConnectorStatus {
  const figma = servers.filter(isFigmaServer);
  for (const health of ['connected', 'needs-auth', 'failed', 'unknown'] as const) {
    const hit = figma.find((s) => s.health === health);
    if (hit) return { state: health, server: hit.name.slice(0, 200) };
  }
  return { state: 'missing' };
}

/**
 * Runs the user's own `claude mcp list` (the CLI's command: it reads the CLI's own MCP config and
 * checks each server's health; no model call, oIDE reads no config or credential file) in `cwd`
 * with the agent env allow-list. `null` when it could not run or answered nothing usable.
 */
export async function listMcpServers(cliPath: string, opts: { cwd?: string; timeoutMs?: number } = {}): Promise<ListedMcpServer[] | null> {
  const cmd = cliCommand(cliPath);
  const r = await run(cmd.command, [...cmd.args, 'mcp', 'list'], opts.timeoutMs ?? 45_000, [], opts.cwd);
  if (r.code !== 0 && !r.stdout.trim()) return null;
  const servers = parseMcpList(r.stdout);
  // "No MCP servers configured." is a real, empty answer; anything else without a server line is not.
  if (!servers.length && !/no mcp servers/i.test(r.stdout)) return null;
  return servers;
}

// ---------------------------------------------------------------- Antigravity (ADR 0030)

/**
 * Where Google's installers put `agy`, tried after PATH (the Windows installer does not add its
 * folder to PATH: verified with agy 1.5.20 at `%LOCALAPPDATA%\agy\bin\agy.exe`). macOS and Linux:
 * `~/.local/bin/agy` (agy docs: install), then Homebrew and `/usr/local/bin`.
 */
export function knownAgyPaths(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || win32.join(env.USERPROFILE || homedir(), 'AppData', 'Local');
    return win32.isAbsolute(local) ? [win32.join(local, 'agy', 'bin', 'agy.exe')] : [];
  }
  const home = env.HOME || homedir();
  return [...(posix.isAbsolute(home) ? [posix.join(home, '.local', 'bin', 'agy')] : []), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'];
}

export function inTestedAgyRange(version: string): boolean {
  return compareVersions(version, TESTED_AGY_RANGE.min) >= 0 && compareVersions(version, TESTED_AGY_RANGE.max) <= 0;
}

/**
 * `agy models` output: a "Fetching available models..." line, then one `slug<TAB>label` line per
 * model (recorded on agy 1.5.20). Lines of any other shape are skipped.
 */
export function parseAgyModels(stdout: string): CliModel[] {
  const out: CliModel[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._:-]{0,199})\t(.{1,200})$/.exec(line.trimEnd());
    if (m && !out.some((x) => x.id === m[1])) out.push({ id: m[1]!, label: m[2]!.trim() });
  }
  return out;
}

export interface DetectAgyOptions extends DetectOptions {
  /** Also run `agy models` (it asks Google for the account's models; skipped in tests that only need the binary). Default true. */
  models?: boolean;
}

/**
 * Find the user's `agy` (Settings path, else PATH, else the installer's folder) and read its version
 * and models. No model call and no credentials touched: `agy models` uses agy's own sign-in.
 */
export async function detectAntigravity(pathOverride?: string, opts: DetectAgyOptions = {}): Promise<CliInfo> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const none: CliInfo = { provider: 'antigravity', found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
  let path = pathOverride;
  if (path && !isAbsolute(path) && !extname(path)) path = findOnPath(path, opts.env) ?? path;
  if (!path) path = findOnPath('agy', opts.env) ?? firstExecutable(opts.knownPaths ?? knownAgyPaths(opts.env));
  if (!path || (isAbsolute(path) && !existsSync(path))) return none;
  const cmd = cliCommand(path);
  const ver = await run(cmd.command, [...cmd.args, '--version'], timeoutMs);
  const version = /(\d+\.\d+\.\d+)/.exec(ver.stdout)?.[1];
  if (ver.code !== 0 || !version) return { ...none, path };
  let models: CliModel[] | undefined;
  if (opts.models !== false) {
    // With the same sign-in variables agents get (an API key or ADC user has no keyring sign-in).
    const list = await run(cmd.command, [...cmd.args, 'models'], Math.max(timeoutMs, 30_000), AGY_ENV_ALLOW_LIST);
    const parsed = list.code === 0 ? parseAgyModels(list.stdout) : [];
    if (parsed.length) models = parsed;
  }
  return { ...none, found: true, path, version, inTestedRange: inTestedAgyRange(version), ...(models ? { models } : {}) };
}
// ---------------------------------------------------------------- Codex (ADR 0040)

/**
 * Where OpenAI's installers put `codex`, tried after PATH. Windows: the standalone installer's folder
 * (`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`, verified with codex 0.172.0; it is not on PATH). macOS and
 * Linux (not verified): `~/.local/bin/codex`, then Homebrew and `/usr/local/bin`. npm's global `codex` is on PATH.
 */
export function knownCodexPaths(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || win32.join(env.USERPROFILE || homedir(), 'AppData', 'Local');
    return win32.isAbsolute(local) ? [win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')] : [];
  }
  const home = env.HOME || homedir();
  return [...(posix.isAbsolute(home) ? [posix.join(home, '.local', 'bin', 'codex')] : []), '/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
}

export function inTestedCodexRange(version: string): boolean {
  return compareVersions(version, TESTED_CODEX_RANGE.min) >= 0 && compareVersions(version, TESTED_CODEX_RANGE.max) <= 0;
}

/**
 * `codex debug models` output: `{models: [{slug, display_name, visibility}]}` (recorded on codex 0.172.0). Models
 * Codex hides from its own picker (`visibility: hide`) are left out.
 */
export function parseCodexModels(stdout: string): CliModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const list = (parsed as { models?: unknown } | null)?.models;
  if (!Array.isArray(list)) return [];
  const out: CliModel[] = [];
  for (const m of list) {
    const slug = (m as { slug?: unknown })?.slug;
    const label = (m as { display_name?: unknown })?.display_name;
    if ((m as { visibility?: unknown })?.visibility === 'hide') continue;
    if (typeof slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(slug) || out.some((x) => x.id === slug)) continue;
    out.push({ id: slug, label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 200) : slug });
  }
  return out;
}

/**
 * `codex login status`: Codex says "Logged in using ChatGPT" (on stderr, exit 0; recorded on codex 0.172.0) when it
 * has a sign-in. oIDE reads only that sentence, never the sign-in itself. A failed run counts as signed out.
 */
export function parseCodexLoginStatus(out: { stdout: string; stderr: string; code: number | null }): CliInfo['signedIn'] {
  const text = `${out.stdout}\n${out.stderr}`;
  if (out.code === 0 && /^\s*Logged in\b/im.test(text)) return 'yes';
  if (out.code !== null && out.code !== 0) return 'no';
  if (/\bnot logged in\b/i.test(text)) return 'no';
  return 'unknown';
}

export interface DetectCodexOptions extends DetectOptions {
  /** Also run `codex debug models` and `codex login status` (skipped in tests that only need the binary). Default true. */
  models?: boolean;
}

/**
 * Find the user's `codex` (Settings path, else PATH, else the installer's folder) and read its version, its models
 * and whether it is signed in. No model call and no credentials touched: these commands use Codex's own sign-in.
 */
export async function detectCodex(pathOverride?: string, opts: DetectCodexOptions = {}): Promise<CliInfo> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const none: CliInfo = { provider: 'codex', found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
  let path = pathOverride;
  if (path && !isAbsolute(path) && !extname(path)) path = findOnPath(path, opts.env) ?? path;
  if (!path) path = findOnPath('codex', opts.env) ?? firstExecutable(opts.knownPaths ?? knownCodexPaths(opts.env));
  if (!path || (isAbsolute(path) && !existsSync(path))) return none;
  const cmd = cliCommand(path);
  const ver = await run(cmd.command, [...cmd.args, '--version'], timeoutMs);
  const version = /(\d+\.\d+\.\d+)/.exec(ver.stdout)?.[1];
  if (ver.code !== 0 || !version) return { ...none, path };
  let models: CliModel[] | undefined;
  let signedIn: CliInfo['signedIn'] = 'unknown';
  if (opts.models !== false) {
    const [list, login] = await Promise.all([
      run(cmd.command, [...cmd.args, 'debug', 'models'], Math.max(timeoutMs, 30_000), CODEX_ENV_ALLOW_LIST),
      run(cmd.command, [...cmd.args, 'login', 'status'], timeoutMs, CODEX_ENV_ALLOW_LIST),
    ]);
    const parsed = list.code === 0 ? parseCodexModels(list.stdout) : [];
    if (parsed.length) models = parsed;
    signedIn = parseCodexLoginStatus(login);
  }
  return { ...none, found: true, path, version, inTestedRange: inTestedCodexRange(version), signedIn, ...(models ? { models } : {}) };
}
