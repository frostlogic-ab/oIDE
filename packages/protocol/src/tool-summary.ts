import { ASK_USER_QUESTION_TOOL, askedQuestions } from './agent.js';
import { RESEARCH_HANDOFF_TOOL, researchHandoffSummary, ResearchHandoffTo } from './research.js';

/**
 * The short human summary of a tool call ("Run npm test", "Edit src/x.ts"): what a permission prompt shows
 * (`PermissionRequest.summary`, built by the MCP server) and what an Auto-mode block names (`AgentSummary.autoBlocked`,
 * built by agent-core's parser). One function so both read the same.
 */

function str(input: unknown, key: string): string | undefined {
  if (input && typeof input === 'object' && key in input) {
    const v = (input as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

function list(input: unknown, key: string): unknown[] {
  const v = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
  return Array.isArray(v) ? v : [];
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

/** `vault_ssh`, as Claude Code names it and as Antigravity does. */
const VAULT_SSH = /^(?:mcp__oide__|mcp_oide_)vault_ssh$/;

/**
 * All of what a planning agent's `vault_ssh` runs: `user@host:port`, then the whole command from the next line on, with its
 * own line breaks. Undefined for another tool, and for a call without these fields, which oIDE refuses.
 */
export function serverCommandText(toolName: string, input: unknown): string | undefined {
  if (!VAULT_SSH.test(toolName)) return undefined;
  const [user, host, command] = [str(input, 'user'), str(input, 'host'), str(input, 'command')];
  if (user === undefined || host === undefined || command === undefined) return undefined;
  const port = (input as { port?: unknown }).port;
  // The host may have the port in it.
  const at = typeof port === 'number' ? `:${port}` : /:\d+$/.test(host) ? '' : ':22';
  return `${user}@${host}${at}\n${command}`;
}

/**
 * All of what a shell tool would run (Bash, PowerShell, agy's run_command, `vault_ssh`), as it is: every line, never cut.
 * `summarizeTool` is one line and cut, which can hide a second command. Undefined for every other tool.
 */
export function wholeCommand(toolName: string, input: unknown): string | undefined {
  switch (toolName) {
    case 'Bash':
    case 'PowerShell':
      return str(input, 'command') || undefined;
    case 'run_command':
      return str(input, 'CommandLine') || undefined;
    default:
      return serverCommandText(toolName, input);
  }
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
    case 'mcp_oide_vault_list':
    case 'mcp__oide__vault_list':
      return 'List the entries of the Vault';
    case 'mcp_oide_vault_ask':
    case 'mcp__oide__vault_ask':
      return oneLine(`Ask to use ${str(input, 'entry') ?? 'an entry'} from the Vault`);
    case 'mcp_oide_vault_fetch':
    case 'mcp__oide__vault_fetch':
      return oneLine(`${str(input, 'method') ?? 'GET'} ${str(input, 'url') ?? 'a web address'} with ${str(input, 'entry') ?? 'an entry'} from the Vault`);
    case 'mcp_oide_vault_run':
    case 'mcp__oide__vault_run':
      return oneLine(`Run ${[str(input, 'program') ?? 'a command', ...list(input, 'args')].join(' ')} with ${str(input, 'entry') ?? 'an entry'} from the Vault`);
    case 'mcp_oide_vault_ssh':
    case 'mcp__oide__vault_ssh': {
      const port = typeof (input as { port?: unknown } | undefined)?.port === 'number' ? `:${(input as { port: number }).port}` : '';
      return oneLine(`Run on ${str(input, 'user') ?? 'a user'}@${str(input, 'host') ?? 'a server'}${port}: ${str(input, 'command') ?? 'a command'}`);
    }
    case 'mcp_oide_capture_page':
      return oneLine(`Capture ${str(input, 'url') ?? 'a local page'}`);
    case 'mcp_oide_artifact_capture':
      return designCaptureSummary(input);
    case 'mcp_oide_web_capture':
      return oneLine(`Open ${str(input, 'url') ?? 'a web page'}`);
    // A research agent's subagent reads a public page word for word (web_read, ADR 0072): "Read https://example.com/docs".
    case 'mcp__oide__web_read':
    case 'mcp_oide_web_read':
      return oneLine(`Read ${str(input, 'url') ?? 'a web page'}`);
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
    // A research agent opens a public page (web_capture, ADR 0062): "Open https://example.com/pricing".
    case 'mcp__oide__web_capture':
      return oneLine(`Open ${str(input, 'url') ?? 'a web page'}`);
    case RESEARCH_HANDOFF_TOOL: {
      const to = ResearchHandoffTo.safeParse(str(input, 'to'));
      return to.success ? oneLine(researchHandoffSummary(to.data, str(input, 'title') ?? 'it')) : 'Hand the research over';
    }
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
