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
    description: `Keep the plan you proposed for the person's task; they see it as a stepper in your panel, and it survives restarts. No id: a new plan, which becomes the active one. The plan's id: the steps you give replace the old ones, and steps already done stay done. Call it when you propose, when you re-plan, and when a step starts, finishes or is skipped. Up to ${PLAN_LIMITS.steps} steps.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The plan to change (from this tool or plans_list). Leave out for a new plan.' },
        title: { type: 'string', description: 'The task in a few words, as the person would say it ("Todo app").' },
        projectId: { type: 'string', description: 'The project the plan is for.' },
        artifacts: { type: 'array', items: { type: 'string' }, description: "Ids of what you create for the plan, so they are never taken for the person's own work." },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'A few words.' },
              feature: { type: 'string', description: 'A feature id from oide_guide.' },
              state: { type: 'string', enum: ['todo', 'doing', 'done', 'skipped'] },
              note: { type: 'string', description: 'One line: what it produced, or why it was skipped.' },
              produced: { type: 'object', description: 'What the step made, as ui_open input, so a click opens it: { target: artifact | card | agent | screen | settings, … }.' },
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
    description: `The plans you proposed earlier, newest first, kept across conversations and restarts: each with its steps and states, the next step, and whether it is the active one. Open plans are first checked against the project's live state, so a step the person did by hand shows as done (byHand).`,
    inputSchema: { type: 'object', properties: {} },
  },
] as const;
