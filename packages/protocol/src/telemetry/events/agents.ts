import { z } from 'zod';
import { AgentProvider, ArchiveReason, BackgroundStopOutcome, Effort, PermissionMode, WorkIn } from '../../agent.js';
import { AgentSetupHow } from '../../settings.js';
import { CountBucket, SketchSurface, DurationBucket, TokenBucket } from '../buckets.js';
import { ModelFamilyValue, ToolCategory, BUILTIN_SLASH_COMMANDS } from '../values.js';
import { Ms, SmallCount, def } from '../define.js';

/** Agents: spawning, setup, runs, permissions, modes and models, prompts and attachments. */
export const AGENT_EVENTS = {
  agent_spawned: def({
    from: 'main',
    question:
      'Which models, efforts, permission modes and isolation do people pick, and do they use parallel attempts and attachments?',
    props: z.object({
      model: ModelFamilyValue,
      effort: z.union([Effort, z.literal('default')]),
      strategy: z.enum(['single', 'subagent-model', 'routed']),
      mode: PermissionMode,
      work_in: WorkIn,
      attempts: z.number().int().min(1).max(6),
      has_attachments: z.boolean(),
      has_context: z.boolean(),
      techniques: SmallCount,
      extensions: SmallCount,
      /** The title is a stand-in from the goal; the agent is asked to name the task (set_title). */
      auto_title: z.boolean().optional(),
      /** Runs on an extra Claude Code account, not the CLI's default config (ADR 0021). */
      other_account: z.boolean().optional(),
      /** The agent CLI it runs on (ADR 0030). Unset on events from versions before providers. */
      provider: AgentProvider.optional(),
    }),
  }),
  agent_started_by_agent: def({
    from: 'main',
    question:
      'Do agents start other agents (ADR 0027), from which kind of agent, in which mode, for a board card, and how often is it refused (and why) or declined by the user?',
    props: z.object({
      /** The kind of agent that asked: an artifact agent of a board, of another artifact, or a worktree/folder agent. */
      by: z.enum(['board', 'artifact', 'agent']),
      /**
       * `denied`: the user said no in oIDE's prompt; `abandoned`: the prompt went away unanswered (the
       * call was dropped, the agent removed, oIDE quit); the others are main's refusals.
       */
      outcome: z.enum(['started', 'denied', 'abandoned', 'off', 'nested', 'limit', 'refused']),
      mode: PermissionMode.optional(),
      /** The agent asked to link the new agent to a board card. */
      card: z.boolean(),
    }),
  }),
  agent_setup: def({
    from: 'main',
    question:
      "How long does a new agent's worktree setup take, how often does it fail, and how much do reused or prewarmed worktrees save? (Never the command, a path or its output.)",
    props: z.object({
      /** How long the setup command ran. */
      ms: DurationBucket,
      how: AgentSetupHow,
      outcome: z.enum(['ok', 'failed']),
    }),
  }),
  agent_titled: def({
    from: 'main',
    question: 'Do agents asked to name their task do so, and how soon after they start?',
    props: z.object({ after: DurationBucket }),
  }),
  agent_finished: def({
    from: 'main',
    question:
      'How do agent runs end, how long do they take, how fast is the first output, and how many subagents and tokens do they use?',
    props: z.object({
      outcome: z.enum(['ready-for-review', 'done', 'error', 'stopped']),
      duration: DurationBucket,
      duration_ms: Ms,
      first_output_ms: Ms.optional(),
      subagents: CountBucket,
      tokens: TokenBucket,
      turns: CountBucket.optional(),
      error_code: z.enum(['auth', 'model_not_found', 'api_error', 'spawn', 'protocol', 'other']).optional(),
    }),
  }),
  permission_answered: def({
    from: 'main',
    question:
      'Which kinds of tools ask for permission, how do people answer, and how long do agents wait? When a plan is approved, do people let the agent edit automatically or ask before each edit?',
    props: z.object({
      decision: z.enum(['allow', 'always', 'deny']),
      tool: ToolCategory,
      wait: DurationBucket,
      /** Only when a plan (ExitPlanMode) is approved: the mode the agent implements it in. */
      implement_in: z.enum(['acceptEdits', 'default']).optional(),
    }),
  }),
  permission_expired: def({
    from: 'main',
    question: 'How often does the CLI give up on a permission prompt before anyone answers it, for which kind of tool, and after how long? Never the tool’s input or the summary.',
    props: z.object({ tool: ToolCategory, wait: DurationBucket }),
  }),
  agent_auto_blocked: def({
    from: 'main',
    question:
      'How often does an agent end its turn because Auto mode blocked an action (so it needs the person), for artifact agents and worktree agents, on which CLI, and how many actions it left undone? Never the tool, its input or the summary.',
    props: z.object({
      /** An artifact agent (its Agent panel), not a worktree or folder agent. */
      artifact: z.boolean(),
      /** Blocks left undone since the person last wrote (`autoBlocked.count`). */
      count: CountBucket,
      cli: AgentProvider,
    }),
  }),
  needs_person_flagged: def({
    from: 'main',
    question: 'How often does submitted work touch paths that always need a person, and which kind of rule catches it (built-in, global, project, package.json scripts, package.json dependencies)? Never a path, a pattern or a name.',
    props: z.object({
      files: CountBucket,
      built_in: z.boolean(),
      global: z.boolean(),
      project: z.boolean(),
      /** package.json: a script a check reaches, a lifecycle script, or any script when the reach is unknown. */
      scripts: z.boolean(),
      /** package.json: a dependency or package-manager field. */
      dependencies: z.boolean(),
      unreadable: z.boolean(),
    }),
  }),
  agent_discarded: def({
    from: 'main',
    question: 'How often is agent work thrown away rather than merged?',
    props: z.object({ worktree_deleted: z.boolean() }),
  }),
  agent_archived: def({
    from: 'main',
    question: 'Why do agents leave the Wall: merged, discarded, completed, or archived by hand?',
    props: z.object({ reason: ArchiveReason }),
  }),
  agent_unarchived: def({
    from: 'main',
    question:
      "Do people bring archived agents back to the Wall, do they continue an artifact's earlier conversation from its Agent panel's History (`artifact`), and how often does Unarchive recreate a cleaned-up worktree from its kept branch (`worktree_recreated`)?",
    props: z.object({ artifact: z.boolean(), worktree_recreated: z.boolean() }),
  }),
  agent_deleted: def({
    from: 'main',
    question: 'Do people delete archived agents for good?',
    props: z.object({}),
  }),
  agent_mode_changed: def({
    from: 'main',
    question:
      'Do people change the permission mode of an agent after it started, and between which modes (Plan, then Manual after the plan is approved, then Auto or Bypass)?',
    props: z.object({ from: z.union([PermissionMode, z.literal('unknown')]), to: PermissionMode }),
  }),
  compact_requested: def({
    from: 'main',
    question: 'Do people compact context by hand (the context ring, /compact)?',
    props: z.object({}),
  }),
  slash_command_used: def({
    from: 'main',
    question: 'Which built-in CLI slash commands are used from the composer?',
    props: z.object({ command: z.enum([...BUILTIN_SLASH_COMMANDS, 'other']) }),
  }),
  plan_feedback_sent: def({
    from: 'main',
    question: "Do people comment on an agent's plan in the Details tab, and how many comments go at once?",
    props: z.object({ comments: CountBucket, has_note: z.boolean() }),
  }),
  attachments_sent: def({
    from: 'main',
    question: 'Do people attach images and files to prompts, and where?',
    props: z.object({
      where: z.enum(['spawn', 'message']),
      images: z.number().int().min(0).max(50),
      files: z.number().int().min(0).max(50),
    }),
  }),
  artifacts_attached: def({
    from: 'main',
    question:
      'Do people hand an agent several artifacts in one message, and how many? `message`: a message to a running agent; `artifact_start`: the first message of an artifact conversation (the Agent panel start composer).',
    props: z.object({ where: z.enum(['message', 'artifact_start']), count: CountBucket }),
  }),
  sketch_attached: def({
    from: 'renderer',
    question:
      'Do people draw what they mean (Sketch next to Attach) instead of describing it, where, how much do they draw, and do they go back to edit a sketch before sending?',
    props: z.object({ surface: SketchSurface, elements: CountBucket, edited: z.boolean() }),
  }),
  sketch_discarded: def({
    from: 'renderer',
    question: 'How often is a started sketch thrown away (Discard after Esc or Cancel), and where?',
    props: z.object({ surface: SketchSurface }),
  }),
  agent_model_changed: def({
    from: 'main',
    question: 'Do people switch the model or effort of a running agent, and to what?',
    props: z.object({ model: ModelFamilyValue, effort: z.union([Effort, z.literal('default')]), artifact_agent: z.boolean() }),
  }),
  agent_renamed: def({
    from: 'main',
    question: 'Do people rename agents after Spawn (or after the agent named itself), and do they rename archived ones?',
    props: z.object({ archived: z.boolean(), was_auto_title: z.boolean() }),
  }),
  agent_goal_edited: def({
    from: 'main',
    question: 'Do people correct the goal of a queued agent before it starts, and was its title still a stand-in from the goal?',
    props: z.object({ title_remade: z.boolean() }),
  }),
  agent_run_again: def({
    from: 'renderer',
    question: 'Do people start an agent again with the same goal, and from which state (archived, error, stopped)?',
    props: z.object({ from: z.enum(['archived', 'error', 'stopped', 'other']) }),
  }),
  auto_block_answered: def({
    from: 'renderer',
    question:
      'When Claude Code’s Auto mode blocks an action, do people let the agent try it again under a permission prompt (Retry and ask me) or dismiss the banner, and where (Focus or an artifact’s Agent panel)? Never the action, the tool or its input.',
    props: z.object({ action: z.enum(['retry', 'dismiss']), surface: z.enum(['focus', 'artifact_panel']) }),
  }),
  background_command_stopped: def({
    from: 'main',
    question:
      'Do people stop a command an agent left running (a watcher, a dev server) without stopping the agent, on which CLI, does the stop take, and how long had the command run? (Never the command or its output.)',
    props: z.object({
      cli: AgentProvider,
      /** `failed`: the CLI refused, or the command still ran a few seconds later; `already_ended`: it ended by itself first. */
      outcome: BackgroundStopOutcome,
      ran_for: DurationBucket,
    }),
  }),
} as const;
