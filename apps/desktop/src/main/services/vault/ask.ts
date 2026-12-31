import type { AgentSummary, VaultEntryKind, VaultHostKey, VaultNotice, VaultNotWoken, VaultStatus, VaultUnlocked, VaultUse, VaultWait, VaultWaitReason } from '@oide/protocol';
import { mayUseVault, mayUseVaultSsh, startsAfterUnlock, VAULT_ACCESS_LIMITS, VAULT_ANSWER_WAIT_MS, VAULT_WORDS } from '@oide/protocol';
import type { VaultAskOutcome, VaultBackend, VaultListing } from '@oide/mcp-server';
import type { VaultOpenRequest, VaultStore } from '@oide/store';
import { IpcError, type Logger } from '../../ipc/router.js';
import { refuseSignInFromAgent, type VaultAccess, type VaultAgent, type VaultRequestEnd } from './access.js';
import type { VaultService } from './vault.js';

export interface VaultAsksOptions {
  store: Pick<VaultStore, 'listEntries'>;
  vault: Pick<VaultService, 'status'>;
  access: Pick<VaultAccess, 'ask' | 'askIfAllowed' | 'isAllowed' | 'onClosed' | 'isOpen' | 'agentsAsking' | 'noAnswer' | 'noAnswerLocked' | 'keepUntold' | 'told' | 'unlocked' | 'vaultRemoved'>;
  agent: (id: string) => VaultAgent | undefined;
  /** For an SSH key (`AgentSockets.prepare`): the server's keys when the entry has none. Throws when git and ssh could not use it. */
  prepareSsh?: (agent: string, entry: string, use: VaultUse) => Promise<VaultHostKey[] | undefined>;
  /** What the agent waits for; undefined: nothing any more. */
  setWait: (agent: string, wait: VaultWait | undefined) => void;
  /** Messages the agent, which wakes it. Answers why not when it may not be woken now; the agent then got nothing. */
  wake: (agent: string, msg: VaultNotice) => VaultNotWoken | undefined;
  /** The agents that cannot start because a key or token they need is in the locked Vault: an unlock moves them on too. */
  waitingForKey?: () => string[];
  /** The person stopped it: a call that this ended is not one that waits on. */
  stopped?: (agent: string) => boolean;
  /** For its transcript only: what its call just told it (`name` is missing when the Vault was locked). */
  noAnswer?: (agent: string, name: string | undefined) => void;
  log: Pick<Logger, 'warn'>;
  /** Each call that had to wait, once it is over (telemetry). */
  waited?: (agent: string, w: { outcome: VaultAskOutcome['outcome']; locked: boolean; ms: number }) => void;
  /** Each message to an agent whose call was over, and `why` it could not be woken for it (telemetry). */
  told?: (agent: string, t: { what: VaultNotice['notice']; why: VaultNotWoken | undefined; ms: number }) => void;
  now?: () => number;
  /** Runs `fn` after `ms`, unless what it returns is called first. */
  after?: (ms: number, fn: () => void) => () => void;
}

interface Asked {
  entry: string;
  use: VaultUse;
  reason: string;
  /** Throws when the entry (its id) cannot be used like that. It runs once the Vault is open, before a request is. */
  check?: (entry: string) => void;
}

type NewHost = Extract<VaultAskOutcome, { outcome: 'allowed' }>['newHost'];

/** One call that waits: for the Vault to be unlocked, or for the answer to `request`. */
interface Call {
  agent: string;
  since: number;
  asked: Asked;
  /** The Vault was locked when the agent called. */
  locked: boolean;
  request?: { id: string; name: string; kind: VaultEntryKind; use: VaultUse; newHost?: NewHost };
  /** `prepareSsh` is at work, for seconds. Until it is done there is nothing the person could answer. */
  preparing?: boolean;
  /** Its time was up meanwhile. */
  overdue?: boolean;
  settle: (answer: Promise<VaultAskOutcome> | VaultAskOutcome) => void;
  cancelTimer: () => void;
}

/** A call that is over without an answer: `request` is still open, or the Vault was locked and `asked` was never looked up. */
interface Left {
  since: number;
  request?: string;
  /** Missing after a restart, which loses it: names are not written down outside the Vault. */
  asked?: Asked;
}

/** A yes for a call that is over. */
interface LateYes {
  since: number;
  msg: Extract<VaultNotice, { notice: 'vault-allowed' }>;
  request?: VaultOpenRequest;
}

interface Untold {
  since: number;
  msg: VaultNotice;
  requests: string[];
  why: VaultNotWoken;
}

/**
 * Main's side of `vault_list` and `vault_ask` (wiki vault.md › Asking). A call waits here until the person answers its
 * request in `VaultAccess`; while the Vault is locked it waits for the unlock first, since nothing can be looked up
 * before.
 *
 * It waits `VAULT_ANSWER_WAIT_MS` at most, because the agent holds a running slot meanwhile. Then, or when its CLI drops the
 * call, the agent goes on without an answer, and gets one message when there is one (wiki vault.md › No answer yet).
 *
 * What a call or an agent waits for changes in one step, never between two: an answer finds either a call that waits, and
 * ends it, or none, and messages the agent.
 */
export class VaultAsks implements Omit<VaultBackend, 'fetch'> {
  private readonly now: () => number;
  private readonly after: NonNullable<VaultAsksOptions['after']>;
  /** Oldest first. */
  private readonly calls = new Set<Call>();
  /** By agent, oldest first. */
  private readonly left = new Map<string, Left[]>();
  private readonly untold = new Map<string, Untold[]>();
  /** Set during an unlock: an agent with several answers then still gets one message. */
  private lateYes: Array<LateYes & { agent: string }> | undefined;
  private wasLocked: boolean;
  /** What the last unlock did for the agents, until its command has answered. */
  private unlock: VaultUnlocked['agents'] | undefined;

  constructor(private readonly o: VaultAsksOptions) {
    this.now = o.now ?? Date.now;
    this.after = o.after ?? afterTimeout;
    this.wasLocked = this.locked();
    o.access.onClosed((id, end, { request, tell }) => {
      const calls = [...this.calls].filter((c) => c.request?.id === id);
      const left = this.takeLeft(request.agent, (l) => l.request === id);
      for (const c of calls) this.end(c, answered(c.request!, end));
      this.show(request.agent);
      if (calls.length || !tell) return;
      const since = left[0]?.since ?? request.at;
      if (end === 'denied') this.tell(request.agent, { since, msg: { kind: 'oide-notice', notice: 'vault-denied', name: request.name } }, [{ request, decision: end }]);
      else if (end === 'gone') this.tell(request.agent, { since, msg: { kind: 'oide-notice', notice: 'vault-gone', name: request.name } });
      else {
        const yes: LateYes = { since, msg: { kind: 'oide-notice', notice: 'vault-allowed', name: request.name, how: end, use: request.use }, request };
        if (this.lateYes) this.lateYes.push({ ...yes, agent: request.agent });
        else this.tellYes(request.agent, [yes]);
      }
    });
  }

  available({ agentId }: { agentId: string }): boolean {
    const { state } = this.o.vault.status();
    const agent = this.o.agent(agentId);
    return (state === 'locked' || state === 'unlocked') && !!agent?.live && mayUseVault(agent.spec);
  }

  /** Without the entries that cannot be read. */
  list(): VaultListing {
    return this.locked() ? { locked: true } : { locked: false, entries: this.o.store.listEntries().entries };
  }

  async ask({ agentId }: { agentId: string }, input: Asked, signal?: AbortSignal): Promise<VaultAskOutcome> {
    if ([...this.calls].filter((c) => c.agent === agentId).length >= VAULT_ACCESS_LIMITS.openRequests) {
      throw new IpcError(`${VAULT_ACCESS_LIMITS.openRequests} of your calls wait for the person already. Wait for an answer to one of them.`, 'too_many');
    }
    // Here too, since a locked Vault looks nothing up and still logs the reason.
    refuseSignInFromAgent(input);
    if (signal?.aborted) return { outcome: 'dropped' };
    const call: Call = { agent: agentId, since: this.now(), asked: input, locked: this.locked(), settle: () => {}, cancelTimer: () => {} };
    if (!call.locked) {
      const answer = this.lookUp(call);
      if (answer) {
        this.show(agentId);
        return answer;
      }
    }
    // This call waits for it now, not an earlier one.
    this.takeLeft(agentId, (l) => (call.request ? l.request === call.request.id : l.asked !== undefined && sameAsk(l.asked, input)));
    return new Promise((resolve) => {
      call.settle = resolve;
      call.cancelTimer = this.after(VAULT_ANSWER_WAIT_MS, () => this.noAnswer(call));
      this.calls.add(call);
      signal?.addEventListener('abort', () => this.end(call, { outcome: 'dropped' }), { once: true });
      this.show(agentId);
    });
  }

  /** The Vault was made, unlocked, locked or removed. */
  vaultChanged(): void {
    if (this.o.vault.status().state === 'none') return this.removed();
    const locked = this.locked();
    const opened = this.wasLocked && !locked;
    this.wasLocked = locked;
    if (locked) this.unlock = undefined;
    if (opened) this.unlock = this.carryOn();
    for (const agent of new Set([...[...this.calls].map((c) => c.agent), ...this.left.keys(), ...this.untold.keys()])) this.show(agent);
  }

  /** The answer of the command that unlocked it: what that did for the agents, or only who still needs an answer when it was open already. */
  unlocked(status: VaultStatus): VaultUnlocked {
    if (status.state !== 'unlocked') throw new IpcError('The Vault was locked in the meantime.', 'locked');
    const agents = this.unlock ?? { carryOn: 0, needAnswer: this.o.access.agentsAsking().size };
    this.unlock = undefined;
    return { ...status, agents };
  }

  /** oIDE started: the agents that waited in the last run wait on. Without a Vault they do not. */
  restore(agents: ReadonlyArray<Pick<AgentSummary, 'id' | 'vaultWait'>>): void {
    const { state } = this.o.vault.status();
    for (const { id, vaultWait: wait } of agents) {
      // Not one that waits for a key or token to start: it did not ask for anything.
      if (!wait || (startsAfterUnlock(wait) && !wait.noAnswer)) continue;
      if (state === 'locked' || state === 'unlocked') this.keepLeft(id, { since: wait.since, ...(wait.requestId ? { request: wait.requestId } : {}) });
      this.show(id);
    }
    if (state === 'unlocked') this.carryOn();
  }

  /** Why each agent waits, as far as this run was told: also while the Vault is locked, so it never says for which entry. */
  reasons(): VaultWaitReason[] {
    const out = new Map<string, string>();
    // As `show` picks them: a call that waits comes first, then the oldest one that is over.
    for (const c of this.calls) if (!out.has(c.agent)) out.set(c.agent, c.asked.reason);
    for (const [agent, [l]] of this.left) if (l?.asked && !out.has(agent)) out.set(agent, l.asked.reason);
    return [...out].map(([agent, reason]) => ({ agent, reason }));
  }

  /** Something about the agent changed: perhaps it may be woken now. */
  agentChanged(agent: string): void {
    const waiting = this.untold.get(agent);
    if (!waiting) return;
    // Taken out first: waking it changes the agent, which leads here again.
    this.untold.delete(agent);
    const still = waiting.flatMap((u) => {
      const why = this.o.wake(agent, u.msg);
      if (why) return [{ ...u, why }];
      for (const r of u.requests) this.o.access.told(r);
      this.o.told?.(agent, { what: u.msg.notice, why, ms: this.now() - u.since });
      return [];
    });
    if (still.length) this.untold.set(agent, still);
    this.show(agent);
  }

  /** Archived or removed. `VaultAccess` closes its requests. */
  agentGone(agent: string): void {
    this.left.delete(agent);
    this.untold.delete(agent);
    for (const c of [...this.calls]) if (c.agent === agent) this.end(c, { outcome: 'dropped' });
    this.left.delete(agent);
  }

  /**
   * oIDE quits: a call that still waits is over, and its agent waits on in the next run (`restore`). Before the agents are
   * stopped: after that, `stopped` no longer tells one the person stopped from one that oIDE did.
   */
  dispose(): void {
    for (const call of [...this.calls]) this.end(call, { outcome: 'dropped' });
  }

  private locked(): boolean {
    return this.o.vault.status().state === 'locked';
  }

  /** Nothing will be answered any more: calls that wait end, and each agent whose call was over gets one message. */
  private removed(): void {
    this.wasLocked = false;
    this.unlock = undefined;
    for (const call of [...this.calls]) this.end(call, Promise.reject(new IpcError(VAULT_WORDS.removed, 'none')));
    const since = new Map<string, number>();
    for (const [agent, all] of [...this.left, ...this.untold]) since.set(agent, Math.min(since.get(agent) ?? Infinity, ...all.map((x) => x.since)));
    this.left.clear();
    this.untold.clear();
    this.o.access.vaultRemoved();
    for (const [agent, at] of since) this.tell(agent, { since: at, msg: { kind: 'oide-notice', notice: 'vault-gone' } });
  }

  // ---------------------------------------------------------------- calls

  /** Asks for what the call wants, now that the Vault is open. Undefined: it waits, for the answer to its request or for `prepare`. */
  private lookUp(call: Call): VaultAskOutcome | undefined {
    const entry = this.checkedEntry(call.agent, call.asked);
    const ssh = 'host' in call.asked.use && this.isSshKey(entry);
    if (!ssh || !this.o.prepareSsh) return this.request(call, entry);
    call.preparing = true;
    void this.prepare(call, entry, this.o.prepareSsh);
    return undefined;
  }

  /** The one step that takes time. What happened meanwhile counts: the call may be over, or the Vault locked. */
  private async prepare(call: Call, entry: string, prepareSsh: NonNullable<VaultAsksOptions['prepareSsh']>): Promise<void> {
    let ask: () => VaultAskOutcome | undefined;
    try {
      const hostKeys = await prepareSsh(call.agent, entry, call.asked.use);
      ask = () => this.request(call, entry, hostKeys);
    } catch (e) {
      ask = () => {
        throw e;
      };
    }
    call.preparing = false;
    if (!this.calls.has(call)) return;
    // Locked: the next unlock looks it up again.
    if (!this.locked()) {
      try {
        const answer = ask();
        if (answer) return this.end(call, answer);
        this.takeLeft(call.agent, (l) => l.request === call.request!.id);
      } catch (e) {
        return this.end(call, Promise.reject(e as Error));
      }
    }
    if (call.overdue) this.noAnswer(call);
    else this.show(call.agent);
  }

  private request(call: Call, entry: string, hostKeys?: VaultHostKey[]): VaultAskOutcome | undefined {
    const { use, reason } = call.asked;
    const asked = this.o.access.ask({ agent: call.agent, entry, use, reason }, hostKeys);
    const newHost = asked.hostKeys?.some((k) => !k.known) ? { newHost: { fingerprints: asked.hostKeys.map((k) => k.fingerprint) } } : {};
    const about = { name: asked.name, kind: asked.kind, use: asked.use, ...newHost };
    if (asked.state === 'allowed') return { outcome: 'allowed', how: asked.how, ...about };
    call.request = { id: asked.request, ...about };
    return undefined;
  }

  private end(call: Call, answer: VaultAskOutcome | Promise<never>): void {
    if (!this.calls.delete(call)) return;
    call.cancelTimer();
    const outcome = answer instanceof Promise ? undefined : answer.outcome;
    // Dropped before there was a request, with the Vault open: no answer will come.
    const nothing = call.preparing && !this.locked();
    if (outcome === 'no-answer' || (outcome === 'dropped' && !nothing && !this.o.stopped?.(call.agent))) {
      this.keepLeft(call.agent, { since: call.since, ...(call.request ? { request: call.request.id } : { asked: call.asked }) });
    }
    this.show(call.agent);
    if (outcome && (call.locked || call.request)) this.o.waited?.(call.agent, { outcome, locked: call.locked, ms: this.now() - call.since });
    call.settle(answer);
  }

  private noAnswer(call: Call): void {
    if (!this.calls.has(call)) return;
    if (call.preparing) return void (call.overdue = true);
    if (call.request) this.o.access.noAnswer(call.request.id);
    else this.o.access.noAnswerLocked({ agent: call.agent, use: call.asked.use, reason: call.asked.reason });
    const name = call.request?.name;
    this.end(call, { outcome: 'no-answer', ...(name === undefined ? {} : { name }) });
    this.o.noAnswer?.(call.agent, name);
  }

  // ---------------------------------------------------------------- after a call

  private keepLeft(agent: string, l: Left): void {
    // They all lead to one message, so an agent that asks for something else every time need not be remembered in full.
    this.left.set(agent, [...(this.left.get(agent) ?? []), l].slice(-VAULT_ACCESS_LIMITS.openRequests));
  }

  private takeLeft(agent: string, which: (l: Left) => boolean): Left[] {
    const all = this.left.get(agent) ?? [];
    const rest = all.filter((l) => !which(l));
    if (rest.length) this.left.set(agent, rest);
    else this.left.delete(agent);
    return all.filter(which);
  }

  /**
   * The Vault was unlocked. Calls that wait ask now. Of the agents whose call was over: one that has access goes on, one
   * whose request is still open waits on, and any other is told to ask again. Each gets one message at most.
   */
  private carryOn(): VaultUnlocked['agents'] {
    const goOn = new Set<string>(this.o.waitingForKey?.());
    const needAnswer = new Set<string>();
    const before = new Set([...this.calls].filter((c) => c.request));
    this.lateYes = [];
    try {
      this.o.access.unlocked();
    } catch (e) {
      this.o.log.warn('[vault] could not look at the open requests after the unlock', (e as { code?: unknown }).code ?? 'unknown');
    }
    const late = this.lateYes;
    this.lateYes = undefined;
    for (const c of before) if (!this.calls.has(c)) goOn.add(c.agent);

    for (const call of [...this.calls].filter((c) => !c.request)) {
      try {
        const answer = call.preparing ? undefined : this.lookUp(call);
        if (answer) this.end(call, answer);
        else if (call.request) this.takeLeft(call.agent, (l) => l.request === call.request!.id);
        // Its request comes in a moment.
        else if (!this.o.access.isAllowed({ agent: call.agent, entry: this.checkedEntry(call.agent, call.asked), use: call.asked.use, reason: call.asked.reason })) needAnswer.add(call.agent);
      } catch (e) {
        this.end(call, Promise.reject(e as Error));
      }
      goOn.add(call.agent);
    }

    for (const agent of new Set([...late.map((y) => y.agent), ...this.left.keys()])) {
      const yes: LateYes[] = late.filter((y) => y.agent === agent);
      const over = this.takeLeft(agent, (l) => l.request === undefined || !this.o.access.isOpen(l.request));
      let askAgain: Left | undefined;
      let noAccess = false;
      for (const l of over) {
        const found = this.accessFor(agent, l);
        if (typeof found === 'object') yes.push({ since: l.since, msg: found });
        else {
          askAgain ??= l;
          noAccess ||= found === 'none';
        }
      }
      if (!yes.length && !askAgain) continue;
      if (this.tellYes(agent, yes, askAgain)) continue;
      (noAccess ? needAnswer : goOn).add(agent);
    }
    for (const agent of this.o.access.agentsAsking()) needAnswer.add(agent);
    return { carryOn: [...goOn].filter((a) => !needAnswer.has(a)).length, needAnswer: needAnswer.size };
  }

  /** Whether the agent has access to what it asked for while the Vault was locked. `unknown`: that is lost, or was no proper request. */
  private accessFor(agent: string, { asked }: Left): LateYes['msg'] | 'none' | 'unknown' {
    if (!asked) return 'unknown';
    try {
      const a = this.o.access.askIfAllowed({ agent, entry: this.checkedEntry(agent, asked), use: asked.use, reason: asked.reason });
      return a ? { kind: 'oide-notice', notice: 'vault-allowed', name: a.name, how: a.how, use: a.use } : 'none';
    } catch {
      return 'unknown';
    }
  }

  /** One message for all of it. More than one thing: the agent asks again, and is answered at once where it has access. */
  private tellYes(agent: string, yes: LateYes[], askAgain?: Left): VaultNotWoken | undefined {
    const since = Math.min(...yes.map((y) => y.since), ...(askAgain ? [askAgain.since] : []));
    const msg: VaultNotice = yes.length === 1 && !askAgain ? yes[0]!.msg : { kind: 'oide-notice', notice: 'vault-unlocked' };
    return this.tell(
      agent,
      { since, msg },
      yes.flatMap((y) => (y.request ? [{ request: y.request, decision: y.msg.how }] : [])),
    );
  }

  private tell(agent: string, { since, msg }: Pick<Untold, 'since' | 'msg'>, answers: Array<{ request: VaultOpenRequest; decision: 'once' | 'session' | 'always' | 'denied' }> = []): VaultNotWoken | undefined {
    const why = this.o.wake(agent, msg);
    this.o.told?.(agent, { what: msg.notice, why, ms: this.now() - since });
    if (why) {
      this.untold.set(agent, [...(this.untold.get(agent) ?? []), { since, msg, requests: answers.map((a) => a.request.id), why }]);
      for (const { request, decision } of answers) this.o.access.keepUntold(request, decision, why);
    }
    this.show(agent);
    return why;
  }

  /** A call that waits comes first, since the agent stands still for it. */
  private show(agent: string): void {
    const locked = this.locked();
    const call = [...this.calls].find((c) => c.agent === agent && (locked || !c.preparing));
    const [left] = this.left.get(agent) ?? [];
    const [untold] = this.untold.get(agent) ?? [];
    const wait = ({ since }: { since: number }, requestId: string | undefined): VaultWait => ({ since, locked, ...(requestId ? { requestId } : {}) });
    this.o.setWait(
      agent,
      call
        ? wait(call, call.request?.id)
        : left
          ? { ...wait(left, left.request), noAnswer: true }
          : untold && { ...wait(untold, untold.requests[0]), noAnswer: true, notWoken: untold.why },
    );
  }

  /** Throws, before anyone is asked, when this agent could not use the entry like that. */
  private checkedEntry(agent: string, { entry, check }: Asked): string {
    const id = this.entryId(entry);
    check?.(id);
    const spec = this.o.agent(agent)?.spec;
    if (spec && !mayUseVaultSsh(spec) && this.isSshKey(id)) throw new IpcError(NO_SSH_YET, 'no_ssh_agent');
    return id;
  }

  private isSshKey(id: string): boolean {
    return this.o.store.listEntries().entries.find((e) => e.id === id)?.kind === 'ssh-key';
  }

  /** By id, or by name without regard to case. Names are the person's, so two entries can have the same one. */
  entryId(asked: string): string {
    const { entries } = this.o.store.listEntries();
    if (entries.some((e) => e.id === asked)) return asked;
    const named = entries.filter((e) => e.name.toLowerCase() === asked.toLowerCase());
    if (named.length === 1) return named[0]!.id;
    throw named.length
      ? new IpcError('Several entries have that name. Give the id from vault_list.', 'invalid_input')
      : new IpcError('The Vault has no such entry. Call vault_list to see what there is.', 'not_found');
  }
}

/** For a board's planning agent. */
const NO_SSH_YET = 'You cannot log in over SSH yet: a planning agent has no way to use an SSH key from the Vault. The user was not asked. Plan without it, or say what is blocked.';

const answered = ({ id: _id, ...about }: NonNullable<Call['request']>, end: VaultRequestEnd): VaultAskOutcome =>
  end === 'denied' || end === 'gone' ? { outcome: end, name: about.name } : { outcome: 'allowed', how: end, ...about };

const sameAsk = (a: Asked, b: Asked): boolean => a.entry.toLowerCase() === b.entry.toLowerCase() && JSON.stringify(a.use) === JSON.stringify(b.use);

function afterTimeout(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}
