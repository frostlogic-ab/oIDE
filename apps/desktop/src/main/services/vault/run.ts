import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { allowListEnv, findOnPath, isAllowedEnvKey, resolveSpawn, type SpawnTarget } from '@oide/agent-core';
import type { VaultRunBackend, VaultRunOutcome } from '@oide/mcp-server';
import type { VaultEntryKind, VaultLogResult, VaultSecretIn, VaultUseStopped } from '@oide/protocol';
import type { VaultEntry, VaultStore } from '@oide/store';
import { IpcError, type Logger } from '../../ipc/router.js';
import { windowsCmd } from '../lsp/language-servers.js';
import type { VaultAccess } from './access.js';
import type { VaultAsks } from './ask.js';
import { codeOf, notStarted, VaultChildren, type ChildOf } from './children.js';
import { valueRemover } from './redact.js';
import type { VaultService } from './vault.js';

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
  private readonly children: VaultChildren;
  private disposed = false;

  constructor(private readonly o: VaultRunsOptions) {
    // Left by a crash: nothing uses them any more.
    this.remove(o.dir);
    this.children = new VaultChildren(o.timeMs);
    o.access.countOpen(() => this.children.open());
    o.access.onEnd((end) => this.children.accessEnded(end));
    o.vault.onLock(() => this.children.stop(() => true, 'locked'));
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
    this.children.stop((r) => r.agent === agent, 'archived');
  }

  /** At quit, before the Vault closes: ends every command at once and deletes the files. */
  dispose(): void {
    this.disposed = true;
    this.children.stop(() => true, 'quit');
    this.remove(this.o.dir);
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

  private start(about: ChildOf, command: Command, done: (r: VaultLogResult) => void, signal?: AbortSignal): Promise<VaultRunOutcome> {
    const { secretIn } = command;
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
      throw refused(notStarted(e));
    }

    return new Promise((resolve) => {
      this.children.follow(about, child, {
        signal,
        clean,
        exited: () => {
          if (file) this.remove(file);
        },
        settled: ({ code, stopped, failed, ms, stdout, stderr }) => {
          const ok = code === 0 && !stopped && !failed;
          const how = { ...(code !== undefined ? { code } : {}), ...(stopped ? { stopped } : {}) };
          done({ ok, ...how });
          this.o.ran?.(about.agent, { kind, way: secretIn.way, outcome: stopped ?? (ok ? 'ok' : 'failed'), ms });
          resolve({ outcome: 'ran', command: command.text, ...how, stdout, stderr });
        },
      });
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
