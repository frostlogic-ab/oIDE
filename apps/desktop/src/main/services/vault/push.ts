import type { AgentSummary, PushKind, PushOutcome, PushTag } from '@oide/protocol';
import { VaultWaitNotices } from './wait-notices.js';

/** Requests within this time of the first one are one alert. One that is answered meanwhile is in none. */
export const REQUESTS_TOGETHER_MS = 60_000;

/** `PushService` (server/push.ts). It takes a kind and a number, so nothing about an agent or an entry can get into a message. */
export interface PushSender {
  send(kind: PushKind, agents?: number): Promise<{ outcomes: readonly PushOutcome[] }>;
  clear(tag: PushTag): Promise<void>;
}

export interface VaultPushOptions {
  push: PushSender;
  /** Nobody has answered this request yet (`VaultAccess.isOpen`). Right only while the Vault is open. */
  isOpen: (request: string) => boolean;
  log: { warn: (message: string, ...details: unknown[]) => void };
  /** Runs `fn` after `ms`, unless what it returns is called first. */
  after?: (ms: number, fn: () => void) => () => void;
}

/**
 * Alerts on the person's phone that the Vault is locked or an agent asks for an entry (wiki vault.md › On your phone). Web
 * server only: `AgentsService.followVaultWaits` tells it what the desktop notices go by too.
 */
export class VaultPush {
  private readonly notices: VaultWaitNotices;
  private readonly after: NonNullable<VaultPushOptions['after']>;
  /** New requests that no alert has told yet, with the agent of each. */
  private readonly fresh = new Map<string, string>();
  private cancelTimer: (() => void) | undefined;
  /**
   * Open requests that an alert was about. An agent's summary names only one of its requests, so one that is not named any
   * more is not over: it can come back once the other is answered.
   */
  private readonly told = new Set<string>();
  private locked = false;
  /** Alerts that may be on a phone now. */
  private readonly shown = new Set<PushTag>();
  /** One message after another, so that one that takes an alert away is never faster than the alert. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly o: VaultPushOptions) {
    this.notices = new VaultWaitNotices(o.isOpen);
    this.after = o.after ?? afterTimeout;
  }

  /** oIDE started, with these agents still waiting. `locked`: there is a Vault, which every start leaves locked. */
  start(locked: boolean, agents: readonly AgentSummary[]): void {
    this.notices.changed(locked);
    this.locked = locked;
    if (locked) {
      // The last run may have sent these.
      this.shown.add('vault-locked');
      for (const a of agents) if (a.vaultWait?.requestId) this.told.add(a.vaultWait.requestId);
      if (this.told.size) this.shown.add('vault-request');
    }
    // Those who wait make it one alert, with their number.
    if (!this.waits(agents) && locked) this.send('vault-locked');
  }

  /** Before the agents hear of it. */
  changed(locked: boolean): void {
    this.notices.changed(locked);
    this.locked = locked;
    // Nobody can answer now. The alert of the locked Vault counts those agents too.
    if (locked) this.forgetFresh();
    else this.clear('vault-locked');
  }

  /** `agents`: every agent with a `vaultWait`. True when it told of a locked Vault. */
  waits(agents: readonly AgentSummary[]): boolean {
    const { locked, requests } = this.notices.news(agents);
    // While it is locked nobody can answer, and after a restart its requests are not read yet.
    if (!this.locked) for (const id of [...this.told, ...this.fresh.keys()]) if (!this.o.isOpen(id)) this.closed(id);
    if (locked) {
      this.send('vault-waiting', locked.length);
      return true;
    }
    for (const { id, vaultWait } of requests) if (!this.told.has(vaultWait!.requestId!)) this.fresh.set(vaultWait!.requestId!, id);
    if (this.fresh.size) this.cancelTimer ??= this.after(REQUESTS_TOGETHER_MS, () => this.tellFresh());
    return false;
  }

  /** The request is over: answered, or its agent or entry is gone. The agent's summary need not change with it. */
  closed(request: string): void {
    this.fresh.delete(request);
    if (this.told.delete(request) && !this.told.size) this.clear('vault-request');
  }

  private tellFresh(): void {
    const agents = new Set(this.fresh.values()).size;
    for (const id of this.fresh.keys()) this.told.add(id);
    this.forgetFresh();
    if (agents) this.send('vault-request', agents);
  }

  private forgetFresh(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    this.fresh.clear();
  }

  private send(kind: Exclude<PushKind, 'test'>, agents?: number): void {
    this.inTurn(async () => {
      const { outcomes } = await this.o.push.send(kind, agents);
      if (outcomes.includes('sent')) this.shown.add(kind === 'vault-request' ? 'vault-request' : 'vault-locked');
    });
  }

  private clear(tag: PushTag): void {
    this.inTurn(async () => {
      if (this.shown.delete(tag)) await this.o.push.clear(tag);
    });
  }

  private inTurn(work: () => Promise<void>): void {
    this.queue = this.queue.then(work).catch((e: unknown) => this.o.log.warn('[vault] could not send an alert', (e as { code?: unknown }).code ?? 'unknown'));
  }
}

function afterTimeout(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}
