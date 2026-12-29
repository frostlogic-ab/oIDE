import { DEFAULT_ACCOUNT, accountKeys, type AccountKey, type AccountUsage, type AccountsSettings, type AgentProvider, type CliInfo } from '@oide/protocol';

/** Why agents on a CLI cannot run now, as far as oIDE knows. Drawn by `components/CliNotReady.tsx`. */
export interface CliProblem {
  provider: AgentProvider;
  kind: 'missing' | 'signed-out';
  /** The extra Claude Code account that is signed out; none for the CLI's own sign-in. */
  account?: AccountKey;
}

/** What oIDE knows about Claude Code's sign-ins: `usage` carries the state of the extra accounts. */
export interface ClaudeAccounts {
  accounts?: AccountsSettings | undefined;
  usage: readonly AccountUsage[];
}

/**
 * The problem of one CLI. Only a known one counts: no answer from detection yet and a sign-in nobody confirmed are not
 * problems, so neither may stop a start.
 */
export function cliProblem(provider: AgentProvider, info: CliInfo | null): CliProblem | undefined {
  if (!info) return undefined;
  if (!info.found) return { provider, kind: 'missing' };
  return info.signedIn === 'no' ? { provider, kind: 'signed-out' } : undefined;
}

/**
 * The problem of a Claude Code start on `account`. An extra account has its own sign-in; `null` (a custom model) uses
 * none, so only a missing CLI stops it.
 */
export function claudeProblem(info: CliInfo | null, account: AccountKey | null, usage: readonly AccountUsage[]): CliProblem | undefined {
  const own = cliProblem('claude', info);
  if (!info || own?.kind === 'missing' || account === DEFAULT_ACCOUNT) return own;
  if (account === null) return undefined;
  return usage.find((u) => u.accountId === account)?.signedIn === 'no' ? { provider: 'claude', kind: 'signed-out', account } : undefined;
}

/** One CLI's store: its last answer, and whether one came. */
export interface Detection {
  info: CliInfo | null;
  detected: boolean;
}

/**
 * Set only when no CLI can run an agent: the quickest one to fix (a CLI that only needs a sign-in, Claude Code first),
 * else Claude Code's own. Waits until every CLI answered, so nothing flashes while oIDE starts.
 */
export function noCliProblem(claude: Detection, others: Record<Exclude<AgentProvider, 'claude'>, Detection>, { accounts, usage }: ClaudeAccounts): CliProblem | undefined {
  const keys = accounts ? accountKeys(accounts) : [DEFAULT_ACCOUNT];
  if (keys.some((key) => !claudeProblem(claude.info, key, usage))) return undefined;
  const problems = [cliProblem('claude', claude.info)];
  for (const provider of ['antigravity', 'codex'] as const) {
    const { info, detected } = others[provider];
    const problem = cliProblem(provider, info);
    if (!detected || (info && !problem)) return undefined;
    problems.push(problem);
  }
  return problems.find((p) => p?.kind === 'signed-out') ?? problems[0];
}
