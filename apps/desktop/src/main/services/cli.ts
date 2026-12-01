import { detectAntigravity, detectCli } from '@oide/agent-core';
import { CliInfo } from '@oide/protocol';
import type { SettingsService } from '@oide/store';
import type { Emit } from '../ipc/emit.js';

/**
 * Finds and checks the user's `claude` binary (`--version` / `--help` only; no model call, no
 * credentials). Sign-in state is learned from agents (init → yes, auth error → no). Re-detects
 * when Settings > Claude Code > CLI path changes. `override` (OIDE_CLAUDE_PATH) wins for tests.
 */
export class CliService {
  private info: CliInfo = CliInfo.parse({ found: false });
  private detected: Promise<CliInfo> | undefined;
  private signedIn: CliInfo['signedIn'] = 'unknown';
  private lastPath: string | undefined;
  /** Numbers detections, so only the latest one's answer is kept. */
  private runs = 0;

  constructor(
    private readonly o: { settings: SettingsService; emit: Emit; override?: string | undefined },
  ) {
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
    const p = detectCli(path || undefined).then((info) => {
      // An earlier detection that answers after a newer one (the CLI path changed meanwhile) is dropped.
      if (run !== this.runs) return this.detected ?? this.info;
      this.info = { ...info, signedIn: this.signedIn };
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
}

/**
 * Finds and checks the user's Antigravity CLI, `agy` (ADR 0030): `agy --version` and `agy models` only
 * (no model call; `agy models` uses agy's own sign-in, oIDE never touches the keyring). Sign-in state is
 * learned from agents. Re-detects when Settings › Antigravity › CLI path changes. `override`
 * (OIDE_AGY_PATH) wins for tests. Emits `providers.cliChanged`.
 */
export class AgyCliService {
  private info: CliInfo = CliInfo.parse({ provider: 'antigravity', found: false });
  private detected: Promise<CliInfo> | undefined;
  private signedIn: CliInfo['signedIn'] = 'unknown';
  /** What agents learned from agy (kept across a re-detect): its plan and when a used-up quota resets. */
  private learned: Pick<CliInfo, 'planName' | 'rateLimitedUntil'> = {};
  private lastPath: string | undefined;
  /** Numbers detections, so only the latest one's answer is kept. */
  private runs = 0;

  constructor(
    private readonly o: { settings: SettingsService; emit: Emit; override?: string | undefined; detect?: typeof detectAntigravity },
  ) {
    this.lastPath = o.settings.get().antigravity.cliPath;
    o.settings.onChange((s) => {
      if (s.antigravity.cliPath !== this.lastPath) {
        this.lastPath = s.antigravity.cliPath;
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
    const path = this.o.override ?? this.o.settings.get().antigravity.cliPath;
    const run = ++this.runs;
    const p = (this.o.detect ?? detectAntigravity)(path || undefined).then((info) => {
      // A detection that started earlier (`agy models` can take 30 s) never overwrites a newer one: the CLI path
      // may have changed meanwhile, and its answer is for the old one.
      if (run !== this.runs) return this.detected ?? this.info;
      this.info = { ...info, provider: 'antigravity', signedIn: this.signedIn, ...this.learned };
      this.o.emit('providers.cliChanged', this.info);
      return this.info;
    });
    this.detected = p;
    return p;
  }

  /**
   * The user asked to check again (Settings › Check again, or closing the sign-in dialog): they may have just signed
   * in through agy, so an agent's earlier "not signed in" is no longer known to hold. It reads "unknown" until an
   * agent reports again (an auth error during this detection still wins: it is noted after the reset).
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
    this.o.emit('providers.cliChanged', this.info);
  }

  /** The plan agy reported when a session started (`init.planName`). */
  notePlan(name: string): void {
    if (this.learned.planName === name) return;
    this.learned = { ...this.learned, planName: name };
    this.publishLearned();
  }

  /**
   * agy said the quota is used up (until `resetAt`, or an unknown time: one hour, as a reminder only;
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

  private publishLearned(): void {
    const info = { ...this.info };
    delete info.planName;
    delete info.rateLimitedUntil;
    this.info = { ...info, ...this.learned };
    this.o.emit('providers.cliChanged', this.info);
  }
}