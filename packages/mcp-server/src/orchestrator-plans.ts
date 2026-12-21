import { ORCHESTRATOR_PLAN_TOOLS, PLAN_LIMITS } from '@oide/protocol';

/**
 * The orchestrator's plan tools (ADR 0059, wiki orchestrator.md › Plans): `plan_update` keeps the plan it proposed for
 * the person's task (the panel shows it as a stepper), `plans_list` reads the kept plans back to resume one. Offered
 * only to the orchestrator; main answers both. Definitions live here; server.ts lists and routes them.
 */

const { update, list } = ORCHESTRATOR_PLAN_TOOLS;

/** Told to any agent but the orchestrator that calls one of these tools. */
export const ORCHESTRATOR_PLANS_ONLY = `${update} and ${list} are only for oIDE's orchestrator.`;

export const ORCHESTRATOR_PLAN_TOOL_DEFS = [
  {
    name: update,
    description: `Only for oIDE's orchestrator. Keep the plan you proposed for the person's task; the person sees it as a stepper in your panel, and it survives restarts. Call it when you propose a plan (no id: a new plan, which becomes the active one), when you re-plan (the plan's id: the steps you give replace the old ones, and steps already done stay done), and when a step starts, finishes or is skipped (the same id, the same steps with their new states). Each step: name (a few words), feature (its id from oide_guide, e.g. "design"), state (todo, doing, done, skipped), note (one line: what it produced or why it was skipped) and produced (what it made, as ui_open takes it, e.g. { "target": "artifact", "id": "…" }, so a click opens it). current: the index of the step under way or next. projectId: the project it is for. artifacts: the ids of what you create for the plan, so they are never taken for the person's own work. Up to ${PLAN_LIMITS.steps} steps.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The plan to change (from this tool or plans_list). Leave out for a new plan.' },
        title: { type: 'string', description: 'The task in a few words, as the person would say it ("Todo app").' },
        projectId: { type: 'string', description: 'The project the plan is for.' },
        artifacts: { type: 'array', items: { type: 'string' }, description: 'Ids of the artifacts the plan works with.' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              feature: { type: 'string', description: 'A feature id from oide_guide.' },
              state: { type: 'string', enum: ['todo', 'doing', 'done', 'skipped'] },
              note: { type: 'string' },
              produced: { type: 'object', description: 'What the step made, as ui_open input: { target: artifact | card | agent | screen | settings, … }.' },
            },
            required: ['name', 'state'],
          },
        },
        current: { type: 'integer', description: 'Index in steps of the step under way or next.' },
      },
      required: ['title', 'steps', 'current'],
    },
  },
  {
    name: list,
    description: `Only for oIDE's orchestrator. The plans you proposed earlier, newest first, kept across conversations and restarts: each with its steps and states, the next step, and whether it is the active one. Open plans are first checked against the project's live state, so a step the person did by hand (a design they made, Autopilot they turned on) shows as done (byHand). Call it when the person opens a conversation or says "continue", and offer to pick the plan up in one sentence ("Continue the Todo app? Next: plan the board.").`,
    inputSchema: { type: 'object', properties: {} },
  },
] as const;
