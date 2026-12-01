/**
 * Permission rules for Antigravity agents (ADR 0030): agy's own (`run_command(npm test)`) and Claude Code's
 * (`Bash(rm:*)`, from Settings › Permissions and `.oide/permissions.json`), matched against agy's tool calls.
 */

/**
 * Claude Code's tools whose bare-name rule means agy tools (agy 1.5.20 names, recorded). As in Claude Code, an `Edit`
 * rule covers every tool that edits files, so it covers agy's `write_file` too.
 */
const CLAUDE_TOOL_TO_AGY: Readonly<Record<string, readonly string[]>> = {
  Read: ['read_file'],
  Write: ['write_file'],
  Edit: ['edit_file', 'write_file'],
  MultiEdit: ['edit_file', 'write_file'],
};

/** agy's own tools (recorded on 1.5.20); `mcp_<server>_<tool>` names are agy's too. */
const AGY_TOOLS: ReadonlySet<string> = new Set(['run_command', 'read_file', 'write_file', 'edit_file', 'update_steps', 'invoke_subagent']);

/**
 * A rule written in Claude Code's syntax, as agy would name it: `Bash(git push:*)` / `PowerShell(…)` →
 * `run_command(git push:*)`, `mcp__github__create_issue` → `mcp_github_create_issue`, `mcp__github` and
 * `mcp__github__*` → every `mcp_github_` tool, `Edit` → `edit_file` and `write_file`. Settings › Permissions and
 * `.oide/permissions.json` hold Claude Code rules (written before agy existed), so a deny or ask rule there must
 * keep protecting the project when the agent runs on agy. Undefined for a rule that is already agy's, or that has
 * no agy equivalent (see `agyIgnoredRules`).
 */
export function claudeRuleForAgy(rule: string): { rules: readonly string[] } | { toolPrefix: string } | undefined {
  const shell = /^(?:Bash|PowerShell)(\(.*\))?$/s.exec(rule);
  if (shell) return { rules: [`run_command${shell[1] ?? ''}`] };
  if (CLAUDE_TOOL_TO_AGY[rule]) return { rules: CLAUDE_TOOL_TO_AGY[rule] };
  if (!rule.startsWith('mcp__')) return undefined;
  const rest = rule.slice(5);
  const i = rest.indexOf('__', 1);
  if (i === -1) return rest ? { toolPrefix: `mcp_${rest}_` } : undefined;
  const server = rest.slice(0, i);
  const tool = rest.slice(i + 2);
  return !tool || tool === '*' ? { toolPrefix: `mcp_${server}_` } : { rules: [`mcp_${server}_${tool}`] };
}

/**
 * Rules oIDE cannot apply to agy's tools: a Claude Code tool with no agy equivalent (`WebFetch`, `Grep`), a file rule
 * with a path (`Read(./.env)`, `Edit(src/**)`: agy's file tools are matched by name only), or a name that is no tool.
 */
export function agyIgnoredRules(rules: readonly string[]): string[] {
  return rules.filter((raw) => {
    const rule = raw.trim();
    if (claudeRuleForAgy(rule)) return false;
    const tool = /^([^()]+)/.exec(rule)?.[1] ?? rule;
    return !(AGY_TOOLS.has(tool) || tool.startsWith('mcp_')) || (tool !== 'run_command' && hasPathSpec(rule));
  });
}

/**
 * True when a rule ends in a specifier other than nothing or `*` (`edit_file(src/x.ts)`, not `edit_file(*)`). String
 * scans, not regexes: rules come from project files, and the unanchored regexes they replace backtracked
 * polynomially on long runs of `(` or whitespace (CodeQL js/polynomial-redos).
 */
function hasPathSpec(rule: string): boolean {
  if (!rule.endsWith(')')) return false;
  const open = rule.lastIndexOf('(', rule.length - 2);
  if (open === -1) return false;
  const spec = rule.slice(open + 1, -1).trim();
  return spec !== '' && spec !== '*';
}

/** One rule, as agy names it: the rules it stands for, or a tool name prefix. */
function agyRuleForms(raw: string): { rules: readonly string[] } | { toolPrefix: string } {
  const rule = raw.trim();
  return claudeRuleForAgy(rule) ?? { rules: [rule] };
}

/**
 * True when one of `rules` covers an agy tool call: the bare tool name, its exact suggested rule
 * (`run_command(npm test)`), or a command prefix ending in `:*` (`run_command(git push:*)`). Rules in Claude
 * Code's syntax count as their agy equivalent (`claudeRuleForAgy`). Used for deny rules (see `agyAskRuleCovers`
 * for ask rules).
 */
export function agyRuleMatches(rules: readonly string[], toolName: string, input: unknown): boolean {
  const cmd = toolName === 'run_command' && input && typeof input === 'object' ? (input as { CommandLine?: unknown }).CommandLine : undefined;
  const command = typeof cmd === 'string' ? cmd.replace(/\s+/g, ' ').trim() : undefined;
  // Each part of a compound command is checked too (`cd app && git push`, `a & b`, `(b)`, `$(b)`), as the Claude Code CLI does.
  // Best effort, like Claude Code's own: `bash -c "…"` and similar wrappers are not looked into.
  const parts = command === undefined ? [] : [command, ...command.split(/&&?|\|\|?|;|\r?\n|\$\(|`|\(|\)/).map((p) => p.trim()).filter(Boolean)];
  for (const raw of rules) {
    const forms = agyRuleForms(raw);
    if ('toolPrefix' in forms) {
      if (toolName.startsWith(forms.toolPrefix)) return true;
      continue;
    }
    for (const rule of forms.rules) {
      if (rule === toolName) return true;
      const m = /^([^()]+)\((.*)\)$/s.exec(rule);
      if (!m || m[1] !== toolName) continue;
      const spec = m[2]!.trim();
      if (spec === '*' || spec === '') return true;
      if (command === undefined) continue;
      const prefix = spec.endsWith(':*') ? spec.slice(0, -2).trim() : undefined;
      if (parts.some((p) => (prefix !== undefined ? p === prefix || p.startsWith(`${prefix} `) : p === spec))) return true;
    }
  }
  return false;
}

/**
 * True when an "always ask" rule covers an agy tool call, so "Always" is never offered for it and it is never
 * answered without the user. Broad like Claude Code's `askRuleCovers`: a rule naming the tool covers every call of
 * it, except a `run_command(prefix:*)` rule, which covers only the commands with that prefix.
 */
export function agyAskRuleCovers(rule: string, toolName: string, input: unknown): boolean {
  const forms = agyRuleForms(rule);
  if ('toolPrefix' in forms) return toolName.startsWith(forms.toolPrefix);
  return forms.rules.some((r) => {
    const m = /^([^()]+)(?:\((.*)\))?$/s.exec(r);
    if (!m || m[1] !== toolName) return false;
    const spec = m[2]?.trim();
    if (toolName === 'run_command' && spec?.endsWith(':*') && input && typeof input === 'object' && typeof (input as { CommandLine?: unknown }).CommandLine === 'string') {
      return agyRuleMatches([r], toolName, input);
    }
    return true;
  });
}
