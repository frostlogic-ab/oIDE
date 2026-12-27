import { z } from 'zod';
import { GateBatchEnd } from '../../gate-batch.js';
import { LOCAL_LANDING_HOLDS } from '../../local-landing.js';
import { BaseConflictHeldReason } from '../../agent.js';
import { CountBucket, DurationBucket } from '../buckets.js';
import { HOLDER_CATEGORIES } from '../values.js';
import { Ms, def } from '../define.js';

/** Source control: merging and landing, conflicts, pull requests, branches, checks and worktrees. */
export const SOURCE_CONTROL_EVENTS = {
  agent_merged: def({
    from: 'main',
    question:
      'How often does agent work get merged locally, and how often does it conflict? How often were uncommitted main-checkout files in the way (stashed, and put back or kept in the stash)? How long does Merge keep the person waiting? How often do people merge work that is not Verified?',
    props: z.object({
      result: z.enum(['merged', 'conflicts']),
      local_changes: z.enum(['none', 'stashed_restored', 'stashed_kept']).optional(),
      /** From the click's IPC call to Merge's answer (commit of leftovers, merge, archive; never the worktree delete). */
      duration_ms: Ms.optional(),
      /** What the verification gate last said about the work (`none`: it never looked at it); absent when main has not reported the agent since it started. */
      gate: z.enum(['verified', 'not_verified', 'none']).optional(),
    }),
  }),
  merge_conflict_predicted: def({
    from: 'main',
    question:
      'How often does "Merge into main?" predict conflicts before merging, how many files, and how often are binary files or submodules involved? (Once per agent and pair of commits; never file names.)',
    props: z.object({ files: CountBucket, binary: z.boolean(), submodules: z.boolean() }),
  }),
  merge_conflict_sent_to_agent: def({
    from: 'main',
    question:
      'Do people hand merge conflicts back to the agent, from the prediction or from a merge that stopped, and does the agent have to be resumed or unarchived first?',
    props: z.object({
      source: z.enum(['prediction', 'merge']),
      files: CountBucket,
      agent: z.enum(['running', 'resumed', 'unarchived']),
    }),
  }),
  merge_conflict_resolved: def({
    from: 'main',
    question: 'How long does an agent take to resolve merge conflicts and submit for review again?',
    props: z.object({ duration: DurationBucket }),
  }),
  pr_opened: def({
    from: 'main',
    question:
      'How often does agent work leave as a pull request instead of a local merge, and how often did one already exist? Do new PRs follow the project conventions (agent draft or project template) or go up as the plain summary?',
    props: z.object({ existing: z.boolean(), draft: z.enum(['agent', 'template', 'plain', 'given']).optional() }),
  }),
  pr_pushed: def({
    from: 'main',
    question:
      'Do people send follow-up work to a pull request that is already open (Push to PR), how many commits at a time, and how often were there uncommitted files that oIDE committed first?',
    props: z.object({ commits: CountBucket, committed: z.boolean() }),
  }),
  changes_reverted: def({
    from: 'main',
    question: 'Do people throw away uncommitted changes in the main checkout from Source control (Revert…), how many files, and all of them or a pick?',
    props: z.object({ files: CountBucket, all: z.boolean() }),
  }),
  branch_switched: def({
    from: 'main',
    question: 'Do people change the branch of the main checkout from Source control, to an existing local branch, a remote one or a new one, and do uncommitted changes come along?',
    props: z.object({ source: z.enum(['local', 'remote', 'new']), carried: z.boolean() }),
  }),
  file_changes_discarded: def({
    from: 'main',
    question: 'Do people throw away changes from the Files tree (right click › Discard changes), in the main checkout or an agent worktree, and how many files at once?',
    props: z.object({ files: CountBucket, checkout: z.enum(['main', 'worktree']) }),
  }),
  project_pulled: def({
    from: 'main',
    question: 'Do people bring a project up to date from the Pull button in the Projects sidebar (after a background fetch) or from Source control?',
    props: z.object({ from: z.enum(['sidebar', 'source_control']) }),
  }),
  diverged_pulled: def({
    from: 'main',
    question: 'When main and its upstream have diverged, do people rebase or merge from oIDE, does it go through or conflict, and do they push straight after?',
    props: z.object({ strategy: z.enum(['rebase', 'merge']), outcome: z.enum(['ok', 'conflict']), pushed: z.boolean(), from: z.enum(['sidebar', 'source_control']) }),
  }),
  diverged_sent_to_agent: def({
    from: 'main',
    question: 'When combining a diverged main with its upstream conflicts, do people hand the conflicts to an agent, and how many files?',
    props: z.object({ files: CountBucket }),
  }),
  pr_view_opened: def({
    from: 'main',
    question: 'Do people follow the pull request of an agent from oIDE (View PR)?',
    props: z.object({}),
  }),
  pr_merged_detected: def({
    from: 'main',
    question: 'How often does oIDE see the pull request of an agent merged (and archive the agent)?',
    props: z.object({}),
  }),
  pr_checks_finished: def({
    from: 'main',
    question: "Do agents' pull requests pass CI, as oIDE sees the checks on the PR finish (the tile's CI indicator)?",
    props: z.object({ result: z.enum(['success', 'failure']) }),
  }),
  pr_autofix: def({
    from: 'main',
    question:
      "When an agent's pull request conflicts with its base or fails CI, how often does oIDE hand it back to the agent on its own, does the fix get pushed, how often does oIDE give up after repeated tries, how often did CI fail only on jobs that never ran (no runner, cancelled by another job's failure), and how often, and why, could an Autopilot agent's PR conflicts not be sent?",
    props: z.object({
      kind: z.enum(['conflicts', 'ci']),
      /** `not_run` (kind `ci`): every failed check produced no result about the code; no agent turn, one PR comment. */
      outcome: z.enum(['sent', 'pushed', 'push_failed', 'gave_up', 'not_run', 'held']),
      attempt: CountBucket,
      /** On `held` (kind `conflicts`, Autopilot agents): why the conflicts could not be sent; once per PR head and reason. */
      reason: z.enum(['budget', 'gate', 'resume_blocked', 'status']).optional(),
      /** On `pushed`: the fix was Verified first (false: a conflict fix pushed before its reviewer, or no gate). */
      verified: z.boolean().optional(),
    }),
  }),
  merge_conflict_auto: def({
    from: 'main',
    question:
      'When keeping a branch current or local landing merges main in and it conflicts, how often is every conflicted hunk one where both sides only added lines (resolved by keeping both, no agent turn), and how often does it still need the agent? How many hunks? (Never file names.)',
    props: z.object({
      outcome: z.enum(['resolved', 'needs_agent']),
      /** Conflicted hunks found (resolved, or classified before one that was not add/add). */
      hunks: CountBucket,
    }),
  }),
  gate_preflight: def({
    from: 'main',
    question:
      'For work that lands on its own, how often is a submitted branch already conflicting with what it lands on when the verification gate starts (conflicts sent to the agent before any check or reviewer runs, or kept both with no agent turn), how often is it behind but clean, and how often can the pre-flight not tell? And when main moves while the work waits for or runs its checks, how often does it conflict now, and was a queued or a running checks run stopped (the check minutes saved)?',
    props: z.object({
      /**
       * `clean`: current with what it lands on. `behind_clean`: behind, merges cleanly (the checks run as before).
       * `conflicts_sent`: the conflicts went to the agent as the gate's round. `kept_both`: both sides only added
       * lines, kept both, then the checks ran (after main moved: keeping both would resolve them, left for landing).
       * `error`: git could not tell (the checks ran as before).
       */
      outcome: z.enum(['clean', 'behind_clean', 'conflicts_sent', 'kept_both', 'error']),
      /** `start`: at the start of a pass. `main_moved`: main moved while the checks waited, ran or the reviewer was on it. `dequeue`: before a queued run took a slot. */
      when: z.enum(['start', 'main_moved', 'dequeue']).optional(),
      /** `conflicts_sent` after main moved: the checks run stopped while `queued` or `running`, or `none` (the reviewer was on it). */
      stopped: z.enum(['queued', 'running', 'none']).optional(),
    }),
  }),
  branch_kept_current: def({
    from: 'main',
    question:
      'With Settings › Agents › Keep branches current with main on (or for work that lands on its own), how often does oIDE merge main into a waiting branch cleanly, and how often does it find conflicts: offered to a person, sent back as a gated round, or held (and why) so the send waits for a later round?',
    props: z.object({
      /**
       * `merged`: main merged in cleanly. `conflicts`: conflicts offered to a person (Ask to resolve).
       * `conflicts_sent`: sent to the agent as a gated round. `conflicts_held`: the send could not happen yet (`reason`).
       * `left_for_landing`: behind and clean in a Merge into main project, left to the merge queue (no merge, no
       * re-verify); once per commit of main.
       */
      outcome: z.enum(['merged', 'conflicts', 'conflicts_sent', 'conflicts_held', 'left_for_landing']),
      /** The branch has an open pull request (merged with `origin/<base>`). */
      pr: z.boolean(),
      /** Conflicts only: the verification gate sent them to the agent as a round (else Ask to resolve is offered). */
      gated: z.boolean(),
      /** `conflicts_held` only: why the send waits (`gave_up`: tried `maxRounds` times on one commit of main). */
      reason: z.enum([...BaseConflictHeldReason.options, 'gave_up']).optional(),
    }),
  }),
  pr_auto_opened: def({
    from: 'main',
    question:
      'With Settings › Agents › Open pull requests on their own on, how often does oIDE open a pull request (or push to the open one) for work that reached Verified, and how often does gh refuse?',
    props: z.object({
      outcome: z.enum(['opened', 'pushed', 'failed']),
    }),
  }),
  pr_auto_merge: def({
    from: 'main',
    question:
      'With Settings › Projects › Ask the forge to merge verified pull requests on, how often does oIDE ask GitHub to auto-merge, refuse because the base branch requires nothing, hold because main is red, turn auto-merge off for unverified work, hit a gh error, and see the PR merged?',
    props: z.object({
      outcome: z.enum(['requested', 'refused_unprotected', 'held_main_red', 'turned_off_stale', 'error', 'merged']),
    }),
  }),
  landing_mode_changed: def({
    from: 'main',
    question:
      'Which landing mode do people choose per project in Settings › Projects › How work lands (Manual, Pull request, Merge into main), and how often do they change it?',
    props: z.object({
      mode: z.enum(['manual', 'pull_request', 'merge_main']),
    }),
  }),
  landing_checks_asked: def({
    from: 'main',
    question: 'When Merge into main is turned on and the checks are not accepted yet, do people accept them in the question that follows, or does the project stay without landing?',
    props: z.object({
      outcome: z.enum(['accepted', 'declined', 'changed', 'failed']),
    }),
  }),
  local_landing: def({
    from: 'main',
    question:
      'With Settings › Projects › Merge Verified work into main on this machine on, how often does the queue merge (and push) verified work, how often do the checks fail on main merged in, how often does main conflict (and how often the agent is sent the conflicts on its own) or a push fail, how often does the remote move between building the merge and pushing it, how often does the project folder follow a landing and how often does it stay behind (local changes or commits), how often does a person revert a merge, how often does the queue hold (why, and with how much Verified work waiting), how often does it retry work skipped for a reason that clears, and how often does a person try a refused push again?',
    props: z.object({
      outcome: z.enum(['merged', 'pushed', 'push_failed', 'checks_failed', 'conflicts', 'blocked_uncommitted', 'failed', 'reverted', 'held', 'retried', 'checkout_followed', 'checkout_behind', 'remote_moved', 'fixer_passed', 'push_retried']),
      /** Conflicts only: the verification gate sent them to the agent as a round (else Ask to resolve is offered). */
      gated: z.boolean().optional(),
      /** `held` only (once per hold, when it starts): why the project's queue holds. */
      reason: z.enum(LOCAL_LANDING_HOLDS).optional(),
      /** `held` only: how many Verified agents wait in the project's queue. */
      queued: CountBucket.optional(),
    }),
  }),
  local_landing_batch: def({
    from: 'main',
    question:
      'When the merge queue checks several Verified changes together, how often does the batch land, fail its checks, get abandoned (a member changed, a person or git stopped it) or find the remote moved; how many changes are in it, how long does the check take, and how often was its tree already checked (a gate batch passed on it) so no check ran? One event per batch.',
    props: z.object({
      outcome: z.enum(['landed', 'failed', 'abandoned', 'remote_moved']),
      size: CountBucket,
      /** From the batch being built to its answer (waiting for the machine included), or to when it was dropped. */
      check_ms: DurationBucket,
      /** The answer was one kept for this exact tree (checked-trees.ts): no check ran. */
      reused: z.boolean(),
    }),
  }),
  gate_batch: def({
    from: 'main',
    question:
      'Does checking several submissions together (ADR 0050) pay off: how often does a gate batch pass, fail and have its culprit found, fail where main fails too, fail only together, fall back to everyone alone or get cancelled; how many submissions are in it, how many check runs did it cost (the hunt for a culprit included), how long from taking its slot to its last answer, and how long had its members waited before it started? One event per batch, once its hunt is over.',
    props: z.object({
      outcome: GateBatchEnd,
      size: CountBucket,
      /** Check runs it cost: its own, each smaller group's and each member's own run while its culprit was looked for. */
      runs: CountBucket,
      /** From the batch taking its slot to its last member's answer (the hunt included), or to when it ended. */
      check_ms: DurationBucket,
      /** The longest wait of its members in the gate queue before it started (held for more submissions, or a slot). */
      held_ms: DurationBucket,
    }),
  }),
  local_landing_time: def({
    from: 'main',
    question:
      'How long does Verified work take to land through the merge queue (Verified to merged, and pushed), and how much of that is the checks on main merged in and how much the queue holding? One event per landing.',
    props: z.object({
      total: DurationBucket,
      checking: DurationBucket,
      holding: DurationBucket,
    }),
  }),
  checks_run: def({
    from: 'main',
    question:
      "How often does oIDE run a project's own checks on an agent's work (on submit or by hand), how many checks do projects declare, how often do they pass, fail, time out or get cancelled, how often a failure looks like an overloaded machine rather than the code, how long runs wait for the machine, how many only passed on a rerun (flaky), how many reruns ran only the failing test files instead of the whole check, how many checks a fix round did not run again (carried), how often a resubmit after a review send-back or a conflict round ran only what its change affects (delta), how often the fast checks run alone before a gate batch stop bad work from joining it, and how often oIDE had to install an agent worktree's dependencies again first (its lockfile changed since its setup) and whether that worked?",
    props: z.object({
      trigger: z.enum(['submit', 'manual']),
      /** `environment`: it failed, but like the machine, not the code (timeouts, far slower than usual, load errors only). */
      outcome: z.enum(['passed', 'failed', 'timed_out', 'cancelled', 'environment']),
      /** How long it waited in the queue for a slot and for the machine to have room. */
      waited_ms: Ms.optional(),
      checks: CountBucket,
      /** Checks that failed, then passed when the gate ran them once more (0 for manual runs). */
      flaky: CountBucket,
      /** Checks the gate reran by their failing test files only (`rerunFiles`), not as a whole. */
      file_reruns: CountBucket,
      /**
       * Checks not run again because a fix round after a check failure reruns only the failed ones (Settings › Agents ›
       * After a fix, rerun only the checks that failed): they keep their earlier pass. Unset when every check ran.
       */
      carried: CountBucket.optional(),
      /**
       * Gate batches › Fast checks first: `ended` the run ended in its fast checks alone (one failed, or it was cancelled
       * there); `passed` its fast checks passed alone first, then the whole list ran (in a batch or alone). Unset otherwise.
       */
      fast_first: z.enum(['ended', 'passed']).optional(),
      /**
       * Dependencies before checks: oIDE ran the worktree's setup again before the checks (its lockfile or setup changed
       * since the worktree's dependencies were installed, or `node_modules` was gone), and how it ended. Unset: none ran.
       */
      setup: z.enum(['passed', 'failed', 'cancelled']).optional(),
      /**
       * Delta rounds (a resubmit after a review send-back or a conflict round, verification.md › Fix rounds): `prose` only
       * prose changed since the checks last passed (the checks that read it ran, the others were carried); `code` code
       * changed (`related_files` checks ran on the changed files only). Unset: not a delta round, or the whole list ran.
       */
      delta: z.enum(['prose', 'code']).optional(),
      /** Checks that ran on some changed files only (`relatedFiles`), not as a whole. Unset when none did. */
      related_files: CountBucket.optional(),
    }),
  }),
  checks_list_changed: def({
    from: 'main',
    question:
      "When a person saves or accepts a changed checks list, how often does work already wait at the gate (its runs take the new list over) and how many working agents are told of the new list? Never a check's name or command.",
    props: z.object({
      how: z.enum(['saved', 'accepted']),
      /** Queued check runs of the project at that moment. */
      queued: CountBucket,
      /** Agents told because their prompt listed other checks. */
      builders: CountBucket,
    }),
  }),
  project_setup_saved: def({
    from: 'main',
    question: 'Do people set the command that prepares new worktrees in Settings, or clear it? Never the command or the project.',
    props: z.object({ action: z.enum(['set', 'cleared']) }),
  }),
  checks_suggestion_added: def({
    from: 'renderer',
    question: "Do people take the checks oIDE suggests from a project's scripts, one at a time or all at once, and is it how a project gets its first checks? Never a check's name or command.",
    props: z.object({
      how: z.enum(['one', 'all']),
      /** Checks this click put in the editor (not saved yet). */
      count: CountBucket,
      /** The project declared no checks. */
      first: z.boolean(),
    }),
  }),
  pr_checks_opened: def({
    from: 'main',
    question: "Do people open a pull request's CI checks from the tile's CI indicator?",
    props: z.object({}),
  }),
  chat_link_opened: def({
    from: 'main',
    question: 'Do people follow links from the chat to the system browser, and how often to a site off the allow-list (they confirmed a dialog first)?',
    props: z.object({
      /** The site was off the allow-list: main asked and the person chose Open link. */
      asked: z.boolean(),
    }),
  }),
  leftovers_cleaned: def({
    from: 'main',
    question:
      'Do people clean up leftover agent branches and worktree folders (Settings › Projects), with which action (one row, Delete merged branches, Remove orphan folders), how many at once, and do they confirm deleting unmerged commits?',
    props: z.object({
      action: z.enum(['row', 'merged', 'orphan-folders']),
      branches: CountBucket,
      folders: CountBucket,
      failed: CountBucket,
      unmerged: z.boolean(),
    }),
  }),
  worktree_delete_failed: def({
    from: 'main',
    question:
      'How often can a worktree folder not be deleted, and what kind of program holds it (Docker Desktop, an editor, a terminal, a Node process)?',
    props: z.object({ holder: z.enum(HOLDER_CATEGORIES) }),
  }),
  worktree_cleanup: def({
    from: 'main',
    question:
      'Settings › Agents › Clean up worktrees: how often does it delete an archived agent’s worktree, for which kind of archive (merged, done, archived by hand, a merged PR), right away or after 7 days, and how often is one kept for uncommitted work, handed to the warm pool, or does the delete fail?',
    props: z.object({
      reason: z.enum(['merged', 'completed', 'archived_by_user', 'pr_merged']),
      when: z.enum(['right_away', 'after_7_days']),
      outcome: z.enum(['removed', 'kept_uncommitted', 'recycled', 'failed']),
    }),
  }),
  worktree_delete_retried_ok: def({
    from: 'main',
    question:
      'Does the background retry finish removing worktree folders, and after how many tries? Which retry did it: the cleanup queue of folders a program held, or the archived-agent sweep (at start and every 5 minutes)?',
    props: z.object({ attempts: CountBucket, source: z.enum(['queue', 'sweep']).optional() }),
  }),
  worktree_orphans_swept: def({
    from: 'main',
    question:
      'Does the automatic orphan sweep (ADR 0055) find worktree folders no agent owns any more, and how many per pass: folders git no longer lists, registered worktrees with nothing in them, and deletes that failed? Sent only for a pass that removed or failed to remove something.',
    props: z.object({ removed: CountBucket, unregistered: CountBucket, failed: CountBucket }),
  }),
  worktree_pool: def({
    from: 'main',
    question:
      "Do warm worktrees pay off: how many finished agents' worktrees are kept ready, how many new agents start in one, and how often can one not be kept or used (the agent then gets a fresh worktree)? Does preparing them ahead pay off: how many are prepared, refreshed, failed or stopped, and how many prepared ones does an agent take (prewarmed)?",
    props: z.object({ event: z.enum(['kept', 'keep_failed', 'reused', 'reuse_failed', 'prepared', 'refreshed', 'prepare_failed', 'prepare_stopped']), /** With `reused` and `reuse_failed`: oIDE had prepared it, no agent worked in it before. */ prewarmed: z.boolean().optional() }),
  }),
} as const;
