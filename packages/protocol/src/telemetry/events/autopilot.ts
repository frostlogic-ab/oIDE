import { z } from 'zod';
import { AgentProvider } from '../../agent.js';
import { AUTOPILOT_HOLD_REASONS, AUTOPILOT_PERSON_WAITS, DispatchWaitReason } from '../../autopilot.js';
import { LINE_NODES, LINE_SETTING_KEYS, LINE_SETTING_PARTS } from '../../autopilot-line.js';
import { AUTOPILOT_PICKS, AUTOPILOT_POOL_BUCKETS } from '../../autopilot-pool.js';
import { LINE_RUN_OUTCOMES } from '../../autopilot-runs.js';
import { CountBucket, DurationBucket } from '../buckets.js';
import { AgentMessageRefusal } from '../values.js';
import { def } from '../define.js';

/** Autopilot, main CI, schedules, review gates and agent-to-agent coordination. */
export const AUTOPILOT_EVENTS = {
  main_ci_watch: def({
    from: 'main',
    question:
      "Main stays green (autopilot.md): how often does the latest CI run on a project's default branch turn red (oIDE adds a card) and green again? Sent once per change, per workflow.",
    props: z.object({ outcome: z.enum(['red', 'green']) }),
  }),
  autopilot_toggled: def({
    from: 'main',
    question: 'Do people switch Autopilot (ADR 0039) on for their boards, and do they switch it off again?',
    props: z.object({ enabled: z.boolean() }),
  }),
  autopilot_start: def({
    from: 'main',
    question:
      'Does Autopilot (ADR 0039) start agents for approved cards, and when it holds back, which line of the governor holds it (a full slot, a rate limit, the usage ceiling, the daily cap, the review limit, Pause, nothing approved)? A hold is sent once per change of reason per board. How often does a start pass over cards of the same priority that name files running work touches (`reordered`, started only)? Do people let Autopilot pick from a pool of CLIs and accounts (`pick`), how big is it (`pool`: 1, 2, 3+), and how often does the whole pool hold? How long did a started card wait since its approval (`waited`), and on what for most of that time (`waited_most`: a hold, a blocker, triage sending it back, Autopilot off, oIDE closed)? Never which accounts or cards.',
    props: z.object({
      outcome: z.enum(['started', 'held']),
      reason: z.enum(AUTOPILOT_HOLD_REASONS).optional(),
      reordered: z.boolean().optional(),
      pick: z.enum(AUTOPILOT_PICKS).optional(),
      pool: z.enum(AUTOPILOT_POOL_BUCKETS).optional(),
      /** Started only: approval → start, and the reason that took the most of it (unset for a card that did not wait). */
      waited: DurationBucket.optional(),
      waited_most: DispatchWaitReason.optional(),
    }),
  }),
  autopilot_long_wait: def({
    from: 'main',
    question:
      'Do approved cards wait more than 4 hours for Autopilot (autopilot.md › Cards that wait too long), how many, on what do most of them wait (a hold, a blocker nobody works on, triage sending them back, Autopilot off for the board), and is it while oIDE runs or right after a start? Sent with the warning: once per board and reason, again only after the board had no long wait or oIDE restarted. Never a card, its title or the board.',
    props: z.object({ reason: DispatchWaitReason, cards: CountBucket, when: z.enum(['running', 'start']) }),
  }),
  autopilot_triage: def({
    from: 'main',
    question:
      'Autopilot triage before dispatch (ADR 0057, autopilot.md › Triage before dispatch): how often does Autopilot start a triage conversation for approved cards or send a live one the next round, how many cards does triage find ready or send back to the person (needs_person), and how often does a triage start or round fail (busy, an error, no verdict) and wait to be tried again? Does a triage conversation start with a pool of accounts to pick from (`pick`, `pool`: 1, 2, 3+; started only, as `autopilot_start` has them)? Sent per start, round, round outcome and failure; never card ids, titles, notes or which account.',
    props: z.object({
      outcome: z.enum(['started', 'round', 'ready', 'needs_person', 'failed']),
      cards: CountBucket,
      pick: z.enum(AUTOPILOT_PICKS).optional(),
      pool: z.enum(AUTOPILOT_POOL_BUCKETS).optional(),
    }),
  }),
  autopilot_main_hold: def({
    from: 'main',
    question:
      'Autopilot holding while main fails a check (autopilot.md): how does a hold end (the checks pass on the same tip, main moved, the check list changed) and do people use Check main again, with what answer? Sent when a hold starts, when it ends, and per Check main again; never the project, the check or the commit.',
    props: z.object({
      kind: z.enum(['started', 'ended', 'check_again']),
      outcome: z.enum(['passing', 'tip_moved', 'list_changed', 'failing', 'unknown', 'none']).optional(),
    }),
  }),
  main_fix: def({
    from: 'main',
    question:
      'Main fails: does Autopilot fix main on its own (autopilot.md › Fix main on its own)? How often does oIDE start a fixer agent, does its fix land, does it fail (the gate gave up, its budget ran out, it errored or was discarded), or does it wait for a person to land it? And which red signal brought it (a declared check failing on main, red CI on main, or both on the same commit): does fixing red CI work as well? Sent once per step of a fixer; never the project, the check, the workflow, the commit or the agent.',
    props: z.object({ outcome: z.enum(['started', 'landed', 'failed', 'waiting_person']), source: z.enum(['checks', 'ci', 'both']) }),
  }),
  autopilot_budget_hit: def({
    from: 'main',
    question:
      'How often does an unattended card (Autopilot, a schedule, or by hand with the option on) go over its budget per card (autopilot.md › Budget per card), and is it the token cap or the working time that stops it? One event per hit; never the card, its tokens or its time.',
    props: z.object({ kind: z.enum(['tokens', 'time']) }),
  }),
  autopilot_readiness_opened: def({
    from: 'renderer',
    question:
      'Do people open Autopilot readiness (autopilot.md › Setup), from where (the header link, the switch when a station is missing, Columns and properties, the board menu, the switch on the Autopilot screen, the orchestrator), and how many of its eleven stations are ready when they do?',
    props: z.object({ from: z.enum(['header', 'switch', 'board_settings', 'menu', 'autopilot_screen', 'orchestrator']), ready: z.number().int().min(0).max(11) }),
  }),
  autopilot_readiness_action: def({
    from: 'renderer',
    question: 'Which station of Autopilot readiness do people fix from the panel (its action: trust, roles, a card, checks, the gate, human paths, landing, merge, main CI, the accounts Autopilot uses, limits), and do they go on to the project\'s setup list instead?',
    props: z.object({ station: z.enum(['project', 'board', 'cards', 'checks', 'gate', 'human-paths', 'landing', 'merge', 'main-ci', 'accounts', 'limits', 'project-setup']) }),
  }),
  autopilot_hold_action: def({
    from: 'renderer',
    question:
      "Do people use the action beside a board's Autopilot line (autopilot.md › UI: Resume, Change the limit, Sign in, Trust, Check main again), and for which hold? Sent per click; never the board, the project, a limit's value or which CLI or account.",
    props: z.object({ reason: z.enum(AUTOPILOT_HOLD_REASONS) }),
  }),
  autopilot_waiting_list: def({
    from: 'renderer',
    question:
      'When the review limit holds Autopilot, do people open the list of agents that wait for them (autopilot.md › UI: Show them), and which kind of wait do they go to from it (`wait`, with `open_agent` only)? Never which agent, its title, project or board, nor how many wait.',
    props: z.object({ action: z.enum(['opened', 'open_agent']), wait: z.enum(AUTOPILOT_PERSON_WAITS).optional() }),
  }),
  autopilot_run_opened: def({
    from: 'renderer',
    question:
      "Do people trace a past run through the line (the Autopilot screen's Runs tab, screen-autopilot.md › Runs), and which runs do they open: how did they end (merged, discarded, archived, still open) and how many send-backs did they take? Never the run's card, agent, title or id.",
    props: z.object({ outcome: z.enum(LINE_RUN_OUTCOMES), rounds: CountBucket }),
  }),
  autopilot_line_setting_changed: def({
    from: 'renderer',
    question:
      "Do people change the line where they see it (screen-autopilot.md › Changing the line): from which part of the Autopilot screen's inspector (a stage, or the send-back edges) and which setting? Sent once per saved change; never the value, the project, the board or a technique.",
    props: z.object({ node: z.enum(LINE_SETTING_PARTS), setting: z.enum(LINE_SETTING_KEYS) }),
  }),
  autopilot_line_compared: def({
    from: 'renderer',
    question:
      "Do people check whether a settings change helped (screen-autopilot.md › Before and after): which stage of the line the compared change shapes, and were there enough runs on both sides to compare? Once per change compared; never the setting, its values, the project or when it changed.",
    props: z.object({ stage: z.enum(LINE_NODES), enough: z.boolean() }),
  }),
  pool_saved: def({
    from: 'main',
    question:
      "Do people with several sign-ins choose how Autopilot spreads its starts (autopilot.md › Account pool: Spawn's default, round robin or least usage), and over how many CLIs and accounts? Sent when the pool or the strategy is saved (the readiness panel's Accounts station or Settings › Agents › Autopilot); never which CLIs or accounts, nor their labels or ids.",
    props: z.object({ pick: z.enum(['spawn_default', 'round_robin', 'least_usage']), size: CountBucket }),
  }),
  schedule_saved: def({
    from: 'main',
    question: 'Do people save schedules (ADR 0039, Schedules), and which kind of time rule do they use: daily, chosen weekdays or every N hours? Never the goal, the project or the times.',
    props: z.object({ rule: z.enum(['daily', 'weekdays', 'hours']) }),
  }),
  schedule_run: def({
    from: 'main',
    question:
      'When a schedule comes due, does its agent start, or is the run skipped because oIDE was closed or asleep (missed), the previous run was still on the Wall (live), the governor held it for 30 minutes (limits), or the start was refused (failed)?',
    props: z.object({ outcome: z.enum(['started', 'skipped_missed', 'skipped_live', 'skipped_limits', 'failed']), manual: z.boolean() }),
  }),
  verification_gate: def({
    from: 'main',
    question:
      'Does the verification gate (ADR 0036) get agents to Verified on their own: how often does it end verified, failed or cancelled, after how many send-backs, what did the checks and the reviewer say, and how often did declared checks not run at all (checks_missing)?',
    props: z.object({
      outcome: z.enum(['verified', 'failed', 'cancelled', 'needs_person', 'base_failing', 'checks_missing']),
      rounds: CountBucket,
      checks: z.enum(['none', 'passed', 'failed']),
      reviewer: z.enum(['off', 'pass', 'fail', 'no_verdict']),
      /**
       * What started the gate: a submit, a change to Verified work, a restart during its checks, or main
       * moving after a gate that failed for reasons not of the branch's making (`main_moved`), or a person's
       * "Run their checks again" on work held because several agents failed the same tests (`line_rerun`).
       */
      trigger: z.enum(['submit', 'changed', 'restart', 'main_moved', 'line_rerun']).optional(),
      /** Only main was merged in cleanly: the checks ran again and the reviewer's earlier pass was kept. */
      review_kept: z.boolean().optional(),
      /** A check that failed on the branch failed on its base (main) too, in the gate's last pass. */
      base_failing: z.boolean().optional(),
      /** Verified, and the only change since it was last Verified is main merged in (its card got one line, no notice). */
      merge_only: z.boolean().optional(),
      /** `checks_missing` only: why the declared checks did not run (a changed list not accepted, an unreadable file...). */
      missing: z.enum(['not_accepted', 'unreadable', 'off', 'not_run']).optional(),
    }),
  }),
  review_agent_run: def({
    from: 'main',
    question:
      'Do independent reviewer agents (ADR 0034) end with a verdict: how often do reviews pass, fail, end without a verdict, get cancelled or fail to run, what starts them, how many findings do they report, how many acceptance criteria do they judge and find unmet, how often does the other vendor’s CLI review (cross-vendor review), how often does it fall back to the builder’s own CLI, how often does a merge of main with resolved conflicts get a resolution review instead of a full one, and how often does a gate review after a send-back start from the earlier findings (a follow-up review)? With the opt-in “Review while the checks wait”, how many reviews start before the checks finish, and how many of those are cancelled?',
    props: z.object({
      trigger: z.enum(['manual', 'gate']),
      outcome: z.enum(['pass', 'fail', 'no_verdict', 'cancelled', 'error']),
      findings: CountBucket,
      /** Acceptance criteria the review had (never their text). */
      criteria: CountBucket,
      /** Criteria the reviewer found unmet (0 without a verdict). */
      unmet: CountBucket,
      /** The reviewer ran on the builder's own CLI (`same`) or on another vendor's (`cross`). */
      reviewer: z.enum(['same', 'cross']),
      /** The CLI the reviewer ran on (unset when it could not be chosen). */
      provider: AgentProvider.optional(),
      /** Settings asked for another CLI than the one that reviewed (it was not found, signed out or out of quota). */
      fallback: z.boolean(),
      /** Screenshots of the running app the reviewer was shown (ADR 0041; never an image, caption or URL). */
      evidence: CountBucket.optional(),
      /**
       * The whole change (`full`), only how a merge of main with conflicts was resolved (`resolution`, ADR 0036), or a gate
       * review after a send-back shown the earlier findings and the diff since (`follow_up`, ADR 0034 amendment 2026-12-14).
       */
      scope: z.enum(['full', 'resolution', 'follow_up']).optional(),
      /** It started while the gate's checks on the same work still waited or ran in a batch (`reviewWhileChecking`). */
      parallel: z.boolean(),
    }),
  }),
  reviewer_design_verdict: def({
    from: 'main',
    question:
      "When the reviewed work's card links a design, does the independent reviewer find the built screens match it (matches, minor differences, a mismatch that sends the work back), or could it not check them (no screenshots, or the design did not render)? Never the design, a screenshot or a finding.",
    props: z.object({ result: z.enum(['matches', 'minor', 'mismatch', 'not_checked']) }),
  }),
  page_captured: def({
    from: 'main',
    question:
      "Do agents capture screenshots of the pages they build (capture_page, ADR 0041), do design agents look at their own designs (artifact_capture), do research agents open public pages (web_capture, ADR 0062), and how often is a capture refused (not loopback, not a public https page, a web page asked for by the research agent itself instead of its subagent, a redirect to another site, not a page of the agent's design, the per-turn limit), timed out or failed? Never a URL or a host.",
    props: z.object({
      outcome: z.enum(['ok', 'refused', 'timeout', 'error']),
      /** `dev-server`: capture_page; `artifact`: artifact_capture of the agent's own design; `web`: web_capture of a public page by a research agent. */
      source: z.enum(['dev-server', 'artifact', 'web']),
    }),
  }),
  peers_read: def({
    from: 'main',
    question:
      'Do agents look at what the other agents of their project are changing (mcp__oide__peers, ADR on agents seeing their peers), how many peers do they see, and how often does one of them change the same files? Never a path, a note, a title or an id.',
    props: z.object({
      /** Other live branch agents of the same project listed. */
      peers: CountBucket,
      /** Of those, the ones that change at least one file the caller changes too. */
      overlapping: CountBucket,
      /** The caller gave a note this call. */
      note: z.boolean(),
    }),
  }),
  overlap_notice_sent: def({
    from: 'main',
    question:
      'How often does oIDE tell a working agent that another agent of its project started changing the same files (Settings › Agents › Tell agents when they change the same files), and how many files does a notice name? Never a path, a title or an id.',
    props: z.object({
      /** New overlapping files the notice is about (it names at most 10). */
      files: CountBucket,
    }),
  }),
  agent_message_sent: def({
    from: 'main',
    question:
      'Do agents send each other short notes (mcp__oide__message_agent, ADR 0049 amendment 2026-12-09) to agree on a shared file or name, does a note reach a working peer at once or wait for an idle one, and how often, and why, is a note refused? Never the text, a title or an id.',
    props: z.object({
      /** `now`: delivered mid-turn; `held`: kept for an idle peer until its next message; `refused`: not sent. */
      delivered: z.enum(['now', 'held', 'refused']),
      /** Why a note was refused (only with `refused`). */
      refused: AgentMessageRefusal.optional(),
    }),
  }),
  landed_overlap_notice: def({
    from: 'main',
    question:
      'How often does work that lands (a local merge, or a merged PR found by a fetch) touch files a still-running agent changes, so oIDE tells it to merge the base now, and how often is a conflict predicted? Never a path, a title or an id.',
    props: z.object({
      /** `git merge-tree` predicted a conflict with the agent's committed work (false when clean or unknown). */
      conflicts: z.boolean(),
      /** Overlapping files the notice is about (it names at most 10). */
      files: CountBucket,
    }),
  }),
} as const;
