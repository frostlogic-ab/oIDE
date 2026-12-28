import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AGY_DEFAULT_MODEL, type AgentSpec } from '@oide/protocol';
import { allowListEnv, artifactContract, artifactRefOpts, cliCommand, gateAwareTechniques, LaunchError, oideContract, ORCHESTRATOR_EVERYDAY_TOOLS, orchestratorPrompt, reviewerContract, shellSplit, sshAgentEnv, type ExtensionToolRef, type LaunchContext, type LaunchPlan } from '../args.js';
import { describeContext, textMessage, type OideToolName } from '../messages.js';
import type { AcpMcpServer } from '../ports.js';
import { agyAskRuleCovers, agyIgnoredRules } from './rules.js';
import { agyModeId } from './translate.js';

/**
 * buildAntigravityLaunch: AgentSpec + context → the user's own `agy acp` command line, env and what
 * to send in `session/new` (ADR 0030). Every flag and field here was checked against agy 1.5.20
 * (`agy acp --help`, recordings in tools/agy-fixtures).
 */

/** What an ACP launch adds to the plan. The driver sends it over stdin; nothing is written to disk. */
export interface AcpLaunch {
  /** `session/resume` this session (agy advertises `sessionCapabilities.resume`) instead of `session/new`. */
  resumeSessionId?: string;
  /** Servers for `session/new` / `session/resume`: oIDE's own first. */
  mcpServers: AcpMcpServer[];
  /** `session/set_model` after the session starts (an `agy models` slug); unset = agy's default. */
  modelId?: string;
  /** `session/set_mode` after the session starts; unset for Bypass (a launch flag) . */
  modeId?: string;
  /**
   * Modes to fall back to, in order, when agy does not offer `modeId` (its `modes.availableModes`): a
   * reviewer asks for Plan and falls back to Default, never to a mode that approves more on its own.
   */
  modeFallbacks?: string[];
  /**
   * What built-in extensions say, the oIDE contract and system-prompt techniques, sent as `_meta.antigravity.systemPrompt.append`
   * in `session/new` (agy advertises `_meta.antigravity.systemPrompt.append`; verified to apply).
   */
  systemPromptAppend: string;
  /** Tools answered "allow" without a prompt: oIDE's own read-only tools, extension tools marked read-only. */
  autoAllow: string[];
  /** Tools answered "deny" without a prompt: extension tools that are off for this agent. */
  autoDeny: string[];
  /**
   * Deny rules of the project and of Settings › Permissions, checked before `autoAllow` (`agyRuleMatches`: a tool
   * name, an exact rule, or a `run_command(prefix:*)`). agy asks only for what its mode does not approve by itself,
   * so in Auto and Bypass a call it does not ask about never reaches them: the launch warns about that.
   */
  denyRules?: string[];
  /** Launched with `--dangerously-skip-permissions`: no prompts at all; leaving Bypass needs a relaunch. */
  bypass: boolean;
}

/** Flags oIDE sets itself, or that would undo its control over the agent (SEC-27 for `agy acp`). */
export const AGY_RESERVED_FLAGS: ReadonlySet<string> = new Set([
  '--dangerously-skip-permissions',
  '--process-per-session',
  '--worker',
  '--stdio',
  '--login',
  '--add-dir',
  '--agent',
  '--app-data-dir',
  '--app_data_dir',
  '--gemini-dir',
  '--gemini_dir',
  '--cli_dir_name',
  '--ide-mcp-port',
  '--ide_mcp_port',
  '--cloud_code_endpoint',
  '--use_stubby_auth',
  '--override_user_agent_name',
  '--include-default-customizations',
  '--is_google3_workspace',
  '--is_google_internal',
]);

/** `agy acp` flags that take a value and that users may set (from `agy acp --help`, 1.5.20). */
const AGY_VALUE_FLAGS: ReadonlySet<string> = new Set(['--log-file', '--cli-log-file']);

/** Settings › Antigravity › Extra flags: only flags, never oIDE's own (a reserved flag drops its value too). */
export function filterAgyFlags(raw: string, warnings: string[]): string[] {
  let words: string[];
  try {
    words = shellSplit(raw);
  } catch (e) {
    warnings.push(`Ignored extra Antigravity flags: ${(e as Error).message}`);
    return [];
  }
  const out: string[] = [];
  // A word right after a kept flag is its value only for the flags of `agy acp --help` that take one
  // (`--log-file /tmp/agy.log`); any other value has to be written `--flag=value`.
  let valueMayFollow = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const flag = (w.includes('=') ? w.slice(0, w.indexOf('=')) : w).toLowerCase();
    const norm = flag.replace(/_/g, '-');
    if (!w.startsWith('-')) {
      if (valueMayFollow) {
        out.push(w);
        valueMayFollow = false;
        continue;
      }
      // A bare word would become a subcommand or a prompt: only flags (and their values) are passed.
      warnings.push(`Ignored extra Antigravity argument ${w}: only flags can be added`);
      continue;
    }
    valueMayFollow = false;
    if (AGY_RESERVED_FLAGS.has(flag) || AGY_RESERVED_FLAGS.has(norm) || [...AGY_RESERVED_FLAGS].some((r) => r.replace(/_/g, '-') === norm)) {
      warnings.push(`Ignored extra Antigravity flag ${w.includes('=') ? w.slice(0, w.indexOf('=')) : w}: oIDE sets it itself`);
      if (!w.includes('=') && words[i + 1] !== undefined && !words[i + 1]!.startsWith('-')) i++;
      continue;
    }
    out.push(w);
    valueMayFollow = !w.includes('=') && AGY_VALUE_FLAGS.has(norm);
  }
  return out;
}

/** oIDE's MCP tool names as agy names them: `mcp_<server>_<tool>` (recorded on agy 1.5.20). */
export function agyMcpToolName(server: string, tool: string): string {
  return `mcp_${server}_${tool}`;
}

/** oIDE's own tools as agy names them, for the text oIDE writes to an Antigravity agent (context chips, messages). */
export const agyOideTool: OideToolName = (tool) => agyMcpToolName('oide', tool);

/**
 * A reviewer on Antigravity (ADR 0034, cross-vendor review): oIDE's reviewer tools (with `propose_card`, a board
 * write only, amendment 2026-12-02) and agy's file reader run without a prompt; agy's write, edit and shell tools
 * are denied without one (names recorded on agy 1.5.20, real-tools.jsonl and real-review.jsonl). Anything else
 * that asks is denied by the supervisor.
 */
export const AGY_REVIEWER_ALLOW = [agyMcpToolName('oide', 'review_diff'), agyMcpToolName('oide', 'submit_verdict'), agyMcpToolName('oide', 'propose_card'), 'read_file'] as const;
export const AGY_REVIEWER_DENY = ['write_file', 'edit_file', 'run_command'] as const;

/** oIDE's own tools that never need a prompt (the same set the Claude Code CLI gets in --allowedTools). */
const OIDE_AUTO_ALLOW = ['submit_for_review', 'set_title', 'artifacts_list', 'artifacts_read', 'board_read', 'agents_list', 'agents_start', 'propose_card', 'artifact_capture', 'peers', 'message_agent', 'prompts_list', 'prompt_answer', 'cards_approve', 'oide_commands', 'oide_invoke', 'oide_guide', 'project_status', 'plan_update', 'plans_list', 'say', 'vault_list', 'vault_ask', 'vault_fetch', 'vault_run'].map((t) => agyMcpToolName('oide', t));

/**
 * The oIDE contract for an Antigravity agent: the Claude Code contract with agy's tool names
 * (`mcp_oide_submit_for_review`), without Claude Code's ToolSearch hint.
 */
export function agyContract(text: string): string {
  return text.replace(/mcp__oide__/g, 'mcp_oide_').replace(/ If the tool is deferred, load it with ToolSearch first\./g, '');
}

/** Files in a worktree that make `agy` run commands or load servers on its own (workspace hooks and MCP config). */
export const AGY_WORKSPACE_EXEC_FILES = [
  join('.agents', 'hooks.json'),
  join('.agents', 'mcp_config.json'),
  // Not seen being read by agy 1.5.20, but they are where agy and the Gemini CLI keep hooks, MCP servers and
  // settings: an untrusted repo that ships one is refused too rather than trusted on a guess.
  join('.agents', 'settings.json'),
  join('.gemini', 'settings.json'),
  join('.gemini', 'antigravity-cli', 'settings.json'),
] as const;

/** The files of AGY_WORKSPACE_EXEC_FILES that exist in this folder. */
export function agyWorkspaceExecFiles(cwd: string): string[] {
  return AGY_WORKSPACE_EXEC_FILES.filter((f) => existsSync(join(cwd, f)));
}

/** The same files as a person reads them: relative paths with forward slashes on every platform. */
const shown = (files: string[]) => files.map((f) => f.replace(/\\/g, '/')).join(' and ');

export function buildAntigravityLaunch(spec: AgentSpec, ctx: LaunchContext & { acpServers?: AcpMcpServer[] }): LaunchPlan & { acp: AcpLaunch } {
  const warnings: string[] = [];
  const { cli, settings } = ctx;
  const ag = settings.antigravity;
  if (spec.customModel) throw new LaunchError('Antigravity agents cannot use a custom model.');
  if (spec.accountId) throw new LaunchError('Antigravity agents run on the Antigravity sign-in, not on a Claude Code account.');
  if (spec.strategy.kind !== 'single') throw new LaunchError('Antigravity agents use one model (no subagent or routed strategies).');
  // agy edits files with its own tools and does not ask oIDE first (recorded on 1.5.20), so oIDE could
  // not keep it from changing the project's .oide/ or .claude/ files: it works in a worktree, where
  // every change is reviewed before it is merged.
  if (spec.workIn === 'project-folder') throw new LaunchError('Antigravity agents work in a worktree, never in the project folder.');
  // A reviewer (ADR 0034) runs in Plan (Default when agy has no Plan), never in a mode that approves on its own.
  // Its spec says `default`; agy then reports Plan, which the supervisor keeps in the spec for a relaunch.
  const reviewer = spec.reviewOf !== undefined;
  if (reviewer && spec.mode !== 'default' && spec.mode !== 'plan') throw new LaunchError('A reviewer agent runs in the manual permission mode only.');
  const bypass = spec.mode === 'bypassPermissions';
  if (bypass && !ag.allowBypass) throw new LaunchError('Bypass mode is off in Settings › Antigravity › Allow Bypass permissions');
  // SEC-02 for agy: it loads a workspace's .agents/hooks.json and .agents/mcp_config.json by itself and
  // has no flag to skip them, so an untrusted project that ships them cannot run Antigravity agents.
  // A reviewer never loads the repo's own configuration, in any project (ADR 0034, layer 6): the branch it reviews
  // may ship these files, and agy would run them in the reviewer's session.
  if (reviewer) {
    const found = agyWorkspaceExecFiles(ctx.cwd);
    if (found.length) throw new LaunchError(`The branch under review contains ${shown(found)}, which Antigravity would run on its own. An Antigravity agent cannot review it.`);
  }
  if (ctx.trusted === false) {
    const found = agyWorkspaceExecFiles(ctx.cwd);
    if (found.length) throw new LaunchError(`This project is not trusted and contains ${found.join(' and ')}, which Antigravity would run on its own. Trust the project in Settings › Projects, or remove the file.`);
  }

  const base = cliCommand(cli.path ?? 'agy');
  const args = [...base.args, 'acp'];
  if (bypass) args.push('--dangerously-skip-permissions');
  args.push(...filterAgyFlags(ag.extraFlags ?? '', warnings));

  // The contract and system-prompt techniques (agy's systemPrompt.append extension). A reviewer gets no techniques.
  const gateChecks = reviewer || spec.artifactId ? undefined : ctx.gateChecks;
  // The orchestrator (ADR 0059): its contract is the whole of its instructions, as a reviewer's.
  const picked = reviewer || spec.kind === 'orchestrator' ? [] : gateAwareTechniques((ctx.techniques ?? []).filter((t) => spec.techniques.includes(t.id)), gateChecks);
  const agentName = ctx.agentName ?? spec.title;
  const startAgents = ctx.startAgents ?? (settings.agents.agentsCanStartAgents !== false && !spec.startedBy && !spec.autopilot && !spec.schedule);
  const contract = reviewer
    ? reviewerContract({ agentName, agentId: ctx.agentId, cwd: ctx.cwd, ...(ctx.branch ? { branch: ctx.branch } : {}), builderId: spec.reviewOf!, cli: 'antigravity' })
    : spec.kind === 'orchestrator'
    ? orchestratorPrompt(settings, 'antigravity')
    : spec.artifactId
    ? artifactContract({ agentName, agentId: ctx.agentId, cwd: ctx.cwd, artifactId: spec.artifactId, routed: false, agentTool: false, startAgents, ...(ctx.capturePages ? { capturePages: true } : {}), ...artifactRefOpts(ctx, spec.artifactId) })
    : oideContract({ agentName, agentId: ctx.agentId, cwd: ctx.cwd, ...(ctx.branch ? { branch: ctx.branch } : {}), ...(ctx.baseRef ? { baseRef: ctx.baseRef } : {}), routed: false, startAgents, ...(spec.autoTitle ? { autoTitle: true } : {}), ...(ctx.capturePages ? { capturePages: true } : {}), ...(ctx.linkedDesigns?.length ? { linkedDesigns: ctx.linkedDesigns } : {}), ...(gateChecks?.length ? { gateChecks } : {}), ...(ctx.prDraft === false ? { prDraft: false } : {}), ...(ctx.conventionalCommits ? { conventionalCommits: true } : {}) });
  // What built-in extensions say about their MCP servers (a reviewer and the orchestrator get no extension server); first, as in args.ts.
  const extText = reviewer || spec.kind === 'orchestrator' ? [] : (ctx.extensionInstructions ?? []).map((i) => i.text);
  const systemPromptAppend = [...extText, agyContract(contract), ...picked.filter((t) => t.placement === 'system-prompt').map((t) => t.text.trim())].filter(Boolean).join('\n\n');

  // Tools answered without a prompt. Project and Settings "Always" rules are matched by the supervisor.
  const ext = reviewer ? [] : (ctx.extensionTools ?? []);
  const toolName = (t: ExtensionToolRef) => agyMcpToolName(t.server, t.tool);
  const askRules = [...ext.filter((t) => t.risk === 'ask').map(toolName), ...(ctx.projectRules?.ask ?? [])];
  // A tool marked "asks first" (or a project ask rule naming it, in agy's or Claude Code's syntax) is never answered for the user.
  // A reviewer: only its own allow list, whatever the project's rules say (no project allow or ask rule applies to it).
  const everyday = spec.kind === 'orchestrator' ? ORCHESTRATOR_EVERYDAY_TOOLS.map((t) => agyMcpToolName('oide', t)) : [];
  const autoAllow = reviewer ? [...AGY_REVIEWER_ALLOW] : [...OIDE_AUTO_ALLOW, ...everyday, ...ext.filter((t) => t.enabled && t.risk === 'read').map(toolName)].filter((t) => !askRules.some((r) => agyAskRuleCovers(r, t, {})));
  const autoDeny = reviewer ? [...AGY_REVIEWER_DENY] : ext.filter((t) => !t.enabled).map(toolName);
  const denyRules = [...(ctx.projectRules?.deny ?? []), ...settings.permissions.alwaysDenied];
  if ((denyRules.length || autoDeny.length) && (bypass || spec.mode === 'auto')) {
    warnings.push(`Antigravity approves some tool calls on its own in ${bypass ? 'Bypass' : 'Auto'} mode, without asking oIDE: deny rules and tools switched off apply only to the calls it asks about. Use Manual, Edit automatically or Plan to have every command checked.`);
  }
  // Claude Code rules count as their agy equivalent (rules.ts). These have none, so the user is told they do not apply.
  const ignored = agyIgnoredRules([...denyRules, ...(ctx.projectRules?.ask ?? [])]);
  if (ignored.length) {
    warnings.push(`These permission rules do not apply to Antigravity agents (they name no Antigravity tool, or a file path, which agy's file tools are not matched on): ${ignored.join(' | ')}`);
  }

  // Env: the shared allow-list plus Google's own sign-in alternatives (API key, ADC), never logged.
  // CLAUDE_CONFIG_DIR and Anthropic variables are never passed to agy. `ctx.extraEnv` (this agent's oIDE MCP
  // secret, header values, extension secrets) is not passed either: the Claude Code CLI needs it to expand its
  // mcp.json placeholders, but agy gets its servers over stdin with those values already filled in
  // (`acpServers`), so putting them in its env would only hand them to every command agy runs.
  const env = allowListEnv(ctx.baseEnv ?? process.env);
  delete env.CLAUDE_CONFIG_DIR;
  const source = ctx.baseEnv ?? process.env;
  for (const k of AGY_ENV_ALLOW_LIST) if (source[k] !== undefined) env[k] = source[k]!;
  Object.assign(env, sshAgentEnv(spec, ctx));
  env.OIDE_AGENT_ID = ctx.agentId;
  // SEC-01: agy's own spawns never pick a program from the worktree.
  if ((ctx.platform ?? process.platform) === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';

  // First prompt: goal, then first-message techniques, then context chips (none on resume).
  let firstMessage: LaunchPlan['firstMessage'] = null;
  if (!ctx.resume && !ctx.renewed) {
    const parts = [spec.goal.trim(), ...picked.filter((t) => t.placement === 'first-message').map((t) => t.text.trim())];
    const context = describeContext(spec.context, ctx.resolveArtifact, agyOideTool);
    if (context) parts.push(context);
    firstMessage = textMessage(parts.filter(Boolean).join('\n\n'), ctx.firstAttachments ?? spec.attachments);
  }

  const model = spec.strategy.lead.model;
  const modeId = bypass ? undefined : reviewer ? agyModeId('plan') : agyModeId(spec.mode);
  return {
    command: base.command,
    args,
    env,
    firstMessage,
    appendSystemPrompt: systemPromptAppend,
    model,
    mode: bypass ? 'bypassPermissions' : (modeId ?? 'default'),
    askRules,
    warnings,
    acp: {
      ...(ctx.resume ? { resumeSessionId: ctx.sessionId } : {}),
      mcpServers: ctx.acpServers ?? [],
      // `default` is oIDE's stand-in for "agy's own default model".
      ...(model && model !== AGY_DEFAULT_MODEL ? { modelId: model } : {}),
      ...(modeId ? { modeId } : {}),
      ...(reviewer ? { modeFallbacks: [agyModeId('default')!] } : {}),
      systemPromptAppend,
      autoAllow,
      autoDeny,
      denyRules,
      bypass,
    },
  };
}

export { AGY_DEFAULT_MODEL };

/**
 * Google's documented ways to run agy without the keyring sign-in (agy docs: install, ACP auth
 * methods `gemini-api-key` and `agent-platform`). Passed through when the user set them; never logged.
 */
export const AGY_ENV_ALLOW_LIST: readonly string[] = ['GEMINI_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_ADC_AUTH'];
