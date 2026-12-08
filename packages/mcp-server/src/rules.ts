import { ASK_USER_QUESTION_TOOL, askedQuestions, isSafeSuggestedSpecifier, isValidPermissionRule } from '@oide/protocol';

/** Human summaries and "Always" rule suggestions for permission prompts. */

function str(input: unknown, key: string): string | undefined {
  if (input && typeof input === 'object' && key in input) {
    const v = (input as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

/** `artifact_capture`: "Capture the design", with its page and width when given. */
function designCaptureSummary(input: unknown): string {
  const page = str(input, 'page');
  const width = input && typeof input === 'object' ? (input as Record<string, unknown>).width : undefined;
  return oneLine(`Capture the design${page ? `: ${page}` : ''}${typeof width === 'number' ? ` at ${width}px` : ''}`);
}

function oneLine(s: string, n = 120): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/**
 * `mcp__<server>__<tool>` → its parts: the server is up to the first `__` after its first character (as the
 * regex `^mcp__(.+?)__(.+)$` it replaces, which backtracked polynomially on long `a__a…` names).
 */
export function splitClaudeMcpName(toolName: string): { server: string; tool: string } | undefined {
  if (!toolName.startsWith('mcp__')) return undefined;
  const rest = toolName.slice(5);
  const i = rest.indexOf('__', 1);
  if (i === -1 || i + 2 >= rest.length) return undefined;
  return { server: rest.slice(0, i), tool: rest.slice(i + 2) };
}

/** Short summary for the tile, e.g. "Run npm test", "Edit src/x.ts". */
export function summarizeTool(toolName: string, input: unknown): string {
  const path = str(input, 'file_path') ?? str(input, 'notebook_path') ?? str(input, 'path') ?? str(input, 'Path');
  switch (toolName) {
    // Antigravity (agy) tools, as recorded on agy 1.5.20 (ADR 0030).
    case 'run_command':
      return oneLine(`Run ${str(input, 'CommandLine') ?? 'a command'}`);
    case 'edit_file':
      return oneLine(`Edit ${path ?? 'a file'}`);
    case 'write_file':
      return oneLine(`Write ${path ?? 'a file'}`);
    case 'read_file':
      return oneLine(`Read ${path ?? 'a file'}`);
    case 'mcp_oide_submit_for_review':
      return 'Submit for review';
    case 'mcp_oide_set_title':
      return 'Set title';
    case 'mcp_oide_agents_start':
      return oneLine(`Start an agent: ${str(input, 'title') ?? str(input, 'goal') ?? 'new task'}`);
    case 'mcp_oide_agents_list':
      return 'List the agents it started';
    case 'mcp_oide_capture_page':
      return oneLine(`Capture ${str(input, 'url') ?? 'a local page'}`);
    case 'mcp_oide_artifact_capture':
      return designCaptureSummary(input);
    case 'Bash':
    case 'PowerShell':
      return oneLine(`Run ${str(input, 'command') ?? 'a command'}`);
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return oneLine(`Edit ${path ?? 'a file'}`);
    case 'Write':
      return oneLine(`Write ${path ?? 'a file'}`);
    case 'Read':
      return oneLine(`Read ${path ?? 'a file'}`);
    case 'WebFetch':
      return oneLine(`Fetch ${str(input, 'url') ?? 'a URL'}`);
    case 'WebSearch':
      return oneLine(`Search the web for ${str(input, 'query') ?? ''}`);
    case ASK_USER_QUESTION_TOOL: {
      const q = askedQuestions({ toolName, input })?.[0]?.question;
      return q ? oneLine(`Asks: ${q}`) : 'Asks you a question';
    }
    case 'mcp__oide__submit_for_review':
      return 'Submit for review';
    case 'mcp__oide__set_title':
      return 'Set title';
    case 'mcp__oide__agents_start':
      return oneLine(`Start an agent: ${str(input, 'title') ?? str(input, 'goal') ?? 'new task'}`);
    case 'mcp__oide__agents_list':
      return 'List the agents it started';
    case 'mcp__oide__capture_page':
      return oneLine(`Capture ${str(input, 'url') ?? 'a local page'}`);
    case 'mcp__oide__artifact_capture':
      return designCaptureSummary(input);
    case 'ExitPlanMode':
      return 'Approve its plan and start implementing';
    default: {
      const m = splitClaudeMcpName(toolName);
      if (m) return `Use ${m.tool} (${m.server})`;
      // agy: `mcp_<server>_<tool>` (server and tool names may hold `_`, so they are not split).
      if (toolName.startsWith('mcp_')) return `Use ${toolName.slice(4)} (MCP)`;
      return `Use ${toolName}`;
    }
  }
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
