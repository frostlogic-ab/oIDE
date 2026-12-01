import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CODEX_DEFAULT_MODEL, type AgentSpec } from '@oide/protocol';
import { allowListEnv, artifactContract, cliCommand, LaunchError, oideContract, shellSplit, type ExtensionToolRef, type LaunchContext, type LaunchPlan } from '../args.js';
import { claudeOideTool, describeContext, textMessage, type OideToolName } from '../messages.js';
import type { AcpMcpServer } from '../ports.js';
import { askRuleCovers } from '../args.js';
import { codexIgnoredRules } from './rules.js';
import { codexMcpToolName, codexModeSettings, type CodexModeSettings } from './translate.js';

/**
 * buildCodexLaunch: AgentSpec + context → the user's own `codex app-server` command line, env and what to send in
 * `thread/start` (ADR 0040). Every flag and field here was checked against codex 0.172.0 (`codex app-server
 * --help`, `codex app-server generate-ts`, recordings in tools/codex-fixtures).
 */

/** What a Codex launch adds to the plan. The driver sends it over stdin; nothing is written to disk. */
export interface CodexLaunch {
  /** `thread/resume` this thread instead of `thread/start`. */
  resumeThreadId?: string;
  /** MCP servers, sent as `config` overrides of `thread/start` (`mcp_servers.<name>.url` …): oIDE's own first. */
  mcpServers: AcpMcpServer[];
  /** A Codex model slug; unset = Codex's default. */
  model?: string;
  /** Approval policy and sandbox for the agent's mode. */
  mode: CodexModeSettings;
  /** Edit automatically: oIDE answers Codex's file-change requests itself (Codex has no such mode of its own). */
  acceptEdits: boolean;
  /**
   * Plan: oIDE declines Codex's file-change requests itself. Codex's read-only sandbox does not stop a change the
   * client accepts (recorded: real-plan.jsonl, the file was written), so Plan cannot rely on the sandbox for edits.
   */
  planMode: boolean;
  /** The oIDE contract and system-prompt techniques, sent as `developerInstructions` (recorded on 0.172.0). */
  developerInstructions: string;
  /** Tools answered "allow" without a prompt: oIDE's own, extension tools marked read-only. */
  autoAllow: string[];
  /** Tools answered "deny" without a prompt: extension tools that are off for this agent. */
  autoDeny: string[];
  /** Deny rules of the project and of Settings › Permissions, checked before `autoAllow` (`codexRuleMatches`). */
  denyRules: string[];
  bypass: boolean;
}

/** oIDE's own tools as Codex names them: `mcp__oide__<tool>`, as the Claude Code CLI does. */
export const codexOideTool: OideToolName = claudeOideTool;

/** oIDE's own tools that never need a prompt (the same set the Claude Code CLI gets in --allowedTools). */
const OIDE_AUTO_ALLOW = ['submit_for_review', 'set_title', 'artifacts_list', 'artifacts_read', 'board_read', 'agents_list', 'agents_start'].map((t) => codexMcpToolName('oide', t));

/** The oIDE contract for a Codex agent: Claude Code's tool names (Codex names MCP tools the same way), no ToolSearch hint. */
export function codexContract(text: string): string {
  return text.replace(/ If the tool is deferred, load it with ToolSearch first\./g, '').replace(/ If a tool is deferred, load it with ToolSearch first\./g, '');
}

/**
 * `codex app-server` flags oIDE sets itself, or that would undo its control over the agent (SEC-27 for Codex):
 * the transport, a remote endpoint, sign-out, hook trust and the sandbox bypass.
 */
export const CODEX_RESERVED_FLAGS: ReadonlySet<string> = new Set([
  '--listen',
  '--stdio',
  '--remote',
  '--remote-auth-token-env',
  '--startup-sign-out',
  '--startup-client-info',
  '--cloud-skills-snapshot',
  '--code-mode-host',
  '--print-startup-config',
  '--analytics-default-enabled',
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '--ws-auth',
  '--ws-token-file',
  '--ws-token-sha256',
  '--ws-shared-secret-file',
  '--ws-issuer',
  '--ws-audience',
  '--ws-max-clock-skew-seconds',
]);

/**
 * `-c key=value` overrides users may pass: model tuning only. Any other key could set the approval policy, the
 * sandbox, MCP servers, hooks, a `notify` program or the shell's env, which oIDE decides per agent.
 */
const CODEX_CONFIG_KEYS: ReadonlySet<string> = new Set(['model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity', 'model_auto_compact_token_limit', 'hide_agent_reasoning', 'show_raw_agent_reasoning', 'web_search']);
/** Flags that take a separate value (`--enable <FEATURE>`). */
const CODEX_VALUE_FLAGS: ReadonlySet<string> = new Set(['--enable', '--disable', '-c', '--config']);

/** Settings › Codex › Extra flags: only flags, never oIDE's own; `-c` only for model tuning keys. */
export function filterCodexFlags(raw: string, warnings: string[]): string[] {
  let words: string[];
  try {
    words = shellSplit(raw);
  } catch (e) {
    warnings.push(`Ignored extra Codex flags: ${(e as Error).message}`);
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w.startsWith('-')) {
      warnings.push(`Ignored extra Codex argument ${w}: only flags can be added`);
      continue;
    }
    const eq = w.indexOf('=');
    const flag = (eq > 0 && w.startsWith('--') ? w.slice(0, eq) : w).toLowerCase();
    const takesValue = CODEX_VALUE_FLAGS.has(flag) && !(eq > 0 && w.startsWith('--'));
    const value = takesValue ? words[i + 1] : eq > 0 ? w.slice(eq + 1) : undefined;
    if (takesValue) i++;
    if (CODEX_RESERVED_FLAGS.has(flag) || [...CODEX_RESERVED_FLAGS].some((r) => flag.startsWith(`${r}=`))) {
      warnings.push(`Ignored extra Codex flag ${flag}: oIDE sets it itself`);
      // A reserved flag drops its value too (`--listen ws://…`).
      if (!takesValue && eq < 0 && words[i + 1] !== undefined && !words[i + 1]!.startsWith('-')) i++;
      continue;
    }
    if (flag === '-c' || flag === '--config') {
      const key = value?.split('=')[0]?.trim() ?? '';
      if (!value || !CODEX_CONFIG_KEYS.has(key)) {
        warnings.push(`Ignored extra Codex config ${key || '(empty)'}: only ${[...CODEX_CONFIG_KEYS].join(', ')} can be set`);
        continue;
      }
      out.push('-c', value);
      continue;
    }
    if (takesValue) {
      if (value === undefined || value.startsWith('-')) {
        warnings.push(`Ignored extra Codex flag ${flag}: it needs a value`);
        if (value !== undefined) i--;
        continue;
      }
      out.push(w, value);
      continue;
    }
    // `--enable=<feature>` / `--disable=<feature>` (the value in the same word), or `--strict-config`.
    if (flag !== '--strict-config' && !((flag === '--enable' || flag === '--disable') && value)) {
      warnings.push(`Ignored extra Codex flag ${flag}: oIDE passes only --enable, --disable, --strict-config and -c`);
      continue;
    }
    out.push(w);
  }
  return out;
}

/**
 * The workspace folder Codex reads its project layer from: `.codex/` (project `config.toml` with its MCP servers,
 * hooks and `notify` program, `rules/` that approve commands without asking). In an untrusted project an agent does
 * not start while the worktree has it (SEC-02 for Codex).
 */
export const CODEX_WORKSPACE_EXEC_FILES = ['.codex'] as const;

export function codexWorkspaceExecFiles(cwd: string): string[] {
  return CODEX_WORKSPACE_EXEC_FILES.filter((f) => existsSync(join(cwd, f)));
}

/**
 * OpenAI's documented ways to run Codex without the stored sign-in, and where Codex keeps its home. Passed through
 * when the user set them; never logged, never read by oIDE.
 */
export const CODEX_ENV_ALLOW_LIST: readonly string[] = ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY'];

/** MCP server names Codex can take as a `mcp_servers.<name>` key, and that cannot pass for oIDE's own server. */
export function codexServerNameOk(name: string): boolean {
  if (name === 'oide') return true;
  return /^[A-Za-z0-9_-]{1,64}$/.test(name) && !name.includes('__') && !/^oide[_-]/i.test(name);
}

export function buildCodexLaunch(spec: AgentSpec, ctx: LaunchContext & { acpServers?: AcpMcpServer[] }): LaunchPlan & { codex: CodexLaunch } {
  const warnings: string[] = [];
  const { cli, settings } = ctx;
  const cx = settings.codex;
  if (spec.customModel) throw new LaunchError('Codex agents cannot use a custom model.');
  if (spec.accountId) throw new LaunchError('Codex agents run on the Codex sign-in, not on a Claude Code account.');
  if (spec.strategy.kind !== 'single') throw new LaunchError('Codex agents use one model (no subagent or routed strategies).');
  // Codex applies file changes with its own tool; in Auto and Bypass it does not ask first (recorded on 0.172.0), so
  // oIDE could not keep it from changing the project's .oide/ or .claude/ files: it works in a worktree.
  if (spec.workIn === 'project-folder') throw new LaunchError('Codex agents work in a worktree, never in the project folder.');
  if (spec.reviewOf !== undefined) throw new LaunchError('Codex agents cannot review yet. Pick Claude Code or Antigravity as the reviewer.');
  const bypass = spec.mode === 'bypassPermissions';
  if (bypass && !cx.allowBypass) throw new LaunchError('Bypass mode is off in Settings › Codex › Allow Bypass permissions');
  if (ctx.trusted === false) {
    const found = codexWorkspaceExecFiles(ctx.cwd);
    if (found.length) throw new LaunchError(`This project is not trusted and contains ${found.join(' and ')}/, whose configuration, hooks and rules Codex would use on its own. Trust the project in Settings › Projects, or remove the folder.`);
  }

  const base = cliCommand(cli.path ?? 'codex');
  const args = [...base.args, 'app-server', ...filterCodexFlags(cx.extraFlags ?? '', warnings)];

  const picked = (ctx.techniques ?? []).filter((t) => spec.techniques.includes(t.id));
  const agentName = ctx.agentName ?? spec.title;
  const startAgents = ctx.startAgents ?? (settings.agents.agentsCanStartAgents !== false && !spec.startedBy && !spec.autopilot);
  const contract = spec.artifactId
    ? artifactContract({ agentName, agentId: ctx.agentId, cwd: ctx.cwd, artifactId: spec.artifactId, routed: false, startAgents, ...(ctx.resolveArtifact?.(spec.artifactId)?.kind ? { kind: ctx.resolveArtifact(spec.artifactId)!.kind! } : {}) })
    : oideContract({ agentName, agentId: ctx.agentId, cwd: ctx.cwd, ...(ctx.branch ? { branch: ctx.branch } : {}), ...(ctx.baseRef ? { baseRef: ctx.baseRef } : {}), routed: false, startAgents, ...(spec.autoTitle ? { autoTitle: true } : {}) });
  const developerInstructions = [codexContract(contract), ...picked.filter((t) => t.placement === 'system-prompt').map((t) => t.text.trim())].filter(Boolean).join('\n\n');

  const ext = ctx.extensionTools ?? [];
  const toolName = (t: ExtensionToolRef) => codexMcpToolName(t.server, t.tool);
  const askRules = [...ext.filter((t) => t.risk === 'ask').map(toolName), ...(ctx.projectRules?.ask ?? [])];
  const autoAllow = [...OIDE_AUTO_ALLOW, ...ext.filter((t) => t.enabled && t.risk === 'read').map(toolName)].filter((t) => !askRules.some((r) => askRuleCovers(r, t, {})));
  const autoDeny = ext.filter((t) => !t.enabled).map(toolName);
  const denyRules = [...(ctx.projectRules?.deny ?? []), ...settings.permissions.alwaysDenied];
  if ((denyRules.length || autoDeny.length) && (bypass || spec.mode === 'auto')) {
    warnings.push(`Codex runs some tool calls on its own in ${bypass ? 'Bypass' : 'Auto'} mode, without asking oIDE: deny rules and tools switched off apply only to the calls it asks about. Manual, Edit automatically and Plan have file changes and commands checked, except commands Codex considers safe (reading files, listing folders), which it runs without asking in every mode.`);
  } else if (denyRules.some((r) => /^\s*(?:Bash|PowerShell)\b/.test(r))) {
    // Recorded on 0.172.0 (real-tools.jsonl): in every mode Codex runs commands it knows to be safe (reading a file,
    // listing a folder) without asking, so a command deny rule never sees them.
    warnings.push('Codex runs commands it considers safe (reading files, listing folders) without asking oIDE, in every mode: command deny rules apply only to the commands it asks about.');
  }
  const ignored = codexIgnoredRules([...denyRules, ...(ctx.projectRules?.ask ?? [])]);
  if (ignored.length) warnings.push(`These permission rules do not apply to Codex agents (they name no Codex tool, or a file path, which Codex's file changes are not matched on): ${ignored.join(' | ')}`);

  const servers = (ctx.acpServers ?? []).filter((s) => {
    if (codexServerNameOk(s.name)) return true;
    warnings.push(`The MCP server ${s.name} is not passed to Codex: its name cannot be a Codex server name, or could pass for oIDE's own.`);
    return false;
  });

  // Env: the shared allow-list plus Codex's home and OpenAI's key variables, never logged. Anthropic variables are
  // never passed. `ctx.extraEnv` (this agent's oIDE MCP secret, header values, extension secrets) is not passed
  // either: Codex gets its servers over stdin with those values filled in.
  const env = allowListEnv(ctx.baseEnv ?? process.env);
  delete env.CLAUDE_CONFIG_DIR;
  const source = ctx.baseEnv ?? process.env;
  for (const k of CODEX_ENV_ALLOW_LIST) if (source[k] !== undefined) env[k] = source[k]!;
  env.OIDE_AGENT_ID = ctx.agentId;
  // SEC-01: Codex's own spawns never pick a program from the worktree.
  if ((ctx.platform ?? process.platform) === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';

  let firstMessage: LaunchPlan['firstMessage'] = null;
  if (!ctx.resume) {
    const parts = [spec.goal.trim(), ...picked.filter((t) => t.placement === 'first-message').map((t) => t.text.trim())];
    const context = describeContext(spec.context, ctx.resolveArtifact, codexOideTool);
    if (context) parts.push(context);
    firstMessage = textMessage(parts.filter(Boolean).join('\n\n'), ctx.firstAttachments ?? spec.attachments);
  }

  const model = spec.strategy.lead.model;
  return {
    command: base.command,
    args,
    env,
    firstMessage,
    appendSystemPrompt: developerInstructions,
    model,
    mode: spec.mode,
    askRules,
    warnings,
    codex: {
      ...(ctx.resume ? { resumeThreadId: ctx.sessionId } : {}),
      mcpServers: servers,
      ...(model && model !== CODEX_DEFAULT_MODEL ? { model } : {}),
      mode: codexModeSettings(spec.mode),
      acceptEdits: spec.mode === 'acceptEdits',
      planMode: spec.mode === 'plan',
      developerInstructions,
      autoAllow,
      autoDeny,
      denyRules,
      bypass,
    },
  };
}

/**
 * The `config` overrides of `thread/start` that give Codex its MCP servers (recorded on 0.172.0: dotted keys, the
 * secret header as `http_headers`). Values go over stdin; nothing is written to Codex's config file.
 */
export function codexMcpConfig(servers: readonly AcpMcpServer[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of servers) {
    const key = `mcp_servers.${s.name}`;
    if ('url' in s) {
      out[`${key}.url`] = s.url;
      if (s.headers.length) out[`${key}.http_headers`] = Object.fromEntries(s.headers.map((h) => [h.name, h.value]));
    } else {
      out[`${key}.command`] = s.command;
      out[`${key}.args`] = s.args;
      if (s.env.length) out[`${key}.env`] = Object.fromEntries(s.env.map((e) => [e.name, e.value]));
    }
  }
  return out;
}

export { CODEX_DEFAULT_MODEL };
