import { waitsOnVault, type AgentSummary, type PushKind, type PushOutcome, type PushTag } from '@oide/protocol';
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
  log: { warn: (message: string, ...details: unknown[]) => void };
  /** Runs `fn` after `ms`, unless what it returns is called first. */
  after?: (ms: number, fn: () => void) => () => void;
}

/**
 * Alerts on the person's phone that the Vault is locked or an agent asks for an entry (wiki vault.md › On your phone). Web
 * server only: `AgentsService.followVaultWaits` tells it what the desktop notices go by too.
 */
export class VaultPush {
  private readonly notices = new VaultWaitNotices();
  private readonly after: NonNullable<VaultPushOptions['after']>;
  /** New requests that no alert has told yet, with the agent of each. */
  private readonly fresh = new Map<string, string>();
  private cancelTimer: (() => void) | undefined;
  /** The requests the last alert was about, as far as they are open. */
  private told = new Set<string>();
  /** Alerts that may be on a phone now. */
  private readonly shown = new Set<PushTag>();
  /** One message after another, so that one that takes an alert away is never faster than the alert. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly o: VaultPushOptions) {
    this.after = o.after ?? afterTimeout;
  }

  /** oIDE started, with these agents still waiting. `locked`: there is a Vault, which every start leaves locked. */
  start(locked: boolean, agents: readonly AgentSummary[]): void {
    this.notices.changed(locked);
    if (locked) {
      // The last run may have sent these.
      this.shown.add('vault-locked');
      this.told = openRequests(agents);
      if (this.told.size) this.shown.add('vault-request');
    }
    // Those who wait make it one alert, with their number.
    if (!this.waits(agents) && locked) this.send('vault-locked');
  }

  /** Before the agents hear of it. */
  changed(locked: boolean): void {
    this.notices.changed(locked);
    // Nobody can answer now. The alert of the locked Vault counts those agents too.
    if (locked) this.forgetFresh();
    else this.clear('vault-locked');
  }

  /** `agents`: every agent with a `vaultWait`. True when it told of a locked Vault. */
  waits(agents: readonly AgentSummary[]): boolean {
    const { locked, requests } = this.notices.news(agents);
    const open = openRequests(agents);
    if (this.told.size) {
      this.told = new Set([...this.told].filter((id) => open.has(id)));
      if (!this.told.size) this.clear('vault-request');
    }
    for (const id of this.fresh.keys()) if (!open.has(id)) this.fresh.delete(id);
    if (locked) {
      this.send('vault-waiting', locked.length);
      return true;
    }
    for (const a of requests) this.fresh.set(a.vaultWait!.requestId!, a.id);
    if (this.fresh.size) this.cancelTimer ??= this.after(REQUESTS_TOGETHER_MS, () => this.tellFresh());
    return false;
  }

  private tellFresh(): void {
    const agents = new Set(this.fresh.values()).size;
    this.told = new Set([...this.told, ...this.fresh.keys()]);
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

/** An answered request that oIDE could not tell its agent yet is over for the person. */
const openRequests = (agents: readonly AgentSummary[]): Set<string> => new Set(agents.filter(waitsOnVault).flatMap((a) => a.vaultWait!.requestId ?? []));

function afterTimeout(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}
