/** The words on a Vault request (wiki screen-focus.md › The Vault request). Pure. */
import type { AgentSummary, VaultEntryKind, VaultEntrySummary, VaultHostKey, VaultRequest, VaultSecretIn } from '@oide/protocol';

export type VaultDecision = 'once' | 'session' | 'always' | 'denied';

/** Who started the agent, after its name. */
export function startedByText({ startedBy, work }: Pick<VaultRequest, 'startedBy' | 'work'>): string {
  switch (startedBy.kind) {
    case 'person':
      return 'started by you';
    case 'autopilot':
      return 'started by Autopilot';
    case 'schedule':
      return work?.kind === 'schedule' ? `started by the schedule ${work.name}` : 'started by a schedule';
    case 'agent':
      return `started by the agent ${startedBy.name}`;
  }
}

/** What the agent wants to do with the entry, whole. */
export function askedUse(use: VaultRequest['use']): { label: 'Command' | 'Request' | 'Host'; text: string; secretIn?: VaultSecretIn | undefined } {
  if ('command' in use) return { label: 'Command', text: use.command, secretIn: use.secretIn };
  return 'url' in use ? { label: 'Request', text: `${use.method} ${use.url}` } : { label: 'Host', text: use.host };
}

/** Where the keys of an SSH server came from, and what a yes does with them. They have one source: `known_hosts`, or the server. */
export const hostKeysText = (keys: readonly VaultHostKey[]): string =>
  keys.every((k) => k.known)
    ? 'From a known_hosts file on the computer oIDE runs on. oIDE signs only for a server with this key.'
    : 'Not in a known_hosts file: this is what the server says. Compare it with the one you were given for it. oIDE signs only for a server with this key.';

const SECRET: Record<VaultEntryKind, string> = { token: 'token', login: 'login', 'ssh-key': 'key', file: 'file’s text' };

/** How the command gets the secret: part of what is allowed. */
export function secretInText(s: VaultSecretIn): string {
  switch (s.way) {
    case 'stdin':
      return 'On its standard input';
    case 'env':
      return `In the variable ${s.variable}`;
    case 'login':
      return `User name in ${s.usernameVariable}, password in ${s.passwordVariable}`;
    case 'file':
      return s.variable ? `In a temporary file, its path in ${s.variable}` : 'In a temporary file, its path in place of {file}';
  }
}

/** What oIDE does with the secret. */
export function whatOideDoes({ use, entry }: Pick<VaultRequest, 'use' | 'entry'>): string {
  if ('command' in use) return `oIDE runs the command and removes the ${SECRET[entry.kind]} from its output. The command itself can still read it.`;
  if (entry.kind === 'ssh-key') return 'oIDE signs the connection. The agent does not see the key.';
  // The person decides by the method and the address, so say what else the agent chooses and they do not see.
  if ('url' in use) return 'oIDE sends the request. The agent chose its headers and body, which are not shown here, and sees only the answer.';
  return 'oIDE sends the request. The agent sees only the answer.';
}

/** The hosts or commands the entry is for, of the kind this request is about. */
export const placesOf = (use: VaultRequest['use'], entry: Pick<VaultEntrySummary, 'hosts' | 'commands'> | undefined): string[] => (entry ? ('command' in use ? entry.commands : entry.hosts) : []);

/**
 * What an answer does once the agent was told to go on without it. Undefined while its call still waits. `always`: a
 * hint for work that nobody watches.
 */
export function lateText(agent: Pick<AgentSummary, 'status' | 'vaultWait'>, request: Pick<VaultRequest, 'unattended' | 'outside' | 'project' | 'startedBy'>): string | undefined {
  if (!agent.vaultWait?.noAnswer) return undefined;
  switch (agent.status) {
    case 'queued':
    case 'starting':
    case 'running':
    case 'needs-permission':
    case 'waiting-on-job':
      return 'The agent carries on without it. If you allow this, oIDE tells it.';
    case 'stopped':
    case 'error':
    case 'paused':
    case 'rate-limited':
      return 'The agent does not work now. If you allow this, oIDE tells it when it goes on.';
    default: {
      const ended = 'The agent has ended its turn and uses no running slot. If you allow this, oIDE tells it to carry on.';
      if (!request.unattended || request.outside) return ended;
      const who = request.startedBy.kind === 'autopilot' ? 'every Autopilot card' : 'every agent that starts on its own';
      return `${ended} To let ${who} do this, choose Always for ${request.project.name}.`;
    }
  }
}
