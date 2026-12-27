import { z } from 'zod';
import { AgentProvider } from '../../agent.js';
import { OrchestratorAgentTool, OrchestratorConfirmationResult, OrchestratorConfirmFor, OrchestratorConfirmVia, OrchestratorPresentation, OrchestratorRealtimeProvider, OrchestratorRenewalReason, OrchestratorSource, OrchestratorVoiceMode } from '../../orchestrator.js';
import { CardsApproveTracked } from '../../orchestrator-approvals.js';
import { ContextBucket, CountBucket } from '../buckets.js';
import { def } from '../define.js';
import { UiOpenOutcome, UiOpenTargetValue } from '../../ui-open.js';
import { RealtimeFallbackReason } from '../../realtime-voice.js';

/**
 * The shape of an IPC command name (`agents.spawn`, `artifacts.exportVideo`): an identifier, never free text. Main
 * reports only a name it found in the `Commands` registry (a test checks every registered name fits this shape).
 */
export const CommandNameValue = z
  .string()
  .max(64)
  .regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/);

/** The orchestrator (ADR 0059): the agent the person talks to. Never transcript text, replies or command input. */
export const ORCHESTRATOR_EVENTS = {
  orchestrator_started: def({
    from: 'main',
    question:
      'Do people run oIDE by talking to the orchestrator, on which CLI, with local or cloud realtime voice, and do they let it drive the window or work in the background by default, and do they let it skip its approvals (Bypass all permissions)? Never the model, the transcript or the key.',
    props: z.object({ provider: AgentProvider, voice_mode: OrchestratorVoiceMode, presentation: OrchestratorPresentation, bypass_approvals: z.boolean().optional() }),
  }),
  orchestrator_words_returned: def({
    from: 'main',
    question:
      'How often do people stop the orchestrator while messages of theirs still wait, so that oIDE gives them back to the text box, and how many at once? One per stop that gave words back. Never the messages.',
    props: z.object({ count: CountBucket }),
  }),
  orchestrator_turned_on: def({
    from: 'main',
    question:
      'How often does a typed message turn the orchestrator on, instead of its switch in Settings (setting_changed, orchestrator.enabled)? One per time a message turned the switch on. Never the message.',
    props: z.object({}),
  }),
  orchestrator_turn: def({
    from: 'main',
    question:
      'Do people talk to the orchestrator or type to it, how many oIDE tool calls does one request take, and does the orchestrator stay free to talk (how often the person’s next request waited for a turn, and how often that turn ran past the nudge to hand off), and how full is its context by then? One per finished turn the person started. Never the request, the reply or the tools’ input.',
    props: z.object({ source: OrchestratorSource, tools: CountBucket, waited: z.boolean().optional(), nudged: z.boolean().optional(), context: ContextBucket.optional() }),
  }),
  orchestrator_notice_turn: def({
    from: 'main',
    question:
      'How many of the turns oIDE’s notices wake end with nothing to say (quiet) and how many tell the person something (told), how many oIDE tool calls do they take, and how full is the context they read again? One per finished turn a notice woke. Never the notice, the reply or the tools’ input.',
    props: z.object({ ended: z.enum(['quiet', 'told']), tools: CountBucket, context: ContextBucket.optional() }),
  }),
  orchestrator_session_renewed: def({
    from: 'main',
    question:
      'Does oIDE keep the orchestrator’s context small by itself: how often does it give it a fresh session, because its context was large, its cache cold or the person began another topic, how full was the context before, and how often is the renewal refused or does it fail? One per attempt. Never the handover note, a topic or an id.',
    props: z.object({ reason: OrchestratorRenewalReason, before: ContextBucket, ok: z.boolean() }),
  }),
  orchestrator_agent_changed: def({
    from: 'main',
    question:
      'Do people change the CLI, model or effort of an orchestrator they already talk to, how often does that need a new session (another CLI, or a model its session cannot switch to), and how often can the new one not be started? One per change that was applied or failed. Never the model.',
    props: z.object({ change: z.enum(['cli', 'model', 'effort']), provider: AgentProvider, new_session: z.boolean(), ok: z.boolean() }),
  }),
  orchestrator_invoke: def({
    from: 'main',
    question:
      'Which oIDE commands does the orchestrator run through oide_invoke, so the feature map and its guide cover what people ask for, and does it drive the window or work in the background for them? How often is a short answer not enough (full: the whole output was asked for)? One per call; the registered command name and these flags only, never its input or output.',
    props: z.object({ command: CommandNameValue, ok: z.boolean(), mode: OrchestratorPresentation.optional(), full: z.boolean().optional() }),
  }),
  orchestrator_drive: def({
    from: 'main',
    question:
      "When the orchestrator drives the window, how often do people take it over (pause: their own click, key or scroll), hand it back (Show me again) or stop the drive (Stop, Esc twice)? One per action; never where it drove or what it did.",
    props: z.object({ action: z.enum(['pause', 'resume', 'stop']) }),
  }),
  orchestrator_agent_tool: def({
    from: 'main',
    question:
      'Does the orchestrator start artifact agents, write to agents as the person and read them back, and do people have it follow work it did not start, for which kind of agent or a board, and how often is it refused (the conversation cap, an unknown or ended agent, too many followed)? One per call. Never the text, an id or a title.',
    props: z.object({ tool: OrchestratorAgentTool, outcome: z.enum(['ok', 'busy', 'refused']), target: z.enum(['artifact', 'branch', 'other', 'board']).optional() }),
  }),
  orchestrator_confirmation: def({
    from: 'main',
    question:
      "How do the orchestrator's approval countdowns end: allowed (the countdown ran out or Now), cancelled by the person, denied because no window or voice session could show them, or skipped because the person turned on Bypass all permissions (never counted as allowed)? And how often do people say yes or no in the native dialog of a command it ran (via: dialog, allowed or cancelled; one per dialog)? For permission prompts or risky commands. Never the prompt, the command or its input.",
    props: z.object({ outcome: OrchestratorConfirmationResult, for: OrchestratorConfirmFor, via: OrchestratorConfirmVia.optional() }),
  }),
  orchestrator_cards_approve: def({
    from: 'main',
    question:
      'Do people approve board cards by asking the orchestrator, how many at once, and what stops it: a card that changed since it was read, a cancelled or unseen countdown, a card that cannot be approved, or a turn the person did not start? One per cards_approve call that reaches main. Never an id or a title.',
    props: z.object({ outcome: CardsApproveTracked, cards: CountBucket }),
  }),
  orchestrator_ui_open: def({
    from: 'main',
    question:
      'Does the orchestrator show people what they ask to see (a screen, an artifact, a card, an agent, Settings or the Autopilot line), and how often is it refused (an unknown id) or finds no open window? One per ui_open call; the target kind and outcome only, never an id.',
    props: z.object({ target: UiOpenTargetValue, outcome: UiOpenOutcome }),
  }),
  orchestrator_notice: def({
    from: 'main',
    question:
      'How often does oIDE tell the orchestrator what happened (agents finished, failed or need the person, verdicts, merges, red CI), how many events ride in one notice, whether Needs you was in it, and did it reach a running turn, wait behind a prompt or wake an idle orchestrator? One per notice sent. Never an event, a title or a detail.',
    props: z.object({ events: CountBucket, needs_you: z.boolean(), delivery: z.enum(['now', 'held', 'woke']) }),
  }),
  orchestrator_plan: def({
    from: 'main',
    question:
      'Do people follow the plans the orchestrator proposes across conversations: how often it proposes, re-plans or records progress, how often a plan is resumed, switched or ended, how many steps plans have, and how many steps people do by hand outside the plan? One per change. Never the title, a step name, a note or an id.',
    props: z.object({ action: z.enum(['proposed', 'replanned', 'progress', 'resumed', 'switched', 'ended']), steps: CountBucket, by_hand: CountBucket }),
  }),
  orchestrator_panel: def({
    from: 'renderer',
    question:
      "Do people use the orchestrator's top bar button: open its panel, pin it as a sidebar, stop a turn from it, follow an action line or a plan step to what it touched, follow a failed line or the reason it stopped to where it is fixed, start it again after it stopped, hold it to talk, or scroll back to older messages (at most once per opening)? One per action; never the transcript, the request or what the line links to.",
    props: z.object({ action: z.enum(['open', 'pin', 'unpin', 'stop', 'link', 'fix-link', 'push-to-talk', 'plan-step', 'older', 'start-again']) }),
  }),
  orchestrator_thread: def({
    from: 'main',
    question:
      'Does the orchestrator look up earlier parts of its thread instead of asking the person again, how often does a search find something, and how often does it stop at its bound? One per call. Never the words, a line, a date or an id.',
    props: z.object({ tool: z.enum(['search', 'read']), lines: CountBucket, stopped_early: z.boolean() }),
  }),
  orchestrator_wish: def({
    from: 'main',
    question:
      'Do people ask the orchestrator to hold something from now on, how many such wishes do they have, do they take them back, and how often is one refused (over the limits, not found, not saved, or a turn the person did not start)? One per wish_keep call that reaches main. Never a wish or its id.',
    props: z.object({ outcome: z.enum(['kept', 'removed', 'full', 'not-found', 'not-asked', 'failed']), wishes: CountBucket }),
  }),
  orchestrator_voice_mode: def({
    from: 'main',
    question:
      'Do people talk to the orchestrator with local voice or a cloud realtime voice (OpenAI Realtime, Gemini Live)? Once per app run when a voice session opens, and again when the mode in use changes (a fallback counts as local). Never audio, a transcript or the key.',
    props: z.object({ mode: OrchestratorVoiceMode }),
  }),
  orchestrator_realtime_fallback: def({
    from: 'main',
    question:
      'How often does the cloud realtime voice give way to local voice, and why (no key, the key refused, the provider unreachable, the connection dropped), so the setup help covers it? One per fallback. Never audio, a transcript, an error text or the key.',
    props: z.object({ provider: OrchestratorRealtimeProvider, reason: RealtimeFallbackReason }),
  }),
} as const;
