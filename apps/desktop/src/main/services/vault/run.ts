import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { allowListEnv, findOnPath, isAllowedEnvKey, killTree, resolveSpawn, type SpawnTarget } from '@oide/agent-core';
import type { VaultRunBackend, VaultRunOutcome, VaultRunOutput } from '@oide/mcp-server';
import type { VaultEntryKind, VaultLogResult, VaultSecretIn, VaultUseStopped } from '@oide/protocol';
import type { VaultEntry, VaultStore } from '@oide/store';
import { IpcError, type Logger } from '../../ipc/router.js';
import { windowsCmd } from '../lsp/language-servers.js';
import type { VaultAccess } from './access.js';
import type { VaultAsks } from './ask.js';
import { valueRemover } from './redact.js';
import type { VaultService } from './vault.js';

/** `kept`: bytes of each stream, its end. `answer`: characters of that which the agent gets. `grace`: before SIGKILL. */
export const VAULT_RUN_LIMITS = { timeMs: 10 * 60_000, graceMs: 2000, pipesMs: 1000, kept: 1024 * 1024, answer: 30_000 } as const;

export interface VaultRunsOptions {
  store: Pick<VaultStore, 'readEntry'>;
  vault: Pick<VaultService, 'status' | 'onLock'>;
  access: Pick<VaultAccess, 'request' | 'onEnd' | 'countOpen'>;
  asks: Pick<VaultAsks, 'ask' | 'entryId'>;
  /** The agent's worktree or project folder. */
  cwd: (agent: string) => string | undefined;
  /** For the temporary files, outside every worktree. Emptied at start. */
  dir: string;
  /** Each command that ran (telemetry). */
  ran?: (agent: string, run: { kind: VaultEntryKind; way: VaultSecretIn['way']; outcome: 'ok' | 'failed' | VaultUseStopped; ms: number }) => void;
  log: Pick<Logger, 'warn'>;
  env?: () => Record<string, string | undefined>;
  timeMs?: number;
}

/** A command under way. */
interface Run {
  agent: string;
  entry: string;
  access: string;
  stop: (why: VaultUseStopped) => void;
}

/** What runs, before there is a secret in it. */
interface Command {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** As the person reads it, and as it is in the log. */
  text: string;
  secretIn: VaultSecretIn;
}

/**
 * Main's side of `vault_run` (wiki vault.md › Commands with a secret): runs exactly the command that the access rules let
 * through, without a shell, and removes the secret from its output. It protects against accidents. A command can encode
 * the value or send it elsewhere, and other programs of the same OS user can read it while it runs.
 */
export class VaultRuns implements VaultRunBackend {
  private readonly runs = new Set<Run>();
  private disposed = false;

  constructor(private readonly o: VaultRunsOptions) {
    // Left by a crash: nothing uses them any more.
    this.remove(o.dir);
    o.access.countOpen(() => [...this.runs].map((r) => r.access));
    o.access.onEnd(({ entry, access }) => this.stop((r) => r.entry === entry && (access === undefined || r.access === access), access === undefined ? 'removed' : 'revoked'));
    o.vault.onLock(() => this.stop(() => true, 'locked'));
  }

  async run(ctx: { agentId: string }, input: Parameters<VaultRunBackend['run']>[1], signal?: AbortSignal): Promise<VaultRunOutcome> {
    const agent = ctx.agentId;
    // All of this before the person is asked: they never read a command that cannot run.
    const command = this.read(agent, input);
    const use = { command: command.text, secretIn: command.secretIn };
    const check = (entry: string) => {
      if (command.secretIn.way === 'login' && this.o.store.readEntry(entry).kind !== 'login') throw refused('Only a login has a user name and a password. Use one variable.');
    };
    for (;;) {
      if (signal?.aborted || this.disposed) return { outcome: 'dropped' };
      if (this.o.vault.status().state !== 'locked') {
        const entry = this.o.asks.entryId(input.entry);
        check(entry);
        const asked = this.o.access.request({ agent, entry, use, reason: input.reason });
        // In the same step: a lock or a revoke cannot come between the access and the start.
        if (asked.state === 'allowed') return this.start({ agent, entry, access: asked.access.id }, command, asked.done, signal);
      }
      // Joins the request that was opened just now. While the Vault is locked it waits for the unlock, checks, and opens it then.
      const answer = await this.o.asks.ask(ctx, { entry: input.entry, use, reason: input.reason, check }, signal);
      if (answer.outcome !== 'allowed') return answer;
    }
  }

  /** Archived or removed. */
  agentGone(agent: string): void {
    this.stop((r) => r.agent === agent, 'archived');
  }

  /** At quit, before the Vault closes: ends every command at once and deletes the files. */
  dispose(): void {
    this.disposed = true;
    this.stop(() => true, 'quit');
    this.remove(this.o.dir);
  }

  private stop(which: (r: Run) => boolean, why: VaultUseStopped): number {
    const runs = [...this.runs].filter(which);
    for (const r of runs) r.stop(why);
    return runs.length;
  }

  private read(agent: string, { program, args, secretIn }: Parameters<VaultRunBackend['run']>[1]): Command {
    const cwd = this.o.cwd(agent);
    if (!cwd || !isFolder(cwd)) throw refused('You have no working folder, so there is nowhere to run the command.');
    const names = variablesOf(secretIn);
    const bad = names.find(isForbiddenVariable);
    if (bad) throw refused(`The secret cannot go in ${bad}: that variable changes how programs start or work.`);
    if (new Set(names.map((n) => n.toUpperCase())).size < names.length) throw refused('The user name and the password need two different variables.');
    if (secretIn.way === 'file' && !names.length && !args.some((a) => a.includes(FILE))) throw refused(`Say where the path of the file goes: in a variable, or in place of ${FILE} in args.`);

    const env = runEnv(this.o.env?.() ?? process.env, cwd);
    const { file, shown } = findProgram(program, cwd, env);
    if (isBatch(file) && args.some((a) => CMD_READS.test(a))) {
      throw refused('This program is a .cmd or .bat file, which Windows runs with cmd.exe. An argument has a character that cmd.exe could read as a command: & | < > ^ % ! " ( ) or a line break.');
    }
    return { program: file, args, cwd, env, text: commandText(shown, args), secretIn };
  }

  private start(about: Omit<Run, 'stop'>, command: Command, done: (r: VaultLogResult) => void, signal?: AbortSignal): Promise<VaultRunOutcome> {
    const { secretIn } = command;
    const began = Date.now();
    let file: string | undefined;
    let child: ChildProcess;
    let clean: ReturnType<typeof valueRemover>;
    let kind: VaultEntryKind;
    try {
      const entry = this.o.store.readEntry(about.entry);
      kind = entry.kind;
      const { username, secret } = secretsOf(entry);
      clean = valueRemover(username === undefined ? [secret] : [secret, username]);
      const env = { ...command.env };
      let { args } = command;
      if (secretIn.way === 'env') env[secretIn.variable] = secret;
      if (secretIn.way === 'login') Object.assign(env, { [secretIn.usernameVariable]: username ?? '', [secretIn.passwordVariable]: secret });
      if (secretIn.way === 'file') {
        const path = (file = this.write(secret));
        args = args.map((a) => a.replaceAll(FILE, () => path));
        if (secretIn.variable) env[secretIn.variable] = path;
      }
      const target = startOf(command.program, args, env);
      child = spawn(target.file, target.args, {
        cwd: command.cwd,
        env,
        // Its own process group, so that all it started can be ended with it.
        detached: !windows,
        windowsHide: true,
        windowsVerbatimArguments: target.windowsVerbatimArguments,
        stdio: [secretIn.way === 'stdin' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
      // One that ends without reading its input closes the pipe.
      child.stdin?.on('error', () => {});
      child.stdin?.end(secret);
    } catch (e) {
      if (file) this.remove(file);
      done({ ok: false });
      // Never the error's own text: Node quotes the value it could not take.
      throw refused(`The command could not be started (${codeOf(e)}).`);
    }

    return new Promise((resolve) => {
      const [out, err] = [new Tail(), new Tail()];
      // Without free file descriptors Node makes no streams at all, and says so with 'error' in the next tick.
      child.stdout?.on('data', (b: Buffer) => out.push(b));
      child.stderr?.on('data', (b: Buffer) => err.push(b));
      let stopped: VaultUseStopped | undefined;
      let failed: string | undefined;
      let hard: NodeJS.Timeout | undefined;
      let over = false;
      let settled = false;

      /** The command itself has ended. What it left running still has the secret, so it ends too. */
      const ended = () => {
        if (over) return;
        over = true;
        clearTimeout(limit);
        clearTimeout(hard);
        endGroup(child, 'SIGKILL');
        if (file) this.remove(file);
        file = undefined;
      };
      const settle = () => {
        if (settled) return;
        settled = true;
        ended();
        this.runs.delete(run);
        signal?.removeEventListener('abort', cancelled);
        child.stdout?.destroy();
        child.stderr?.destroy();
        const code = child.exitCode !== null && child.exitCode >= 0 ? child.exitCode : undefined;
        const ok = code === 0 && !stopped && !failed;
        done({ ok, ...(code !== undefined ? { code } : {}), ...(stopped ? { stopped } : {}) });
        this.o.ran?.(about.agent, { kind, way: secretIn.way, outcome: stopped ?? (ok ? 'ok' : 'failed'), ms: Date.now() - began });
        resolve({
          outcome: 'ran',
          command: command.text,
          ...(code !== undefined ? { code } : {}),
          ...(stopped ? { stopped } : {}),
          stdout: out.read(clean),
          stderr: failed ? { text: failed, cut: false } : err.read(clean),
        });
      };
      const run: Run = {
        ...about,
        stop: (why) => {
          if (!over) stopped ??= why;
          // No time to wait for it: oIDE is going away.
          if (why === 'quit') return settle();
          if (over || hard) return;
          endGroup(child, 'SIGTERM');
          hard = setTimeout(() => {
            endGroup(child, 'SIGKILL');
            pipes();
          }, VAULT_RUN_LIMITS.graceMs);
        },
      };
      /** A process that got away can hold the output open. */
      const pipes = () => void setTimeout(settle, VAULT_RUN_LIMITS.pipesMs);
      const cancelled = () => run.stop('cancelled');
      const limit = setTimeout(() => run.stop('timed-out'), this.o.timeMs ?? VAULT_RUN_LIMITS.timeMs);

      this.runs.add(run);
      signal?.addEventListener('abort', cancelled, { once: true });
      child.on('error', (e) => {
        if (child.pid !== undefined) return;
        failed = `The command could not be started (${codeOf(e)}).`;
        settle();
      });
      child.on('exit', () => {
        ended();
        pipes();
      });
      child.on('close', settle);
      if (signal?.aborted) cancelled();
    });
  }

  private write(secret: string): string {
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.o.dir, 0o700);
    const file = platformPath.join(this.o.dir, randomUUID());
    writeFileSync(file, secret, { mode: 0o600, flag: 'wx' });
    return file;
  }

  /** On Windows a program that is just ending can still have the file open. What stays is deleted at the next start. */
  private remove(path: string): void {
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (e) {
      this.o.log.warn('[vault] could not delete a temporary file', codeOf(e));
    }
  }
}

const windows = process.platform === 'win32';
const platformPath = windows ? win32 : posix;
/** Stands for the path of the temporary file in an argument. */
const FILE = '{file}';

const refused = (message: string) => new IpcError(message, 'invalid_input');
const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : 'unknown';
};
const isFolder = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const isFile = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isFile() === true;

function secretsOf(entry: VaultEntry): { username?: string; secret: string } {
  switch (entry.kind) {
    case 'token':
      return { secret: entry.secret.value };
    case 'login':
      return { username: entry.secret.username, secret: entry.secret.password };
    case 'file':
      return { secret: entry.secret.content };
    case 'ssh-key':
      throw refused('An SSH key is used at a host, not in a command.');
  }
}

// ---------------------------------------------------------------- the command as the person reads it

/** Each argument as one word. One that is not plain is in quotes, as JSON writes it, so no two commands read the same. */
export function commandText(program: string, args: readonly string[]): string {
  return [program, ...args].map((a) => (/^[\p{L}\p{N}@%+=:,./\\{}~^#_-]+$/u.test(a) ? a : JSON.stringify(a))).join(' ');
}

// ---------------------------------------------------------------- variables

const variablesOf = (s: VaultSecretIn): string[] => (s.way === 'login' ? [s.usernameVariable, s.passwordVariable] : s.way === 'stdin' || !s.variable ? [] : [s.variable]);

/** Loaders, start files, and programs that other programs start. In upper case. */
const FORBIDDEN = new Set(
  `ENV BASH_ENV KSH_ENV ZDOTDIR SHELLOPTS BASHOPTS PROMPT_COMMAND PS4 IFS CDPATH FPATH
  NODE_OPTIONS NODE_PATH NODE_REPL_EXTERNAL_MODULE NODE_TLS_REJECT_UNAUTHORIZED ELECTRON_RUN_AS_NODE
  NPM_CONFIG_SCRIPT_SHELL NPM_CONFIG_SHELL NPM_CONFIG_NODE_OPTIONS NPM_CONFIG_GIT NPM_CONFIG_PREFIX
  GIT_SSH GIT_SSH_COMMAND GIT_ASKPASS GIT_EXEC_PATH GIT_TEMPLATE_DIR GIT_PROXY_COMMAND GIT_EXTERNAL_DIFF GIT_EDITOR GIT_SEQUENCE_EDITOR
  GIT_PAGER GIT_DIR GIT_WORK_TREE SSH_ASKPASS SUDO_ASKPASS SSH_AUTH_SOCK EDITOR VISUAL PAGER MANPAGER BROWSER LESSOPEN LESSCLOSE
  PERL5LIB PERL5OPT PERL5DB PERLLIB PYTHONPATH PYTHONHOME PYTHONSTARTUP PYTHONINSPECT PYTHONWARNINGS PYTHONBREAKPOINT PYTHONUSERBASE PYTHONEXECUTABLE
  RUBYOPT RUBYLIB GEM_HOME GEM_PATH BUNDLE_GEMFILE PHPRC PHP_INI_SCAN_DIR
  CLASSPATH JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS JAVA_OPTS JAVA_HOME MAVEN_OPTS MAVEN_ARGS GRADLE_OPTS
  DOTNET_STARTUP_HOOKS DOTNET_ADDITIONAL_DEPS DOTNET_ROOT GOFLAGS GOROOT MAKEFLAGS RUSTC RUSTC_WRAPPER CC CXX LD AR
  OPENSSL_CONF OPENSSL_MODULES OPENSSL_ENGINES GCONV_PATH LOCPATH TERMINFO TERMCAP HOSTALIASES
  CLOUDSDK_PYTHON DOCKER_HOST KUBE_EDITOR NODEFAULTCURRENTDIRECTORYINEXEPATH PSMODULEPATH`.split(/\s+/),
);
const FORBIDDEN_START = /^(?:LD_|DYLD_|GIT_CONFIG|LUA_INIT|COR_|CORECLR_|BASH_FUNC_|MALLOC_|GLIBC_|OIDE_|CLAUDE)/;

/** Also what the agents' allow-list passes on (`PATH`, `HOME`, proxies): the command must get that as it is. In any case, as Windows reads names. */
export function isForbiddenVariable(name: string): boolean {
  const up = name.toUpperCase();
  return FORBIDDEN.has(up) || FORBIDDEN_START.test(up) || isAllowedEnvKey(up);
}

// ---------------------------------------------------------------- the program

/** The agents' environment, with a PATH of full folders outside the agent's own: `env node` in a script reads it too. */
export function runEnv(base: Record<string, string | undefined>, cwd: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env = allowListEnv(base);
  const p = platform === 'win32' ? win32 : posix;
  const real = (dir: string) => {
    try {
      return realpathSync(dir);
    } catch {
      return dir;
    }
  };
  const home = real(cwd);
  const outside = (dir: string) => {
    if (!(platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/ : /^\//).test(dir)) return false;
    const [first] = p.relative(home, real(dir)).split(p.sep);
    return first === '..' || p.isAbsolute(p.relative(home, real(dir)));
  };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== 'PATH') continue;
    env[key] = env[key]!
      .split(p.delimiter)
      .map((d) => d.trim().replace(/^"|"$/g, ''))
      .filter(outside)
      .join(p.delimiter);
  }
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';
  return env;
}

/** A name is looked up on the PATH only. A path is read from the working folder and shown in full. */
function findProgram(program: string, cwd: string, env: Record<string, string>): { file: string; shown: string } {
  if (windows ? /[\\/:]/.test(program) : program.includes('/')) {
    const file = platformPath.resolve(cwd, program);
    if (!isFile(file)) throw refused('There is no program at that path.');
    return { file, shown: file };
  }
  const ending = windows && /\.(?:exe|com|cmd|bat)$/i.test(program);
  const file = findOnPath(program, env, process.platform, ending ? [''] : undefined);
  if (!file) throw refused('There is no program with that name on the PATH. For one in your working folder, give its path, such as ./scripts/release.');
  return { file, shown: program };
}

const isBatch = (file: string, platform: NodeJS.Platform = process.platform): boolean => platform === 'win32' && /\.(?:cmd|bat)$/i.test(file);
/** What cmd.exe could read as more than an argument, also between quotes. */
export const CMD_READS = /[&|<>^%!"()\r\n]/;

/** Only a `.cmd` or `.bat` file goes through cmd.exe, which cannot be avoided: Windows' own, with every argument in quotes. */
export function startOf(file: string, args: string[], env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): SpawnTarget {
  return isBatch(file, platform) ? { ...resolveSpawn(file, args, platform), file: windowsCmd(env) } : { file, args };
}

/** The command and all it started. After the command itself has ended, Windows cannot find the rest any more. */
function endGroup(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (child.pid === undefined) return;
  if (windows) return killTree(child);
  try {
    process.kill(-child.pid, signal);
  } catch {
    /* nothing of it runs any more */
  }
}

// ---------------------------------------------------------------- the output

/** Keeps the end of a stream: that is where a command says what went wrong. */
class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  private cut = false;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size - this.chunks[0]!.length >= VAULT_RUN_LIMITS.kept) {
      this.size -= this.chunks.shift()!.length;
      this.cut = true;
    }
  }

  /** The secret goes before anything is cut to the answer's length, so no piece of it is left at an edge. */
  read(clean: (text: string, cut?: boolean) => string): VaultRunOutput {
    const text = clean(Buffer.concat(this.chunks).toString('utf8'), this.cut);
    this.chunks = [];
    return text.length > VAULT_RUN_LIMITS.answer ? { text: text.slice(-VAULT_RUN_LIMITS.answer), cut: true } : { text, cut: this.cut };
  }
}
