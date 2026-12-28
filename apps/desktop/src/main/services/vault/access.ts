import { randomUUID } from 'node:crypto';
import {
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
  type VaultLogEntryRef,
  type VaultLogEvent,
  type VaultLogResult,
  type VaultLogStarter,
  type VaultLogTarget,
  type VaultLogWork,
  type VaultRequest,
  type VaultRequestAnswered,
} from '@oide/protocol';
import { VaultError, vaultEntrySummary, type VaultStore } from '@oide/store';
import { IpcError, type InvokeMeta, type Logger } from '../../ipc/router.js';
import type { VaultPerson } from './person.js';
import { allowsUse, readUse } from './places.js';
import type { VaultService } from './vault.js';

/** What oIDE knows of an agent, from the agent's own spec: never from what the agent says. */
export interface VaultAgent {
  title: string;
  spec: Pick<AgentSpec, 'projectId' | 'autopilot' | 'schedule' | 'startedBy' | 'reviewOf' | 'boardTriage' | 'boardPlan' | 'kind' | 'provider'>;
  /** False once it is archived: it may not ask, but others may have been started by it. */
  live: boolean;
}

export interface VaultAccessOptions {
  store: VaultStore;
  vault: Pick<VaultService, 'requireOn'>;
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

/** What `ask` answers, with the entry's name and kind and the use in the form it was read. */
export type VaultAheadResult = { name: string; kind: VaultEntryKind; use: VaultLogTarget } & ({ state: 'allowed'; how: VaultAccessInfo['how'] } | { state: 'waiting'; request: string });

/** `gone`: nobody answered, and nobody can: the agent, the entry or the project went away. */
export type VaultRequestEnd = VaultRequestAnswered['decision'] | 'gone';

/** Without `access`, every use of the entry ends: it was removed. */
export interface VaultAccessEnd {
  entry: string;
  access?: string;
}

/** `host_key`: the server is none of those the agent may use the key at. */
export type VaultSshUse = { refused: 'host_key' | 'no_access' } | { access: VaultAccessInfo; host: string; done: (result: VaultLogResult) => void };

interface OpenRequest {
  id: string;
  at: number;
  agent: string;
  project: string;
  entry: string;
  use: VaultLogTarget;
  reason: string;
  /** For an SSH key at a host whose keys the entry does not have. */
  hostKeys?: VaultHostKey[];
}

/** One ask, checked: `same` is the open request for exactly this, `access` what allows it. */
interface Asked {
  agentId: string;
  agent: VaultAgent;
  entry: VaultEntrySummary;
  use: VaultLogTarget;
  reason: string;
  same: OpenRequest | undefined;
  access: VaultAccessInfo | undefined;
}

type AccessRow = Omit<Extract<VaultLogEvent, { kind: 'access' }>, 'kind' | 'entry'>;

/**
 * Who may use an entry of the Vault (ADR 0068, wiki vault.md › Access). An agent's use needs access the person gave: once,
 * for the session of that agent, or always for an agent or a project. Without it, or for a host or command the entry does
 * not name, a request waits for the person.
 *
 * It shares nothing with the permission prompts, which the orchestrator, "Allow all" and Bypass can answer: requests are
 * only here, and only `answer` ends them with a yes. Once and session access are in memory, so a restart ends them; what
 * lasts is encrypted in the Vault, so nothing is allowed while that is locked.
 *
 * `request` is synchronous from the check to the use of the access, so two uses at one moment cannot share one "once".
 */
export class VaultAccess {
  private readonly now: () => number;
  /** By id, oldest first. */
  private readonly requests = new Map<string, OpenRequest>();
  /** Once and session access, by id, oldest first. */
  private readonly inMemory = new Map<string, VaultAccessInfo>();
  /** Why an agent said it needs an SSH key at a host, for the log of the login that follows. By agent, then entry and host. */
  private readonly sshReasons = new Map<string, Map<string, string>>();
  private readonly endListeners: Array<(end: VaultAccessEnd) => number> = [];
  private readonly closedListeners: Array<(request: string, end: VaultRequestEnd) => void> = [];

  constructor(private readonly o: VaultAccessOptions) {
    this.now = o.now ?? Date.now;
  }

  // ---------------------------------------------------------------- agents

  /** For main, which knows which agent asks. Uses the access there is for this one use, or opens a request (the same one twice stays one). */
  request(ask: VaultAsk): VaultAskResult {
    const asked = this.read(ask);
    const { agentId, agent, entry, use, reason, same, access } = asked;
    if (!access) return this.open(asked);
    const facts = { ...this.agentFacts(agentId, agent), reason, target: use, decision: access.how, decidedBy: 'grant' as const };
    this.log(entry.id, facts);
    if (access.how === 'once') this.inMemory.delete(access.id);
    if (same) this.close(same, access.how);
    if (same || access.how === 'once') this.o.changed(entry.id);
    return { state: 'allowed', access, done: (result) => this.used(entry.id, { ...facts, result }) };
  }

  /**
   * For `vault_ask`, before a use: as `request`, but it uses nothing, so a "once" stays for the use that follows.
   * `hostKeys`: those of the server, for an SSH key whose entry does not have them.
   */
  ask(ask: VaultAsk, hostKeys?: VaultHostKey[]): VaultAheadResult {
    const asked = this.read(ask);
    const { agentId, agent, entry, use, reason, same, access } = asked;
    const about = { name: entry.name, kind: entry.kind, use };
    if (entry.kind === 'ssh-key' && 'host' in use) {
      const said = this.sshReasons.get(agentId) ?? new Map<string, string>();
      this.sshReasons.set(agentId, said.set(reasonKey(entry.id, use.host), reason));
    }
    if (!access) return { ...this.open(asked, hostKeys), ...about };
    this.log(entry.id, { ...this.agentFacts(agentId, agent), reason, target: use, decision: access.how, decidedBy: 'grant' });
    if (same) {
      this.close(same, access.how);
      this.o.changed(entry.id);
    }
    return { state: 'allowed', how: access.how, ...about };
  }

  /** What is asked, checked, with the access and the open request there are for exactly that. */
  private read(ask: VaultAsk): Asked {
    this.o.vault.requireOn();
    const parsed = VaultAsk.safeParse(ask);
    if (!parsed.success) throw new IpcError(`Name the entry, one host or command, and why you need it in at most ${VAULT_ACCESS_LIMITS.reason} characters.`, 'invalid_input');
    const { agent: agentId, reason } = parsed.data;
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
    this.log(entry.id, { ...this.agentFacts(agentId, agent), reason, target: use });
    const request: OpenRequest = { id: randomUUID(), at: this.now(), agent: agentId, project: agent.spec.projectId, entry: entry.id, use, reason, ...(hostKeys?.length ? { hostKeys } : {}) };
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
   * One login of this agent with an SSH key, at the server that proved it holds `hostKey` (base64). Uses the access there
   * is, and never opens a request: the agent asks with `vault_ask`. `done` logs whether it was signed.
   */
  useSshKey({ agent: agentId, entry: id, hostKey }: { agent: string; entry: string; hostKey: string }): VaultSshUse {
    this.o.vault.requireOn();
    const agent = this.liveAgent(agentId);
    const entry = this.entry(id);
    const hostOf = (keys: VaultHostKey[] = []) => keys.find((k) => k.key === hostKey)?.host;
    const standing = this.standing(agentId, agent, id);
    const once = this.sshOnce(agentId, id);
    let access = standing;
    let host = standing && hostOf(entry.hostKeys);
    if (host === undefined) {
      access = once.find(({ use, hostKeys }) => (host = hostOf(hostKeys ?? entry.hostKeys?.filter((k) => use && 'host' in use && k.host === use.host))) !== undefined);
    }
    if (!access || host === undefined) return { refused: standing || once.length ? 'host_key' : 'no_access' };

    const said = this.sshReasons.get(agentId);
    const reason = said?.get(reasonKey(id, host));
    const facts = { ...this.agentFacts(agentId, agent), ...(reason !== undefined ? { reason } : {}), target: { host }, decision: access.how, decidedBy: 'grant' as const };
    this.log(id, facts);
    said?.delete(reasonKey(id, host));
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
  onClosed(fn: (request: string, end: VaultRequestEnd) => void): void {
    this.closedListeners.push(fn);
  }

  /** Runs `fn` when access ends before its time. It closes the uses under way with that access and returns how many. */
  onEnd(fn: (end: VaultAccessEnd) => number): void {
    this.endListeners.push(fn);
  }

  // ---------------------------------------------------------------- the person

  listRequests(meta: InvokeMeta): VaultRequest[] {
    this.requireLook(meta);
    const { entries } = this.o.store.listEntries();
    return [...this.requests.values()].flatMap((r) => {
      const entry = entries.find((e) => e.id === r.entry);
      return entry ? [this.view(r, entry)] : [];
    });
  }

  async answer(input: VaultAnswerRequestInput, meta: InvokeMeta): Promise<VaultRequestAnswered> {
    const { decision } = input;
    this.o.vault.requireOn();
    if (decision === 'denied') this.o.person.refuseOrchestrator(meta);
    else if (input.decision === 'always') await this.o.person.requirePerson(meta, 'always', input.passphrase);
    else await this.o.person.requirePerson(meta, 'approve');

    // Read after the wait for the passphrase: the request, the agent or the entry may be gone, or the entry changed.
    const open = this.requests.get(input.id);
    if (!open) throw new IpcError('This request is not open any more.', 'not_found');
    const request = this.view(open, this.entry(open.entry));
    const agent = this.liveAgent(open.agent);
    const facts = { ...this.agentFacts(open.agent, agent), reason: open.reason, target: open.use, decision, decidedBy: 'person' as const };

    if (decision === 'denied' || decision === 'once') {
      this.log(open.entry, facts);
      if (decision === 'once') this.remember({ entry: open.entry, how: 'once', holder: this.agentHolder(open.agent, agent), use: open.use, ...(request.outside && open.hostKeys ? { hostKeys: open.hostKeys } : {}) });
    } else {
      if (request.outside) throw new IpcError('The entry is not for this host or command. Allow it once, or add the host or command to the entry first.', 'once_only');
      if (input.decision !== 'always') {
        this.log(open.entry, facts);
        this.giveSession(open.entry, this.agentHolder(open.agent, agent));
      } else if (input.to.kind === 'agent') {
        this.giveAlways(open.entry, this.agentHolder(open.agent, agent), facts);
      } else {
        const { unattended } = input.to;
        if (request.unattended && !unattended) {
          throw new IpcError('This agent works with nobody watching. Allow Autopilot and scheduled agents too, or allow only this agent.', 'unattended');
        }
        this.giveAlways(open.entry, { kind: 'project', ...request.project, unattended }, { project: request.project, reason: open.reason, target: open.use });
      }
    }
    if (decision !== 'denied' && open.hostKeys && !request.outside) this.saveHostKeys(open.entry, open.hostKeys);
    this.close(open, decision);
    this.closeCovered(open.entry);
    this.o.changed(open.entry);
    return { request, decision };
  }

  /** Oldest first. */
  list(meta: InvokeMeta): VaultAccessList {
    this.requireLook(meta);
    const { access, damaged } = this.lasting();
    return { access: [...this.inMemory.values(), ...access].map((a) => this.named(a)).sort((a, b) => a.at - b.at), damaged };
  }

  /** With the agent's name of now, like the list of access. */
  lastUses(meta: InvokeMeta): VaultLastUse[] {
    this.requireLook(meta);
    return [...this.o.store.log.lastUses()].map(([entry, { at, agent }]) => {
      const known = agent && this.o.agent(agent.id);
      return { entry, at, ...(agent ? { agent: { id: agent.id, name: known?.title || agent.name, exists: known !== undefined } } : {}) };
    });
  }

  async give(input: VaultGiveAccessInput, meta: InvokeMeta): Promise<VaultAccessInfo> {
    this.o.vault.requireOn();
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
      if (input.how === 'always') {
        given = this.giveAlways(id, holder, facts);
      } else {
        this.log(id, { ...facts, decision: 'session', decidedBy: 'person' });
        given = this.giveSession(id, holder);
      }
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
    this.closeGone((r) => r.agent === id);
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
    this.closeGone((r) => r.entry === id);
    this.tellEnd({ entry: id });
    this.o.changed(id);
  }

  // ---------------------------------------------------------------- access

  /** Access for exactly this use. A "once" is used only when nothing else allows it. */
  private accessFor(agentId: string, agent: VaultAgent, entry: VaultEntrySummary, use: VaultLogTarget): VaultAccessInfo | undefined {
    const inMemory = [...this.inMemory.values()].filter((a) => a.entry === entry.id && a.holder.id === agentId);
    const lasting = allowsUse(entry, use) && hostKnown(entry, use) ? this.standing(agentId, agent, entry.id) : undefined;
    return lasting ?? inMemory.find((a) => a.use && sameUse(a.use, use));
  }

  /** Session or always access of this agent to the entry, for the hosts and commands the entry names. */
  private standing(agentId: string, agent: VaultAgent, entry: string): VaultAccessInfo | undefined {
    const covers = ({ holder }: VaultAccessInfo) =>
      holder.kind === 'agent' ? holder.id === agentId : holder.id === agent.spec.projectId && (holder.unattended || !this.isUnattended(agent));
    return [...this.inMemory.values(), ...this.lasting().access].find((a) => a.how !== 'once' && a.entry === entry && covers(a));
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

  /** Always access, without that of projects removed since. */
  private lasting(): VaultAccessList {
    const { grants, damaged } = this.o.store.listGrants();
    const access = grants.filter((g) => this.o.projectName(projectOf(g.holder)) !== undefined).map((g) => ({ ...g, how: 'always' as const }));
    return { access, damaged };
  }

  private lastingIfOpen(): VaultAccessInfo[] {
    return this.o.store.state() === 'open' ? this.o.store.listGrants().grants.map((g) => ({ ...g, how: 'always' as const })) : [];
  }

  private remember(access: Omit<VaultAccessInfo, 'id' | 'at'>): VaultAccessInfo {
    const a = { ...access, id: randomUUID(), at: this.now() };
    this.inMemory.set(a.id, a);
    return a;
  }

  private giveSession(entry: string, holder: VaultAccessHolder): VaultAccessInfo {
    const old = [...this.inMemory.values()].find((a) => a.how === 'session' && a.entry === entry && a.holder.id === holder.id);
    return old ?? this.remember({ entry, how: 'session', holder });
  }

  /** One for each holder: the same again changes nothing, and another mark for unattended agents replaces the old one. */
  private giveAlways(entry: string, holder: VaultAccessHolder, facts: AccessRow): VaultAccessInfo {
    const old = this.lasting().access.find((a) => a.entry === entry && a.holder.kind === holder.kind && a.holder.id === holder.id);
    const same = old && (holder.kind === 'agent' || (old.holder.kind === 'project' && old.holder.unattended === holder.unattended));
    const given = this.o.store.change(() => {
      this.log(entry, { ...facts, decision: 'always', decidedBy: 'person', ...(holder.kind === 'project' ? { unattended: holder.unattended } : {}) });
      if (same) return old;
      if (old) this.o.store.removeGrant(old.id);
      return { ...this.o.store.addGrant({ entry, holder }), how: 'always' as const };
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
        ...(access.use ? { target: access.use } : {}),
        decision: 'revoked',
        decidedBy: by,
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

  private close(r: OpenRequest, end: VaultRequestEnd): void {
    if (!this.requests.delete(r.id)) return;
    for (const fn of this.closedListeners) {
      try {
        fn(r.id, end);
      } catch (e) {
        this.o.log.warn('[vault] could not tell that a request is closed', codeOf(e));
      }
    }
  }

  /** Other open requests that the access given just now allows: there is nothing left to answer. */
  private closeCovered(entryId: string): void {
    const entry = this.entry(entryId);
    for (const r of [...this.requests.values()].filter((x) => x.entry === entryId && allowsUse(entry, x.use) && hostKnown(entry, x.use))) {
      const agent = this.o.agent(r.agent);
      const access = agent && this.standing(r.agent, agent, entryId);
      if (access) this.close(r, access.how);
    }
  }

  private closeGone(which: (r: OpenRequest) => boolean): void {
    for (const r of [...this.requests.values()].filter(which)) {
      const agent = this.o.agent(r.agent);
      this.tryLog(r.entry, { ...(agent ? this.agentFacts(r.agent, agent) : { agent: { id: r.agent, name: r.agent } }), reason: r.reason, target: r.use, decision: 'no-answer' });
      this.close(r, 'gone');
      this.o.changed(r.entry);
    }
  }

  private view(r: OpenRequest, entry: VaultEntrySummary): VaultRequest {
    const agent = this.o.agent(r.agent);
    if (!agent) throw noAgent();
    const hostKeys = r.hostKeys ?? entry.hostKeys?.filter((k) => 'host' in r.use && k.host === r.use.host);
    return {
      id: r.id,
      at: r.at,
      ...this.agentFacts(r.agent, agent),
      unattended: this.isUnattended(agent),
      entry: { id: entry.id, name: entry.name, kind: entry.kind },
      use: r.use,
      outside: !allowsUse(entry, r.use),
      reason: r.reason,
      ...(hostKeys?.length ? { hostKeys } : {}),
    };
  }

  // ---------------------------------------------------------------- lookups

  private requireLook(meta: InvokeMeta): void {
    this.o.vault.requireOn();
    this.o.person.refuseOrchestrator(meta);
  }

  /** Throws while the Vault is locked. */
  private entry(id: string): VaultEntrySummary {
    return vaultEntrySummary(this.o.store.readEntry(id));
  }

  private readUse(entry: VaultEntrySummary, asked: VaultLogTarget): VaultLogTarget {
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

/** Also the same way for the secret to go in: that is part of what the person allowed. */
const sameUse = (a: VaultLogTarget, b: VaultLogTarget): boolean => ('host' in a ? 'host' in b && a.host === b.host : 'command' in b && a.command === b.command && JSON.stringify(a.secretIn) === JSON.stringify(b.secretIn));
/** An SSH key is for servers whose key the person's yes covers. Without one, also an agent with access asks, and the request shows it. */
const hostKnown = ({ kind, hostKeys }: VaultEntrySummary, use: VaultLogTarget): boolean => kind !== 'ssh-key' || !('host' in use) || !!hostKeys?.some((k) => k.host === use.host);
const reasonKey = (entry: string, host: string): string => `${entry} ${host}`;
const projectOf = (holder: VaultAccessHolder): string => (holder.kind === 'project' ? holder.id : holder.projectId);
const noAgent = () => new IpcError('There is no such agent at work.', 'not_found');
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | undefined)?.code ?? 'unknown';
