import { randomUUID } from 'node:crypto';
import {
  holdsClaudeSignIn,
  VAULT_ACCESS_LIMITS,
  VaultAsk,
  type AgentSpec,
  type VaultAccessHolder,
  type VaultAccessInfo,
  type VaultAccessList,
  type VaultAccessRevoked,
  type VaultAnswerRequestInput,
  type VaultEntryKind,
  type VaultEntrySummary,
  type VaultGiveAccessInput,
  type VaultHostKey,
  type VaultLastUse,
  type VaultLogAccess,
  type VaultLogCheck,
  type VaultLogEntryRef,
  type VaultLogEvent,
  type VaultLogQuery,
  type VaultLogRead,
  type VaultLogResult,
  type VaultLogStarter,
  type VaultLogWork,
  type VaultNotWoken,
  type VaultRequest,
  type VaultRequestAnswered,
  type VaultUse,
} from '@oide/protocol';
import { VaultError, vaultEntrySummary, type VaultOpenRequest, type VaultStore } from '@oide/store';
import { IpcError, type InvokeMeta, type Logger } from '../../ipc/router.js';
import type { VaultPerson } from './person.js';
import { allowsUse, logTarget, readUse } from './places.js';

/** What oIDE knows of an agent, from the agent's own spec: never from what the agent says. */
export interface VaultAgent {
  title: string;
  spec: Pick<AgentSpec, 'projectId' | 'autopilot' | 'schedule' | 'startedBy' | 'reviewOf' | 'boardTriage' | 'boardPlan' | 'kind' | 'purpose' | 'provider'>;
  /** False once it is archived: it may not ask, but others may have been started by it. */
  live: boolean;
}

export interface VaultAccessOptions {
  store: VaultStore;
  person: Pick<VaultPerson, 'requirePerson' | 'refuseOrchestrator'>;
  agent: (id: string) => VaultAgent | undefined;
  /** Undefined once the project is removed: what was given to it or its agents then lets nobody in. */
  projectName: (id: string) => string | undefined;
  scheduleName: (id: string) => string | undefined;
  /** Tells every window and tab. */
  changed: (entry: string) => void;
  log: Pick<Logger, 'warn'>;
  now?: () => number;
}

/** `allowed`: this one use may go ahead now. `done` logs how it went. `waiting`: the person has not answered yet. */
export type VaultAskResult =
  | { state: 'allowed'; access: VaultAccessInfo; done: (result: VaultLogResult) => void }
  | { state: 'waiting'; request: string };

/** What `ask` answers, with the entry's name and kind and the use in the form it was read. `hostKeys`: for an SSH key, those of the server. */
export type VaultAheadResult = { name: string; kind: VaultEntryKind; use: VaultUse; hostKeys?: VaultHostKey[] } & ({ state: 'allowed'; how: VaultAccessInfo['how'] } | { state: 'waiting'; request: string });

/** `gone`: nobody answered, and nobody can: the agent, the entry or the project went away. */
export type VaultRequestEnd = VaultRequestAnswered['decision'] | 'gone';

/** Without `access`, every use of the entry ends: it was removed. */
export interface VaultAccessEnd {
  entry: string;
  access?: string;
}

/** The id of the access of each use under way: one that has two is in it twice. */
export type OpenUses = readonly string[];

/** `host_key`: the server is none of those the agent may use the key at. */
export type VaultSshUse = { refused: 'host_key' | 'no_access' } | { access: VaultAccessInfo; host: string; done: (result: VaultLogResult) => void };

/** `tell`: the agent does not know yet, and is still there to be told. `request.name` is the entry's name of now. */
export interface VaultRequestClosed {
  request: VaultOpenRequest;
  tell: boolean;
}

/** Answered, but oIDE may not wake the agent yet to say so. */
interface Untold {
  request: VaultOpenRequest;
  decision: VaultRequestAnswered['decision'];
  why: VaultNotWoken;
}

/** One ask, checked: `same` is the open request for exactly this, `access` what allows it. */
interface Asked {
  agentId: string;
  agent: VaultAgent;
  entry: VaultEntrySummary;
  use: VaultUse;
  reason: string;
  same: VaultOpenRequest | undefined;
  access: VaultAccessInfo | undefined;
}

/** An ask that was allowed, until the use that follows it. */
interface Granted {
  ask: string;
  agent: string;
  entry: string;
  use: VaultUse;
  reason: string;
  /** The id of the access that allowed it. A use that other access lets in, given after a revoke for example, is not its use. */
  access: string;
}
/** An agent may ask and then never use what it got: the oldest are forgotten, and their use gets a row of its own. */
const GRANTED_KEPT = 200;

type AccessRow = Omit<Extract<VaultLogEvent, { kind: 'access' }>, 'kind' | 'entry'>;

/**
 * Who may use an entry of the Vault (ADR 0068, wiki vault.md › Access). An agent's use needs access the person gave: once,
 * for the session of that agent, or always for an agent or a project. Without it, or for a host or command the entry does
 * not name, a request waits for the person.
 *
 * It shares nothing with the permission prompts, which the orchestrator, "Allow all" and Bypass can answer: requests are
 * only here, and only `answer`, or access given before, ends them with a yes. Once and session access are in memory, so a
 * restart ends them; what lasts is encrypted in the Vault, so nothing is allowed while that is locked. Open requests are
 * there too, so a restart loses none.
 *
 * `request` is synchronous from the check to the use of the access, so two uses at one moment cannot share one "once".
 */
export class VaultAccess {
  private readonly now: () => number;
  /** By id, oldest first. */
  private readonly requests = new Map<string, VaultOpenRequest>();
  /** Not open any more. By id, oldest first. */
  private readonly untold = new Map<string, Untold>();
  /** Open requests that the log already says had no answer in time. */
  private readonly unanswered = new Set<string>();
  /** Once and session access, by id, oldest first. */
  private readonly inMemory = new Map<string, VaultAccessInfo>();
  /** Oldest first. */
  private granted: Granted[] = [];
  /** Why an agent said it needs an SSH key at a host, for the log of the login that follows. By agent, then entry and host. */
  private readonly sshReasons = new Map<string, Map<string, string>>();
  private readonly endListeners: Array<(end: VaultAccessEnd) => number> = [];
  private readonly openCounters: Array<() => OpenUses | Promise<OpenUses>> = [];
  private readonly closedListeners: Array<(request: string, end: VaultRequestEnd, about: VaultRequestClosed) => void> = [];

  constructor(private readonly o: VaultAccessOptions) {
    this.now = o.now ?? Date.now;
  }

  // ---------------------------------------------------------------- agents

  /** For main, which knows which agent asks. Uses the access there is for this one use, or opens a request (the same one twice stays one). */
  request(ask: VaultAsk): VaultAskResult {
    const asked = this.read(ask);
    const { agentId, agent, entry, use, reason, same, access } = asked;
    if (!access) return this.open(asked);
    const id = same?.id ?? this.takeGranted(agentId, entry.id, use, reason, access.id) ?? randomUUID();
    const facts = { ask: id, ...this.agentFacts(agentId, agent), reason, target: logTarget(use), decision: access.how, decidedBy: 'grant' as const, access: logAccess(this.named(access)) };
    this.log(entry.id, facts);
    if (access.how === 'once') this.inMemory.delete(access.id);
    if (same) this.close(same, access.how, false);
    // Always: the windows show who uses the entry now.
    this.o.changed(entry.id);
    return { state: 'allowed', access, done: (result) => this.used(entry.id, { ...facts, result }) };
  }

  /**
   * For `vault_ask`, before a use: as `request`, but it uses nothing, so a "once" stays for the use that follows.
   * `hostKeys`: those of the server, for an SSH key whose entry does not have them.
   */
  ask(ask: VaultAsk, hostKeys?: VaultHostKey[]): VaultAheadResult {
    const asked = this.read(ask);
    const { agentId, agent, entry, use, reason, same, access } = asked;
    const keys = same?.hostKeys ?? hostKeys ?? savedKeys(entry, use);
    const about = { name: entry.name, kind: entry.kind, use, ...(keys.length ? { hostKeys: keys } : {}) };
    if (entry.kind === 'ssh-key' && 'host' in use) {
      const said = this.sshReasons.get(agentId) ?? new Map<string, string>();
      this.sshReasons.set(agentId, said.set(reasonKey(entry.id, use.host), reason));
    }
    if (!access) return { ...this.open(asked, hostKeys), ...about };
    const id = same?.id ?? this.takeGranted(agentId, entry.id, use, reason, access.id) ?? randomUUID();
    this.log(entry.id, { ask: id, ...this.agentFacts(agentId, agent), reason, target: logTarget(use), decision: access.how, decidedBy: 'grant', access: logAccess(this.named(access)) });
    this.keepGranted({ ask: id, agent: agentId, entry: entry.id, use, reason, access: access.id });
    if (same) {
      this.close(same, access.how, false);
      this.o.changed(entry.id);
    }
    return { state: 'allowed', how: access.how, ...about };
  }

  /** As `ask`, but without access it opens no request: undefined. For what was asked while the Vault was locked. */
  askIfAllowed(ask: VaultAsk): Extract<VaultAheadResult, { state: 'allowed' }> | undefined {
    const answer = this.read(ask).access && this.ask(ask);
    return answer?.state === 'allowed' ? answer : undefined;
  }

  /** Whether `ask` would answer at once. Changes nothing. */
  isAllowed(ask: VaultAsk): boolean {
    return this.read(ask).access !== undefined;
  }

  /** What is asked, checked, with the access and the open request there are for exactly that. */
  private read(ask: VaultAsk): Asked {
    const parsed = VaultAsk.safeParse(ask);
    if (!parsed.success) throw new IpcError(`Name the entry, one host or command, and why you need it in at most ${VAULT_ACCESS_LIMITS.reason} characters.`, 'invalid_input');
    const { agent: agentId, reason } = parsed.data;
    refuseSignInFromAgent(parsed.data);
    const agent = this.liveAgent(agentId);
    const entry = this.entry(parsed.data.entry);
    const use = this.readUse(entry, parsed.data.use);

    const same = [...this.requests.values()].find((r) => r.agent === agentId && r.entry === entry.id && sameUse(r.use, use));
    return { agentId, agent, entry, use, reason, same, access: this.accessFor(agentId, agent, entry, use) };
  }

  private open({ agentId, agent, entry, use, reason, same }: Asked, hostKeys?: VaultHostKey[]): { state: 'waiting'; request: string } {
    if (same) return { state: 'waiting', request: same.id };
    if ([...this.requests.values()].filter((r) => r.agent === agentId).length >= VAULT_ACCESS_LIMITS.openRequests) {
      throw new IpcError(`${VAULT_ACCESS_LIMITS.openRequests} of your requests wait for the person already. Wait for an answer to one of them.`, 'too_many');
    }
    const request: VaultOpenRequest = { id: randomUUID(), at: this.now(), agent: agentId, project: agent.spec.projectId, entry: entry.id, name: entry.name, use, reason, ...(hostKeys?.length ? { hostKeys } : {}) };
    this.o.store.change(() => {
      this.log(entry.id, { ask: request.id, ...this.agentFacts(agentId, agent), reason, target: logTarget(use) });
      this.o.store.addRequest(request);
    });
    this.requests.set(request.id, request);
    this.o.changed(entry.id);
    return { state: 'waiting', request: request.id };
  }

  /** The SSH keys this agent may log in with now, by name. None while the Vault is locked. */
  sshKeys(agentId: string): VaultEntrySummary[] {
    const agent = this.o.agent(agentId);
    if (!agent?.live || this.o.store.state() !== 'open') return [];
    return this.o.store.listEntries().entries.filter((e) => e.kind === 'ssh-key' && (this.standing(agentId, agent, e.id) || this.sshOnce(agentId, e.id).length));
  }

  /**
   * With what the agent could log in at `host` now, and the keys that server may have. For main's own `ssh` (`vault_ssh`),
   * which knows no others. Uses nothing.
   */
  sshAccess({ agent: agentId, entry: id, host }: { agent: string; entry: string; host: string }): { access: string; hostKeys: VaultHostKey[] } | undefined {
    const agent = this.liveAgent(agentId);
    const entry = this.entry(id);
    const use = { host };
    const saved = savedKeys(entry, use);
    const standing = allowsUse(entry, use) && saved.length ? this.standing(agentId, agent, id) : undefined;
    const access = standing ?? this.sshOnce(agentId, id).find((a) => a.use && covers(a.use, use));
    return access && { access: access.id, hostKeys: access.hostKeys ?? saved };
  }

  /**
   * One login of this agent with an SSH key, at the server that proved it holds `hostKey` (base64). Uses the access there
   * is, and never opens a request: the agent asks with `vault_ask`. `done` logs whether it was signed. `only`: the one host
   * it may be, where that is known; two hosts can be one server with one key. `reason`: why, where main knows it for this
   * login; else the last one asked with for that host.
   */
  useSshKey({ agent: agentId, entry: id, hostKey, only, reason: given }: { agent: string; entry: string; hostKey: string; only?: string; reason?: string }): VaultSshUse {
    const agent = this.liveAgent(agentId);
    const entry = this.entry(id);
    const hostOf = (keys: VaultHostKey[] = []) => keys.find((k) => k.key === hostKey && (only === undefined || k.host === only))?.host;
    const standing = this.standing(agentId, agent, id);
    const once = this.sshOnce(agentId, id);
    let access = standing;
    let host = standing && hostOf(entry.hostKeys);
    if (host === undefined) {
      access = once.find(({ use, hostKeys }) => (host = hostOf(hostKeys ?? entry.hostKeys?.filter((k) => use && 'host' in use && k.host === use.host))) !== undefined);
    }
    if (!access || host === undefined) return { refused: standing || once.length ? 'host_key' : 'no_access' };

    const said = this.sshReasons.get(agentId);
    const last = said?.get(reasonKey(id, host));
    const reason = given ?? last;
    const ask = (reason !== undefined && this.takeGranted(agentId, id, { host }, reason, access.id)) || randomUUID();
    const facts = { ask, ...this.agentFacts(agentId, agent), ...(reason !== undefined ? { reason } : {}), target: { host }, decision: access.how, decidedBy: 'grant' as const, access: logAccess(this.named(access)) };
    this.log(id, facts);
    // Another call's reason stays for its own login.
    if (reason === last) said?.delete(reasonKey(id, host));
    if (access.how === 'once') {
      this.inMemory.delete(access.id);
      this.o.changed(id);
    }
    return { access, host, done: (result) => this.used(id, { ...facts, result }) };
  }

  private sshOnce(agentId: string, entry: string): VaultAccessInfo[] {
    return [...this.inMemory.values()].filter((a) => a.how === 'once' && a.entry === entry && a.holder.id === agentId);
  }

  /** Runs `fn` when a request is not open any more. After a yes the agent's side asks again, which uses the access. */
  onClosed(fn: (request: string, end: VaultRequestEnd, about: VaultRequestClosed) => void): void {
    this.closedListeners.push(fn);
  }

  isOpen(request: string): boolean {
    return this.requests.has(request);
  }

  /** The agents with an open request. */
  agentsAsking(): Set<string> {
    return new Set([...this.requests.values()].map((r) => r.agent));
  }

  /** The agent was told to go on without an answer. The request stays open; the log says so once. */
  noAnswer(request: string): void {
    const r = this.requests.get(request);
    if (!r || this.unanswered.has(request)) return;
    this.unanswered.add(request);
    this.tryLog(r.entry, { ask: r.id, ...this.agentFactsOf(r.agent), reason: r.reason, target: logTarget(r.use), decision: 'no-answer', stillOpen: true });
  }

  /** The same for a call made while the Vault was locked. The log does not name the entry: what the agent called it was not looked up. */
  noAnswerLocked({ agent, use, reason }: Omit<VaultAsk, 'entry'>): void {
    try {
      this.o.store.log.append({ kind: 'access', ...this.agentFactsOf(agent), reason, target: logTarget(use), decision: 'no-answer', stillOpen: true });
    } catch (e) {
      this.o.log.warn('[vault] could not log a call without an answer', codeOf(e));
    }
  }

  /** An answered request stays in the person's list, with why its agent was not woken, until `told`. */
  keepUntold(request: VaultOpenRequest, decision: Untold['decision'], why: VaultNotWoken): void {
    this.untold.set(request.id, { request, decision, why });
    this.o.changed(request.entry);
  }

  told(request: string): void {
    const u = this.untold.get(request);
    if (!u) return;
    this.untold.delete(request);
    this.o.changed(u.request.entry);
  }

  /**
   * After an unlock: the requests that were open when oIDE stopped are open again, without those that nobody can answer any
   * more, and what access given before covers is closed with a yes.
   */
  unlocked(): void {
    const { requests, damaged } = this.o.store.listRequests();
    for (const id of damaged) {
      this.o.log.warn('[vault] left out a request that cannot be read', id);
      this.forgetRow(id);
    }
    for (const r of requests) if (!this.requests.has(r.id)) this.requests.set(r.id, r);
    this.closeGone((r) => !this.o.agent(r.agent)?.live || this.o.projectName(r.project) === undefined);
    for (const entry of new Set([...this.requests.values()].map((r) => r.entry))) {
      try {
        this.closeCovered(entry);
      } catch (e) {
        // An entry that cannot be read: its requests stay, and the person can deny them.
        this.o.log.warn('[vault] could not look at the requests for an entry', codeOf(e));
      }
      this.o.changed(entry);
    }
  }

  /** Runs `fn` when access ends before its time. It closes the uses under way with that access and returns how many. */
  onEnd(fn: (end: VaultAccessEnd) => number): void {
    this.endListeners.push(fn);
  }

  /** `fn` says which uses are under way, by the id of their access: those that its `onEnd` would close. */
  countOpen(fn: () => OpenUses | Promise<OpenUses>): void {
    this.openCounters.push(fn);
  }

  // ---------------------------------------------------------------- the person

  /** The open ones, then those with an answer that their agent does not know yet (`untold`). */
  listRequests(meta: InvokeMeta): VaultRequest[] {
    this.requireLook(meta);
    const { entries } = this.o.store.listEntries();
    const view = (r: VaultOpenRequest): VaultRequest[] => {
      const entry = entries.find((e) => e.id === r.entry);
      return entry ? [this.view(r, entry)] : [];
    };
    return [...[...this.requests.values()].flatMap(view), ...[...this.untold.values()].flatMap((u) => view(u.request))];
  }

  async answer(input: VaultAnswerRequestInput, meta: InvokeMeta): Promise<VaultRequestAnswered> {
    const { decision } = input;
    if (decision === 'denied') this.o.person.refuseOrchestrator(meta);
    else if (input.decision === 'always') await this.o.person.requirePerson(meta, 'always', input.passphrase);
    else await this.o.person.requirePerson(meta, 'approve');

    // Read after the wait for the passphrase: the request, the agent or the entry may be gone, or the entry changed.
    const open = this.requests.get(input.id);
    if (!open) throw new IpcError('This request is not open any more.', 'not_found');
    const request = this.view(open, this.entry(open.entry));
    const agent = this.liveAgent(open.agent);
    const facts = { ask: open.id, ...this.agentFacts(open.agent, agent), reason: open.reason, target: logTarget(open.use) };
    const holder = this.agentHolder(open.agent, agent);

    let given: VaultAccessInfo | undefined;
    if (decision === 'denied') this.log(open.entry, { ...facts, decision, decidedBy: 'person' });
    else if (decision === 'once') given = this.remember({ entry: open.entry, how: 'once', holder, use: open.use, ...(request.outside && open.hostKeys ? { hostKeys: open.hostKeys } : {}) }, facts);
    else {
      if (request.outside) throw new IpcError('The entry is not for this host or command. Allow it once, or add the host or command to the entry first.', 'once_only');
      if (input.decision !== 'always') {
        given = this.giveSession(open.entry, holder, facts);
      } else if (input.to.kind === 'agent') {
        given = this.giveAlways(open.entry, holder, facts);
      } else {
        const { unattended } = input.to;
        if (request.unattended && !unattended) {
          throw new IpcError('This agent works with nobody watching. Allow Autopilot and scheduled agents too, or allow only this agent.', 'unattended');
        }
        given = this.giveAlways(open.entry, { kind: 'project', ...request.project, unattended }, facts);
      }
    }
    if (decision !== 'denied' && open.hostKeys && !request.outside) this.saveHostKeys(open.entry, open.hostKeys);
    if (given) this.keepGranted({ ...open, ask: open.id, access: given.id });
    this.close(open, decision);
    this.closeCovered(open.entry);
    this.o.changed(open.entry);
    return { request: { ...request, ...this.untoldOf(open.id) }, decision };
  }

  /** Oldest first. */
  list(meta: InvokeMeta): VaultAccessList {
    this.requireLook(meta);
    const { access, damaged } = this.lasting();
    const used = this.o.store.log.lastUsesByAccess();
    const listed = [...this.inMemory.values(), ...access].map((a) => {
      const usedAt = used.get(a.id);
      return { ...this.named(a), ...(usedAt === undefined ? {} : { usedAt }) };
    });
    return { access: listed.sort((a, b) => a.at - b.at), damaged };
  }

  /** As `list`, with who uses it now. */
  async listWithOpen(meta: InvokeMeta): Promise<VaultAccessList> {
    this.requireLook(meta);
    const open = new Map<string, number>();
    for (const id of (await Promise.all(this.openCounters.map((count) => this.tryCount(count)))).flat()) open.set(id, (open.get(id) ?? 0) + 1);
    // Read after the wait, so that nothing is listed that was revoked meanwhile.
    const { access, damaged } = this.list(meta);
    return { access: access.map((a) => (open.has(a.id) ? { ...a, open: open.get(a.id) } : a)), damaged };
  }

  private async tryCount(count: () => OpenUses | Promise<OpenUses>): Promise<OpenUses> {
    try {
      return await count();
    } catch (e) {
      this.o.log.warn('[vault] could not count the uses under way', codeOf(e));
      return [];
    }
  }

  /** With the agent's name of now, like the list of access. */
  lastUses(meta: InvokeMeta): VaultLastUse[] {
    this.requireLook(meta);
    return [...this.o.store.log.lastUses()].map(([entry, { at, agent }]) => {
      const known = agent && this.o.agent(agent.id);
      return { entry, at, ...(agent ? { agent: { id: agent.id, name: known?.title || agent.name, exists: known !== undefined } } : {}) };
    });
  }

  /** A page of the audit log, with what a screen needs to show and filter it. The rows are as they were written, also their names. */
  readLog(query: VaultLogQuery, meta: InvokeMeta): VaultLogRead {
    this.requireLook(meta);
    const { log } = this.o.store;
    const { rows, next } = log.list(query);
    const { agents, projects } = log.seen();
    const inRows = new Set(rows.flatMap(({ event: e }) => (e.kind === 'access' && e.agent ? [e.agent.id] : [])));
    const named = (names: ReadonlyMap<string, string>) => [...names].map(([id, name]) => ({ id, name })).reverse();
    return { rows, ...(next !== undefined ? { next } : {}), existing: [...inRows].filter((id) => this.o.agent(id) !== undefined), agents: named(agents), projects: named(projects) };
  }

  checkLog(meta: InvokeMeta): VaultLogCheck {
    this.requireLook(meta);
    return { problems: this.o.store.log.check() };
  }

  async give(input: VaultGiveAccessInput, meta: InvokeMeta): Promise<VaultAccessInfo> {
    if (input.how === 'always') await this.o.person.requirePerson(meta, 'always', input.passphrase);
    else await this.o.person.requirePerson(meta, 'approve');
    const { id } = this.entry(input.entry);

    let given: VaultAccessInfo;
    if (input.how === 'always' && input.to.kind === 'project') {
      const name = this.o.projectName(input.to.id);
      if (name === undefined) throw new IpcError('There is no such project.', 'not_found');
      given = this.giveAlways(id, { ...input.to, name: name || input.to.id }, { project: { id: input.to.id, name: name || input.to.id } });
    } else {
      const agentId = input.how === 'always' ? input.to.id : input.agent;
      const agent = this.liveAgent(agentId);
      const holder = this.agentHolder(agentId, agent);
      const facts = this.agentFacts(agentId, agent);
      given = input.how === 'always' ? this.giveAlways(id, holder, facts) : this.giveSession(id, holder, facts);
    }
    this.closeCovered(id);
    this.o.changed(id);
    return given;
  }

  /** Ends it even when that cannot be logged. */
  revoke(id: string, meta: InvokeMeta): VaultAccessRevoked {
    this.requireLook(meta);
    const access = this.inMemory.get(id) ?? this.lasting().access.find((a) => a.id === id);
    if (access) return { closed: this.end(access, 'person') };
    // One that cannot be read: nobody has it, and nothing says whose it was.
    if (!this.o.store.change(() => this.o.store.removeGrant(id))) throw new IpcError('There is no such access any more.', 'not_found');
    return { closed: 0 };
  }

  /** From now on the entry's SSH key may be used at the servers with these keys. Not for a host that has keys, or is none of the entry's. */
  saveHostKeys(id: string, found: VaultHostKey[]): void {
    const { name, hosts, hostKeys: old = [] } = this.entry(id);
    const added = found.filter((k) => hosts.includes(k.host) && !old.some((o) => o.host === k.host));
    if (!added.length) return;
    this.o.store.change(() => {
      this.o.store.updateEntry(id, { hostKeys: [...old, ...added] });
      for (const host of new Set(added.map((k) => k.host))) {
        const fingerprints = added.filter((k) => k.host === host).map((k) => k.fingerprint);
        this.o.store.log.append({ kind: 'oide', action: 'host-keys-saved', entry: { id, name }, host, fingerprints });
      }
    });
  }

  // ---------------------------------------------------------------- what goes away

  /** What was given to it always stays: it can come back from the archive. */
  agentArchived(id: string): void {
    this.sshReasons.delete(id);
    this.endMemory((a) => a.holder.id === id);
    this.granted = this.granted.filter((g) => g.agent !== id);
    this.closeGone((r) => r.agent === id);
    for (const u of this.untold.values()) if (u.request.agent === id) this.told(u.request.id);
  }

  agentRemoved(id: string): void {
    this.agentArchived(id);
    for (const a of this.lastingIfOpen()) if (a.holder.kind === 'agent' && a.holder.id === id) this.end(a);
  }

  /** While the Vault is locked, what lasts cannot be read; `lasting` leaves it out from then on. */
  projectRemoved({ id }: { id: string }): void {
    this.endMemory((a) => projectOf(a.holder) === id);
    this.closeGone((r) => r.project === id);
    for (const a of this.lastingIfOpen()) if (projectOf(a.holder) === id) this.end(a, 'person');
  }

  /** What lasts went with the entry, in the store. */
  entryRemoved(id: string): void {
    for (const a of this.inMemory.values()) if (a.entry === id) this.inMemory.delete(a.id);
    this.closeGone((r) => r.entry === id, true);
    this.tellEnd({ entry: id });
    this.o.changed(id);
  }

  /** The whole Vault is gone, with all that lasts. `VaultAsks` tells the agents. */
  vaultRemoved(): void {
    this.inMemory.clear();
    this.untold.clear();
    this.sshReasons.clear();
    this.granted = [];
    for (const r of [...this.requests.values()]) this.close(r, 'gone', false);
  }

  // ---------------------------------------------------------------- access

  /** Access for exactly this use. A "once" is used only when nothing else allows it. */
  private accessFor(agentId: string, agent: VaultAgent, entry: VaultEntrySummary, use: VaultUse): VaultAccessInfo | undefined {
    const inMemory = [...this.inMemory.values()].filter((a) => a.entry === entry.id && a.holder.id === agentId);
    const lasting = allowsUse(entry, use) && hostKnown(entry, use) ? this.standing(agentId, agent, entry.id) : undefined;
    return lasting ?? inMemory.find((a) => a.use && covers(a.use, use));
  }

  /** Session or always access of this agent to the entry, for the hosts and commands the entry names. */
  private standing(agentId: string, agent: VaultAgent, entry: string): VaultAccessInfo | undefined {
    const letsIn = ({ holder }: VaultAccessInfo) =>
      holder.kind === 'agent' ? holder.id === agentId : holder.id === agent.spec.projectId && (holder.unattended || !this.isUnattended(agent));
    return [...this.inMemory.values(), ...this.lasting().access].find((a) => a.how !== 'once' && a.entry === entry && letsIn(a));
  }

  /**
   * Autopilot or a schedule started it, or it was started by (or reviews the work of) such an agent. Also when that agent
   * cannot be found any more: then nobody can say that a person was there.
   */
  private isUnattended(agent: VaultAgent): boolean {
    const seen = new Set<string>();
    for (let a = agent; ; ) {
      if (a.spec.autopilot || a.spec.schedule || a.spec.boardTriage) return true;
      const by = a.spec.startedBy ?? a.spec.reviewOf;
      if (by === undefined) return false;
      const starter = seen.has(by) ? undefined : this.o.agent(by);
      if (!starter) return true;
      seen.add(by);
      a = starter;
    }
  }

  /**
   * Always access, without that of projects removed since. What the log says was ended is back only because a program put its
   * row back in the database: it lets nobody in, and is listed as damaged so the person can remove it.
   */
  private lasting(): VaultAccessList {
    const { grants, damaged } = this.o.store.listGrants();
    const { ended, removed } = this.o.store.log.seen();
    const over = (g: { id: string; entry: string }) => ended.has(g.id) || removed.has(g.entry);
    const access = grants.filter((g) => !over(g) && this.o.projectName(projectOf(g.holder)) !== undefined).map((g) => ({ ...g, how: 'always' as const }));
    return { access, damaged: [...damaged, ...grants.filter(over).map((g) => g.id)] };
  }

  private lastingIfOpen(): VaultAccessInfo[] {
    return this.o.store.state() === 'open' ? this.o.store.listGrants().grants.map((g) => ({ ...g, how: 'always' as const })) : [];
  }

  /** Once or session access that the person gives now, logged first. */
  private remember(access: Omit<VaultAccessInfo, 'id' | 'at'>, facts: AccessRow): VaultAccessInfo {
    const a = { ...access, id: randomUUID(), at: this.now() };
    this.logGiven(a, facts);
    this.inMemory.set(a.id, a);
    return a;
  }

  private giveSession(entry: string, holder: VaultAccessHolder, facts: AccessRow): VaultAccessInfo {
    const old = [...this.inMemory.values()].find((a) => a.how === 'session' && a.entry === entry && a.holder.id === holder.id);
    if (!old) return this.remember({ entry, how: 'session', holder }, facts);
    this.logGiven(old, facts);
    return old;
  }

  private logGiven(a: VaultAccessInfo, facts: AccessRow): void {
    this.log(a.entry, { ...facts, decision: a.how, decidedBy: 'person', access: logAccess(a), ...(a.holder.kind === 'project' ? { unattended: a.holder.unattended } : {}) });
  }

  private keepGranted(g: Granted): void {
    this.granted = [...this.granted, { ask: g.ask, agent: g.agent, entry: g.entry, use: g.use, reason: g.reason, access: g.access }].slice(-GRANTED_KEPT);
  }

  /** The ask that this use follows, so the log shows them as one. Not with another reason: the person read the first. */
  private takeGranted(agent: string, entry: string, use: VaultUse, reason: string, access: string): string | undefined {
    const found = this.granted.find((g) => g.agent === agent && g.entry === entry && g.reason === reason && g.access === access && covers(g.use, use));
    this.granted = this.granted.filter((g) => g !== found);
    return found?.ask;
  }

  /** One for each holder: the same again changes nothing, and another mark for unattended agents replaces the old one. */
  private giveAlways(entry: string, holder: VaultAccessHolder, facts: AccessRow): VaultAccessInfo {
    const old = this.lasting().access.find((a) => a.entry === entry && a.holder.kind === holder.kind && a.holder.id === holder.id);
    const same = old && (holder.kind === 'agent' || (old.holder.kind === 'project' && old.holder.unattended === holder.unattended));
    const given = this.o.store.change(() => {
      if (old && !same) this.o.store.removeGrant(old.id);
      const now = same ? old : { ...this.o.store.addGrant({ entry, holder }), how: 'always' as const };
      this.logGiven(now, facts);
      return now;
    });
    if (old && !same) this.tellEnd({ entry, access: old.id });
    return given;
  }

  /** First the access, then the uses under way. Logged when the person did it. */
  private end(access: VaultAccessInfo, by?: 'person'): number {
    if (!this.inMemory.delete(access.id)) this.o.store.change(() => this.o.store.removeGrant(access.id));
    if (by) {
      const { holder } = access;
      const project = projectOf(holder);
      this.tryLog(access.entry, {
        ...(holder.kind === 'agent' ? { agent: { id: holder.id, name: holder.name } } : {}),
        project: { id: project, name: holder.kind === 'project' ? holder.name : this.projectNamed(project) },
        ...(access.use ? { target: logTarget(access.use) } : {}),
        decision: 'revoked',
        decidedBy: by,
        access: logAccess(access),
      });
    }
    const closed = this.tellEnd({ entry: access.entry, access: access.id });
    this.o.changed(access.entry);
    return closed;
  }

  private endMemory(which: (a: VaultAccessInfo) => boolean): void {
    for (const a of [...this.inMemory.values()].filter(which)) this.end(a);
  }

  private tellEnd(end: VaultAccessEnd): number {
    let closed = 0;
    for (const fn of this.endListeners) {
      try {
        closed += fn(end);
      } catch (e) {
        this.o.log.warn('[vault] could not close the uses of ended access', codeOf(e));
      }
    }
    return closed;
  }

  // ---------------------------------------------------------------- requests

  private close(r: VaultOpenRequest, end: VaultRequestEnd, tell = true): void {
    if (!this.requests.delete(r.id)) return;
    this.unanswered.delete(r.id);
    this.forgetRow(r.id);
    const about = { request: { ...r, name: this.entryRef(r.entry).name ?? r.name }, tell };
    for (const fn of this.closedListeners) {
      try {
        fn(r.id, end, about);
      } catch (e) {
        this.o.log.warn('[vault] could not tell that a request is closed', codeOf(e));
      }
    }
  }

  /** Left behind, it would be open again after a restart: then its agent is told once more, and nothing is allowed by it. */
  private forgetRow(id: string): void {
    try {
      this.o.store.change(() => this.o.store.removeRequest(id));
    } catch (e) {
      this.o.log.warn('[vault] could not remove a closed request', codeOf(e));
    }
  }

  /** Open requests that access now allows: there is nothing left to answer. */
  private closeCovered(entryId: string): void {
    const entry = this.entry(entryId);
    for (const r of [...this.requests.values()].filter((x) => x.entry === entryId && allowsUse(entry, x.use) && hostKnown(entry, x.use))) {
      const agent = this.o.agent(r.agent);
      const access = agent && this.standing(r.agent, agent, entryId);
      if (!access) continue;
      this.log(entryId, { ask: r.id, ...this.agentFacts(r.agent, agent), reason: r.reason, target: logTarget(r.use), decision: access.how, decidedBy: 'grant', access: logAccess(this.named(access)) });
      this.keepGranted({ ...r, ask: r.id, access: access.id });
      this.close(r, access.how);
    }
  }

  /** `tell`: the agent is still there; only what it asked for is not. */
  private closeGone(which: (r: VaultOpenRequest) => boolean, tell = false): void {
    for (const r of [...this.requests.values()].filter(which)) {
      this.tryLog(r.entry, { ask: r.id, ...this.agentFactsOf(r.agent), reason: r.reason, target: logTarget(r.use), decision: 'no-answer' });
      this.close(r, 'gone', tell);
      this.o.changed(r.entry);
    }
  }

  private view(r: VaultOpenRequest, entry: VaultEntrySummary): VaultRequest {
    const agent = this.o.agent(r.agent);
    if (!agent) throw noAgent();
    const hostKeys = r.hostKeys ?? savedKeys(entry, r.use);
    return {
      id: r.id,
      at: r.at,
      ...this.agentFacts(r.agent, agent),
      unattended: this.isUnattended(agent),
      entry: { id: entry.id, name: entry.name, kind: entry.kind },
      use: r.use,
      outside: !allowsUse(entry, r.use),
      reason: r.reason,
      ...(hostKeys.length ? { hostKeys } : {}),
      ...this.untoldOf(r.id),
    };
  }

  private untoldOf(request: string): Pick<VaultRequest, 'untold'> {
    const u = this.untold.get(request);
    return u ? { untold: { decision: u.decision, why: u.why } } : {};
  }

  // ---------------------------------------------------------------- lookups

  requireLook(meta: InvokeMeta): void {
    this.o.person.refuseOrchestrator(meta);
  }

  /** Throws while the Vault is locked. */
  private entry(id: string): VaultEntrySummary {
    return vaultEntrySummary(this.o.store.readEntry(id));
  }

  private readUse(entry: VaultEntrySummary, asked: VaultUse): VaultUse {
    if (entry.kind === 'ssh-key' && 'command' in asked) throw new IpcError('An SSH key is used at a host, not in a command.', 'wrong_kind');
    if (entry.kind === 'file' && 'host' in asked) throw new IpcError('A file is used in a command, not at a host.', 'wrong_kind');
    const use = readUse(asked, entry.kind);
    if (use) return use;
    if ('host' in asked) throw new IpcError('Name one full host such as github.com, with a port if it is not the usual one.', 'invalid_host');
    throw new IpcError('Give the command on one line, without invisible characters.', 'invalid_command');
  }

  /** Never the orchestrator, whose own access nobody could give or see (it is not on the Wall). */
  private liveAgent(id: string): VaultAgent {
    const agent = this.o.agent(id);
    if (!agent?.live) throw noAgent();
    if (agent.spec.kind === 'orchestrator') throw new IpcError('The orchestrator cannot use the Vault.', 'forbidden');
    return agent;
  }

  private agentHolder(id: string, { title, spec }: VaultAgent): VaultAccessHolder {
    return { kind: 'agent', id, name: title || id, projectId: spec.projectId };
  }

  /** With the names of now: an agent is often renamed soon after it starts. */
  private named(a: VaultAccessInfo): VaultAccessInfo {
    const { holder } = a;
    const name = holder.kind === 'agent' ? this.o.agent(holder.id)?.title : this.o.projectName(holder.id);
    return { ...a, holder: { ...holder, name: name || holder.name } };
  }

  private projectNamed(id: string): string {
    return this.o.projectName(id) || id;
  }

  private agentFactsOf(id: string): Pick<AccessRow, 'agent' | 'project' | 'work' | 'startedBy'> {
    const agent = this.o.agent(id);
    return agent ? this.agentFacts(id, agent) : { agent: { id, name: id } };
  }

  private agentFacts(id: string, { title, spec }: VaultAgent): { agent: { id: string; name: string }; project: { id: string; name: string }; work?: VaultLogWork; startedBy: VaultLogStarter } {
    const { autopilot, schedule, startedBy: by } = spec;
    const work: VaultLogWork | undefined = autopilot
      ? { kind: 'card', boardId: autopilot.boardId, id: autopilot.cardId, name: autopilot.cardTitle || autopilot.cardId }
      : schedule
        ? { kind: 'schedule', id: schedule, name: this.o.scheduleName(schedule) || schedule }
        : undefined;
    const startedBy: VaultLogStarter =
      autopilot || spec.boardTriage
        ? { kind: 'autopilot' }
        : schedule
          ? { kind: 'schedule' }
          : by !== undefined
            ? { kind: 'agent', id: by, name: this.o.agent(by)?.title || by }
            : { kind: 'person' };
    return { agent: { id, name: title || id }, project: { id: spec.projectId, name: this.projectNamed(spec.projectId) }, ...(work ? { work } : {}), startedBy };
  }

  // ---------------------------------------------------------------- the log

  /** Before what it is about: what cannot be logged is not allowed. */
  private log(entry: string, row: AccessRow): void {
    this.o.store.log.append({ kind: 'access', entry: this.entryRef(entry), ...row });
  }

  /** For what has happened already, or must happen all the same. */
  /** A use is over: the windows show when the entry was last used. */
  private used(entry: string, row: AccessRow): void {
    this.tryLog(entry, row);
    this.o.changed(entry);
  }

  private tryLog(entry: string, row: AccessRow): void {
    try {
      this.log(entry, row);
    } catch (e) {
      this.o.log.warn('[vault] could not log what happened to access', codeOf(e));
    }
  }

  /** Without a name while the Vault is locked, or when the entry is gone. */
  private entryRef(id: string): VaultLogEntryRef {
    try {
      return { id, name: this.entry(id).name };
    } catch (e) {
      if (e instanceof VaultError) return { id };
      throw e;
    }
  }
}

/** Hard rule 3 (CLAUDE.md): what an agent asks is kept in the request and the log, and `sent` leaves oIDE, so a Claude sign-in in either goes no further. */
export function refuseSignInFromAgent({ use, reason }: Pick<VaultAsk, 'use' | 'reason'>, sent: readonly string[] = []): void {
  if ([reason, ...Object.values(use), ...sent].some((t) => typeof t === 'string' && holdsClaudeSignIn(t))) {
    throw new IpcError('This holds a Claude sign-in, which oIDE never stores or sends. Leave it out.', 'claude_sign_in');
  }
}

/** Also the same way for the secret to go in: that is part of what the person allowed. */
function sameUse(a: VaultUse, b: VaultUse): boolean {
  if ('command' in a || 'command' in b) return 'command' in a && 'command' in b && a.command === b.command && JSON.stringify(a.secretIn) === JSON.stringify(b.secretIn);
  if ('url' in a || 'url' in b) return 'url' in a && 'url' in b && a.method === b.method && a.url === b.url;
  return a.host === b.host;
}
/** What was allowed for a host, without a word on the request, is for any one request there. */
const covers = (allowed: VaultUse, use: VaultUse): boolean => sameUse(allowed, use) || ('host' in allowed && !('url' in allowed) && 'url' in use && allowed.host === use.host);
/** The keys that the entry has of the server at `use.host`. */
const savedKeys = ({ hostKeys = [] }: VaultEntrySummary, use: VaultUse): VaultHostKey[] => hostKeys.filter((k) => 'host' in use && k.host === use.host);
/** An SSH key is for servers whose key the person's yes covers. Without one, also an agent with access asks, and the request shows it. */
const hostKnown = (entry: VaultEntrySummary, use: VaultUse): boolean => entry.kind !== 'ssh-key' || !('host' in use) || savedKeys(entry, use).length > 0;
const reasonKey = (entry: string, host: string): string => `${entry} ${host}`;
const logAccess = ({ id, at, holder }: VaultAccessInfo): VaultLogAccess => ({ id, at, to: { kind: holder.kind, id: holder.id, name: holder.name } });
const projectOf = (holder: VaultAccessHolder): string => (holder.kind === 'project' ? holder.id : holder.projectId);
const noAgent = () => new IpcError('There is no such agent at work.', 'not_found');
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | undefined)?.code ?? 'unknown';
