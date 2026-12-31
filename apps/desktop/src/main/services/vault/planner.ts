import type { ArtifactContext, OideMcpServerOptions, VaultCall } from '@oide/mcp-server';
import { IpcError } from '../../ipc/router.js';

/** Main's answer to a Vault call that a planning agent's subagent made. */
export const PLANNER_SUBAGENT_NO_VAULT =
  "Subagents only read the project: a subagent of the planning agent cannot use the Vault. The user was not asked. Report what you need to the planning agent instead; it calls the Vault's tools itself.";

/** The same for a research agent: its subagents read web pages, and a page can hold text written to give an agent orders. */
export const RESEARCH_SUBAGENT_NO_VAULT =
  "A subagent of a research agent cannot use the Vault, and oIDE could not see that the research agent itself made this call. The user was not asked. Report what is missing to the research agent instead; it decides whether the user's question needs it and calls the Vault's tools itself.";

type VaultBackends = Required<Pick<OideMcpServerOptions, 'vault' | 'vaultRun' | 'vaultSsh'>>;

export interface PlannerVaultOptions {
  isPlanner: (agent: string) => boolean;
  /** `ToolUseOrigins.fromSubagent`: also true for a call that cannot be told apart from a subagent's. */
  fromSubagent: (agent: string, toolUseId: string | undefined) => Promise<boolean>;
  isResearch: (agent: string) => boolean;
  /** `ToolUseOrigins.originOf`. For a research agent only the lead's own call goes through, never one of unknown origin. */
  originOf: (agent: string, toolUseId: string | undefined) => Promise<'lead' | 'subagent' | 'unknown'>;
}

/**
 * The Vault's tools, but none of them for the subagents of a board's planning agent or of a research agent (wiki vault.md ›
 * Asking): these see all the tools of their session, and only read the project or web pages. Refused before anything is looked up, so no request is opened.
 */
export function noVaultForPlannerSubagents({ vault, vaultRun, vaultSsh }: VaultBackends, o: PlannerVaultOptions): VaultBackends {
  const check = async ({ agentId }: ArtifactContext, call?: VaultCall): Promise<void> => {
    if (o.isPlanner(agentId) && (await o.fromSubagent(agentId, call?.toolUseId))) throw new IpcError(PLANNER_SUBAGENT_NO_VAULT, 'subagent');
    if (o.isResearch(agentId) && (await o.originOf(agentId, call?.toolUseId)) !== 'lead') throw new IpcError(RESEARCH_SUBAGENT_NO_VAULT, 'subagent');
  };
  return {
    vault: {
      available: (c) => vault.available(c),
      list: async (c, call) => (await check(c, call), vault.list(c, call)),
      ask: async (c, input, signal, call) => (await check(c, call), vault.ask(c, input, signal, call)),
      fetch: async (c, input, signal, call) => (await check(c, call), vault.fetch(c, input, signal, call)),
    },
    vaultRun: { run: async (c, input, signal, call) => (await check(c, call), vaultRun.run(c, input, signal, call)) },
    vaultSsh: { available: (c) => vaultSsh.available(c), run: async (c, input, signal, call) => (await check(c, call), vaultSsh.run(c, input, signal, call)) },
  };
}
