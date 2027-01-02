import { detectAntigravity, detectCli, detectCodex } from '@oide/agent-core';
import { CliInfo, DEFAULT_ACCOUNT, LatestModels, type AgentProvider, type ModelFamily } from '@oide/protocol';
import type { KvRepo, SettingsService } from '@oide/store';
import type { Emit } from '../ipc/emit.js';
import { storedSignIn } from './accounts.js';

/** `ui_state` key: the model each family alias ran (`CliInfo.latestModels`), so Settings can name it after a restart. */
export const LATEST_MODELS_KEY = 'cli:latest-models';

/**
 * Finds and checks the user's `claude` binary (`--version` / `--help` only; no model call, no
 * credentials). Sign-in state is learned from agents (init → yes, auth error → no) and starts from what
 * `AccountsService` stored for the default account, which is the same sign-in; it is not stored here. The model
 * each family alias runs is learned too (`noteLatestModel`, kept in `ui_state`). Re-detects
 * when Settings > Claude Code > CLI path changes. `override` (OIDE_CLAUDE_PATH) wins for tests.
 */
export class CliService {
  private info: CliInfo;
  private detected: Promise<CliInfo> | undefined;
  private signedIn: CliInfo['signedIn'];
  private latestModels: LatestModels;
  private lastPath: string | undefined;
  /** Numbers detections, so only the latest one's answer is kept. */
  private runs = 0;

  constructor(
    private readonly o: { settings: SettingsService; kv: KvRepo; emit: Emit; override?: string | undefined; detect?: typeof detectCli },
  ) {
    this.latestModels = o.kv.get(LATEST_MODELS_KEY, LatestModels) ?? {};
    this.signedIn = storedSignIn(o.kv, DEFAULT_ACCOUNT);
    this.info = CliInfo.parse({ found: false, signedIn: this.signedIn, latestModels: this.latestModels });
    this.lastPath = o.settings.get().claude.cliPath;
    o.settings.onChange((s) => {
      if (s.claude.cliPath !== this.lastPath) {
        this.lastPath = s.claude.cliPath;
        void this.detect();
      }
    });
  }

  current(): CliInfo {
    return this.info;
  }

  /** The last detection, running one first if none happened yet. */
  ensure(): Promise<CliInfo> {
    return (this.detected ??= this.detect());
  }

  detect(): Promise<CliInfo> {
    const path = this.o.override ?? this.o.settings.get().claude.cliPath;
    const run = ++this.runs;
    const p = (this.o.detect ?? detectCli)(path || undefined).then((info) => {
      // An earlier detection that answers after a newer one (the CLI path changed meanwhile) is dropped.
      if (run !== this.runs) return this.detected ?? this.info;
      this.info = { ...info, signedIn: this.signedIn, latestModels: this.latestModels };
      this.o.emit('cli.changed', this.info);
      return this.info;
    });
    this.detected = p;
    return p;
  }

  noteSignedIn(state: 'yes' | 'no'): void {
    if (this.signedIn === state) return;
    this.signedIn = state;
    this.info = { ...this.info, signedIn: state };
    this.o.emit('cli.changed', this.info);
  }

  /**
   * The person opened Claude Code's own sign-in: an agent's earlier "not signed in" is no longer known to hold, and
   * `claude` does not say itself whether it is signed in. `unknown` until an agent reports again (Spawn does not start
   * an agent while it is `no`, so it could never clear by itself).
   */
  signInStarted(): void {
    if (this.signedIn !== 'no') return;
    this.signedIn = 'unknown';
    this.info = { ...this.info, signedIn: 'unknown' };
    this.o.emit('cli.changed', this.info);
  }

  /**
   * The person asked to check the CLI's own sign-in again (closing its sign-in dialog, Settings › Check again): an old
   * "not signed in" goes back to `unknown`, then the CLI is detected. An auth error during the detection still wins.
   * Plain `detect()` keeps a `no`: a window that loads is not a sign-in.
   */
  recheck(): Promise<CliInfo> {
    this.signInStarted();
    return this.detect();
  }

  /**
   * An agent started with the bare alias `family` reported the model the CLI ran. Every turn starts with an `init`,
   * so only another id or CLI version is stored and sent. All accounts share one CLI: the last report wins.
   */
  noteLatestModel(family: ModelFamily, id: string, cliVersion: string | undefined, at = Date.now()): void {
    const known = this.latestModels[family];
    if (known?.id === id && known.cliVersion === cliVersion) return;
    const next = LatestModels.safeParse({ ...this.latestModels, [family]: { id, ...(cliVersion ? { cliVersion } : {}), at } });
    if (!next.success) return;
    this.latestModels = next.data;
    this.info = { ...this.info, latestModels: this.latestModels };
    this.o.emit('cli.changed', this.info);
    this.o.kv.set(LATEST_MODELS_KEY, this.latestModels);
  }
}

/**
 * Finds and checks an agent CLI other than Claude Code (ADR 0030, ADR 0040): the user's Antigravity `agy` (`agy
 * --version`, `agy models`) or Codex `codex` (`codex --version`, `codex debug models`, `codex login status`). No
 * model call; these commands use the CLI's own sign-in and oIDE never touches it. Sign-in state is also learned from
 * agents. Re-detects when Settings › <CLI> › CLI path changes. `override` (OIDE_AGY_PATH, OIDE_CODEX_PATH) wins for
 * tests. Emits `providers.cliChanged`.
 */
export class ProviderCliService {
  private info: CliInfo;
  private detected: Promise<CliInfo> | undefined;
  private signedIn: CliInfo['signedIn'] = 'unknown';
  /** What agents learned from the CLI (kept across a re-detect): its plan, when a used-up quota resets, its usage. */
  private learned: Pick<CliInfo, 'planName' | 'rateLimitedUntil' | 'usage'> = {};
  private lastPath: string | undefined;
  /** Numbers detections, so only the latest one's answer is kept. */
  private runs = 0;

  constructor(
    private readonly provider: Exclude<AgentProvider, 'claude'>,
    private readonly o: { settings: SettingsService; emit: Emit; override?: string | undefined; detect: (path?: string) => Promise<CliInfo> },
  ) {
    this.info = CliInfo.parse({ provider, found: false });
    this.lastPath = o.settings.get()[provider].cliPath;
    o.settings.onChange((s) => {
      if (s[provider].cliPath !== this.lastPath) {
        this.lastPath = s[provider].cliPath;
        void this.detect();
      }
    });
  }

  current(): CliInfo {
    return this.info;
  }

  ensure(): Promise<CliInfo> {
    return (this.detected ??= this.detect());
  }

  detect(): Promise<CliInfo> {
    const path = this.o.override ?? this.o.settings.get()[this.provider].cliPath;
    const run = ++this.runs;
    const p = this.o.detect(path || undefined).then((info) => {
      // A detection that started earlier (listing models can take 30 s) never overwrites a newer one: the CLI path
      // may have changed meanwhile, and its answer is for the old one.
      if (run !== this.runs) return this.detected ?? this.info;
      // Codex says itself whether it is signed in (`codex login status`); otherwise what agents reported stands.
      if (info.signedIn !== 'unknown') this.signedIn = info.signedIn;
      // Signed out: the usage windows were that sign-in's (as in noteSignedIn).
      if (this.signedIn === 'no' && this.learned.usage) {
        const next = { ...this.learned };
        delete next.usage;
        this.learned = next;
      }
      this.info = { ...info, provider: this.provider, signedIn: this.signedIn, ...this.learned };
      this.o.emit('providers.cliChanged', this.info);
      return this.info;
    });
    this.detected = p;
    return p;
  }

  /**
   * The user asked to check again (Settings › Check again, or closing the sign-in dialog): they may have just signed
   * in through the CLI, so an agent's earlier "not signed in" is no longer known to hold. It reads "unknown" until the
   * CLI or an agent reports again (an auth error during this detection still wins: it is noted after the reset).
   */
  recheck(): Promise<CliInfo> {
    if (this.signedIn === 'no') {
      this.signedIn = 'unknown';
      this.info = { ...this.info, signedIn: 'unknown' };
    }
    return this.detect();
  }

  noteSignedIn(state: 'yes' | 'no'): void {
    if (this.signedIn === state) return;
    this.signedIn = state;
    this.info = { ...this.info, signedIn: state };
    // Signed out: the usage windows were that sign-in's; the next one (maybe another account) reports its own.
    if (state === 'no' && this.learned.usage) {
      const next = { ...this.learned };
      delete next.usage;
      this.learned = next;
      this.publishLearned();
      return;
    }
    this.o.emit('providers.cliChanged', this.info);
  }

  /** The plan the CLI reported when a session started (`init.planName`). Another plan drops the old plan's usage windows. */
  notePlan(name: string): void {
    if (this.learned.planName === name) return;
    const next = { ...this.learned, planName: name };
    if (this.learned.planName !== undefined) delete next.usage;
    this.learned = next;
    this.publishLearned();
  }

  /**
   * The CLI said the quota is used up (until `resetAt`, or an unknown time: one hour, as a reminder only;
   * oIDE never retries on its own), or `undefined`: a turn went through, so the quota is back.
   */
  noteRateLimit(resetAt: number | undefined, now = Date.now()): void {
    const until = resetAt === undefined ? undefined : Math.max(resetAt, now);
    if (this.learned.rateLimitedUntil === until) return;
    const next = { ...this.learned };
    if (until === undefined) delete next.rateLimitedUntil;
    else next.rateLimitedUntil = until;
    this.learned = next;
    this.publishLearned();
  }

  /** Codex: one usage window (`plan-usage`, window `<minutes>m`), kept per window length. */
  noteUsage(window: string | undefined, utilization: number | undefined, resetsAt: number | undefined): void {
    const minutes = window ? /^(\d{1,7})m$/.exec(window)?.[1] : undefined;
    if (utilization === undefined || !Number.isFinite(utilization)) return;
    const entry = { usedPercent: Math.max(0, Math.min(1000, Math.round(utilization * 1000) / 10)), ...(minutes ? { windowMinutes: Number(minutes) } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}) };
    const others = (this.learned.usage ?? []).filter((u) => u.windowMinutes !== entry.windowMinutes);
    const usage = [...others, entry].sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0)).slice(0, 4);
    if (JSON.stringify(usage) === JSON.stringify(this.learned.usage)) return;
    this.learned = { ...this.learned, usage };
    this.publishLearned();
  }

  private publishLearned(): void {
    const info = { ...this.info };
    delete info.planName;
    delete info.rateLimitedUntil;
    delete info.usage;
    this.info = { ...info, ...this.learned };
    this.o.emit('providers.cliChanged', this.info);
  }
}

/** The Antigravity CLI, `agy` (ADR 0030). */
export class AgyCliService extends ProviderCliService {
  constructor(o: { settings: SettingsService; emit: Emit; override?: string | undefined; detect?: typeof detectAntigravity }) {
    const detect = o.detect ?? detectAntigravity;
    super('antigravity', { ...o, detect: (path) => detect(path) });
  }
}

/** The Codex CLI, `codex` (ADR 0040). */
export class CodexCliService extends ProviderCliService {
  constructor(o: { settings: SettingsService; emit: Emit; override?: string | undefined; detect?: typeof detectCodex }) {
    const detect = o.detect ?? detectCodex;
    super('codex', { ...o, detect: (path) => detect(path) });
  }
}
