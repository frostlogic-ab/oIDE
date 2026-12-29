import { z } from 'zod';
import { BoardPlanDesignSince, BoardPlanSource } from '../../board-plan.js';
import { BoardTriageRefusal, BoardTriageScope } from '../../board-triage.js';
import { CountBucket } from '../buckets.js';
import { ModelFamilyValue } from '../values.js';
import { def } from '../define.js';

/** Kanban boards, board planning, proposed cards and issue sync. */
export const BOARD_EVENTS = {
  new_board_opened: def({
    from: 'renderer',
    question:
      "Do people find their way to a first board: do they open New artifact with Board chosen from the Command bar (New board…) from the Autopilot screen without one, or from a project's setup list (Create a board…)? Compare with `artifact_created` of kind board. Never the project or the title.",
    props: z.object({ from: z.enum(['command_bar', 'autopilot', 'project_setup']) }),
  }),
  issues_synced: def({
    from: 'main',
    question:
      'Do boards bring GitHub issues in as cards (kanban-boards.md › Sources): how often a sync runs, how often it fails or cannot run (gh missing, offline, untrusted project), and how many cards one adds?',
    props: z.object({ outcome: z.enum(['ok', 'error', 'unavailable']), added: CountBucket }),
  }),
  board_changed: def({
    from: 'main',
    question:
      'Do people and agents work kanban boards together: who changes a board (the user or an agent), what they change (cards, comments, columns, properties, agents started from a card) and how many changes go at once?',
    props: z.object({
      by: z.enum(['user', 'agent']),
      area: z.enum(['cards', 'comments', 'columns', 'properties', 'agent_link', 'design_link', 'roles', 'blockers', 'sources', 'mixed']),
      ops: CountBucket,
    }),
  }),
  board_column_collapsed: def({
    from: 'renderer',
    question:
      'Do long columns crowd kanban boards: do people collapse columns to a strip (kanban-boards.md › Collapsing columns), which kind of column (its role: queue, in progress, in review, done, or none) and how many cards it holds? Never the board, the column name or its cards.',
    props: z.object({ role: z.enum(['queue', 'in_progress', 'in_review', 'done', 'none']), cards: CountBucket }),
  }),
  board_card_approved: def({
    from: 'main',
    question:
      'Do people approve kanban cards for agents to pick up (ADR 0037), by moving them into the queue column or with Approve (after a change, or on a card already there: the button in the open card, the menu of the card, or the list beside the Autopilot line, one event per card), and how many at once?',
    props: z.object({ via: z.enum(['move', 'button', 'menu', 'list']), cards: CountBucket }),
  }),
  board_card_images_added: def({
    from: 'main',
    question: 'Do people paste screenshots into kanban card descriptions to show agents what they mean, and how many at once?',
    props: z.object({ images: CountBucket }),
  }),
  board_design_linked: def({
    from: 'main',
    question:
      'Do people and agents link designs to kanban cards so the agent that builds a card gets the design as context (kanban-boards.md › Designs): who links or unlinks one (the user or an agent)? Never the card, the design or its title.',
    props: z.object({ action: z.enum(['link', 'unlink']), by: z.enum(['user', 'agent']) }),
  }),
  board_card_followed: def({
    from: 'main',
    question:
      'Do kanban cards follow their agents without anyone moving them: how often does oIDE move a linked card to in progress, in review or done (or note that its agent was discarded), how often does it add a one-line re-verify comment instead of a full summary (re_verified), and how often was the card already there or further along?',
    props: z.object({ step: z.enum(['in_progress', 'in_review', 'done', 'discarded', 're_verified']), moved: z.boolean() }),
  }),
  board_change_reached_agent: def({
    from: 'main',
    question:
      "Do board changes reach the running agent: how often does closing or deleting a card with a live agent offer to stop it, how often is it stopped, how often does a person send a changed card to its agent, and how often is landing or auto-merge refused because the card is in Won't do?",
    props: z.object({ kind: z.enum(['stop_offered', 'stopped', 'changes_sent', 'landing_refused']), autopilot: z.boolean() }),
  }),
  agent_card_opened: def({
    from: 'renderer',
    question:
      "Do people go from an agent's work back to the card it came from, and from where: the card in Review, or the Board row in Focus? Never the board, the card or its title.",
    props: z.object({ from: z.enum(['review', 'focus']) }),
  }),
  board_plan_started: def({
    from: 'main',
    question:
      "Do people turn a goal into cards with Plan with an agent (kanban boards), how many files or docs do they give it as context, does the board Agent panel's pointer to Plan send people there (where the dialog was opened: header, agent_panel, or design: a design's Plan the build…), how many screenshots do they paste or attach to the goal, how often does planning start alongside the board's live conversations (`alongside`: how many were live), and when a design is planned again, how many of its files changed since it was last planned (`design_changes`), and does Plan the build's Changes since guess the right starting version (`design_since`: the default kept and the rule that gave it, or what the person picked instead; `none` without it), and how often is a design planned again while it is already on cards, and do people then plan only what's not covered (`covered`: none, missing or all), and do people pick another model for the planner than the project's default (`model`: `default`, or the family picked)?",
    props: z.object({
      context: CountBucket,
      source: BoardPlanSource,
      images: CountBucket,
      alongside: CountBucket,
      design_changes: CountBucket,
      design_since: z.union([BoardPlanDesignSince, z.literal('none')]),
      covered: z.enum(['none', 'missing', 'all']),
      model: z.union([z.literal('default'), ModelFamilyValue]),
    }),
  }),
  board_triage_started: def({
    from: 'main',
    question:
      "Does Autopilot triage approved cards before dispatch (ADR 0057), and do people triage proposed cards before approving them (Start triage, `scope`: approved or proposed): how often does a triage round start, how many cards does one carry, how often does a live triage conversation take the next round (`round`: first or next), how often is the board's live-conversation cap in the way (`outcome`: busy), and how many of the board's live conversations it starts alongside (`alongside`)?",
    props: z.object({ scope: BoardTriageScope, cards: CountBucket, round: z.enum(['first', 'next']), outcome: z.enum(['started', 'busy']), alongside: CountBucket }),
  }),
  card_proposed: def({
    from: 'main',
    question:
      'Do agents file the problems they find on the way as Proposed cards (propose_card) instead of fixing them in the wrong branch: who files them (the builder of a card or the reviewer of its work), and how often is the problem already on the board (a comment on a proposed card with a close title, or nothing because one is already approved or in work)?',
    props: z.object({ by: z.enum(['builder', 'reviewer']), outcome: z.enum(['card', 'comment', 'existing']) }),
  }),
  board_plan_refused: def({
    from: 'main',
    question:
      "How often does oIDE refuse a planning agent's board change, and which rule did it break (an operation other than adding cards, a column other than the plan column, a card it did not add, the board's columns or properties, or a call made by one of its subagents)?",
    props: z.object({ reason: z.enum(['op', 'column', 'not_own', 'board', 'subagent']) }),
  }),
  board_triage_refused: def({
    from: 'main',
    question:
      "How often does oIDE refuse an Autopilot triage agent's board change (ADR 0057), and which rule did it break (an operation other than editing or commenting on a card, a card outside its round, a round card no longer in the queue, or in a proposed round no longer in the plan column, the board's properties, options or columns, or a call made by one of its subagents)?",
    props: z.object({ reason: BoardTriageRefusal }),
  }),
} as const;
