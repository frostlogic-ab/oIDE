/**
 * Permission rules for Codex agents (ADR 0040). oIDE shows Codex's calls with Claude Code's tool names (`Bash`,
 * `Edit`, `Write`, `mcp__<server>__<tool>`, see translate.ts), so the rules of Settings › Permissions and
 * `.oide/permissions.json` (written in Claude Code's syntax) apply as they are written.
 */

/** Codex's calls as oIDE names them: a command, a file change, an MCP tool, a web search. */
const SHELL = new Set(['Bash', 'PowerShell']);
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

/** The parts of a compound command (`cd app && git push`, `a; b`, `$(b)`), as the Claude Code CLI checks them. */
function commandParts(command: string): string[] {
  const c = command.replace(/\s+/g, ' ').trim();
  return [c, ...c.split(/&&?|\|\|?|;|\r?\n|\$\(|`|\(|\)/).map((p) => p.trim()).filter(Boolean)];
}

function parse(rule: string): { tool: string; spec: string | undefined } | undefined {
  const r = rule.trim();
  const m = /^([^()]+)(?:\((.*)\))?$/s.exec(r);
  if (!m) return undefined;
  return { tool: m[1]!.trim(), spec: m[2]?.trim() };
}

/** True when `rule` names the tool of this call (`Bash` and `PowerShell` both name a Codex command; `Edit` every file change). */
function sameTool(ruleTool: string, toolName: string): boolean {
  if (ruleTool === toolName) return true;
  if (SHELL.has(ruleTool) && SHELL.has(toolName)) return true;
  // As in Claude Code, an Edit rule covers every tool that edits files.
  if ((ruleTool === 'Edit' || ruleTool === 'MultiEdit') && FILE_TOOLS.has(toolName)) return true;
  // `mcp__github` and `mcp__github__*` cover every tool of that server.
  if (ruleTool.startsWith('mcp__')) {
    const rest = ruleTool.slice(5);
    const i = rest.indexOf('__', 1);
    if (i === -1) return toolName.startsWith(`${ruleTool}__`);
    if (rest.slice(i + 2) === '*') return toolName.startsWith(`mcp__${rest.slice(0, i)}__`);
  }
  return false;
}

/**
 * True when one of `rules` (deny rules) covers a Codex call: the tool's name (`Bash`, `mcp__github__create_issue`,
 * `mcp__github`), `Tool(*)`, an exact command (`Bash(npm test)`) or a command prefix (`Bash(git push:*)`), checked
 * on every part of a compound command. A file rule with a path (`Edit(src/**)`) is not matched (see
 * `codexIgnoredRules`): it is listed in a warning at launch instead.
 */
export function codexRuleMatches(rules: readonly string[], toolName: string, input: unknown): boolean {
  const raw = SHELL.has(toolName) && input && typeof input === 'object' ? (input as { command?: unknown }).command : undefined;
  const parts = typeof raw === 'string' ? commandParts(raw) : undefined;
  for (const rule of rules) {
    const r = parse(rule);
    if (!r || !sameTool(r.tool, toolName)) continue;
    if (r.spec === undefined || r.spec === '' || r.spec === '*') return true;
    if (!parts || !SHELL.has(r.tool)) continue;
    const prefix = r.spec.endsWith(':*') ? r.spec.slice(0, -2).trim() : undefined;
    if (parts.some((p) => (prefix !== undefined ? p === prefix || p.startsWith(`${prefix} `) : p === r.spec))) return true;
  }
  return false;
}

/**
 * Rules oIDE cannot apply to Codex's calls: a file rule with a path (`Read(./.env)`, `Edit(src/**)`: Codex's file
 * changes are matched by tool name only), or a Claude Code tool Codex has no counterpart for (`Grep`, `WebFetch`).
 */
export function codexIgnoredRules(rules: readonly string[]): string[] {
  const known = new Set(['Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'WebSearch']);
  return rules.filter((rule) => {
    const r = parse(rule);
    if (!r) return true;
    if (r.tool.startsWith('mcp__')) return false;
    if (!known.has(r.tool)) return true;
    return !SHELL.has(r.tool) && r.spec !== undefined && r.spec !== '' && r.spec !== '*';
  });
}
