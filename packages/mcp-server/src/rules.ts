import { ASK_USER_QUESTION_TOOL, isSafeSuggestedSpecifier, isValidPermissionRule } from '@oide/protocol';

/** Human summaries and "Always" rule suggestions for permission prompts. */

export { splitClaudeMcpName, summarizeTool } from '@oide/protocol';

function str(input: unknown, key: string): string | undefined {
  if (input && typeof input === 'object' && key in input) {
    const v = (input as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

/**
 * Suggested rule for "Always in <project>", in Claude Code's permission rule syntax (Antigravity's tools
 * use the same `Tool(specifier)` form with their own names: `run_command(npm test)`).
 * Bash → `Bash(npm test)` (the exact command); WebFetch → `WebFetch(domain:host)`; others → the tool name.
 */
export function suggestRule(toolName: string, input: unknown): string | undefined {
  switch (toolName) {
    case 'Bash':
    case 'PowerShell':
    case 'run_command': {
      const cmd = str(input, toolName === 'run_command' ? 'CommandLine' : 'command')?.trim();
      // Never suggest a rule whose text carries rule syntax (`)`, `,`, `*`, `:`): it could widen into
      // several rules, e.g. `npm test) Bash(*`. No suggestion means "Always" is not offered for it.
      if (!cmd || !isSafeSuggestedSpecifier(cmd)) return undefined;
      const rule = `${toolName}(${cmd})`;
      return isValidPermissionRule(rule) ? rule : undefined;
    }
    case 'WebFetch': {
      const url = str(input, 'url');
      try {
        const host = url ? new URL(url).hostname : '';
        return host && /^[A-Za-z0-9.-]+$/.test(host) ? `WebFetch(domain:${host})` : undefined;
      } catch {
        return undefined;
      }
    }
    // oIDE asks before every agent it starts (ADR 0027): never offer "Always".
    case 'mcp__oide__agents_start':
    case 'mcp_oide_agents_start':
      return undefined;
    // Nor before each hand-over of a research (ADR 0056).
    case 'mcp__oide__research_handoff':
      return undefined;
    // A research agent's web_capture (ADR 0062) and web_read (ADR 0072) ask per page in Manual and Plan: never "Always".
    case 'mcp__oide__web_capture':
    case 'mcp__oide__web_read':
      return undefined;
    // A rule can only name the tool, so "Always" would allow every command on every server; for `ssh` in Bash it is that one command.
    case 'mcp__oide__vault_ssh':
    case 'mcp_oide_vault_ssh':
      return undefined;
    // Allowing ExitPlanMode approves one plan: never approve every future plan in advance.
    case 'ExitPlanMode':
      return undefined;
    // A question is answered, not allowed: an "Always" rule would answer every later one with nothing.
    case ASK_USER_QUESTION_TOOL:
      return undefined;
    default:
      return isValidPermissionRule(toolName) ? toolName : undefined;
  }
}
