import { ORCHESTRATOR_TOOLS, type IpcResult } from '@oide/protocol';

/**
 * Parity with the person (ADR 0059): `oide_commands` and `oide_invoke` over the IPC `Commands` registry. Offered only
 * to the orchestrator (`AgentSpec.kind: 'orchestrator'`, main decides); every other agent that calls one is refused.
 * Definitions and the result formatter live here; server.ts lists and routes them, main runs them.
 */

const { commands, invoke } = ORCHESTRATOR_TOOLS;

/** Told to any agent but the orchestrator that calls one of these tools. */
export const ORCHESTRATOR_COMMANDS_ONLY = `${commands} and ${invoke} are only for oIDE's orchestrator.`;

/** Longest `oide_invoke` answer in characters; a longer output comes back cut, saying so. */
export const OIDE_INVOKE_OUTPUT_MAX = 100_000;

export const ORCHESTRATOR_COMMAND_TOOL_DEFS = [
  {
    name: commands,
    description: `Find what oIDE can do: every command its window runs, by area (agents, artifacts, git, settings, review, autopilot, …). With no argument: the areas and their command names. With area and/or search: each matching command's description, the JSON Schema of its input, and countdown when the person's countdown comes first; at most 40 per call. Look a command up here before you run it with ${invoke}. Read-only.`,
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Words that must all occur in the command name or description.' },
        area: { type: 'string', description: 'One area: the part of command names before the dot (agents, artifacts, settings, git, …).' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: invoke,
    description: `Run one oIDE command { command, input } exactly as the oIDE window does: same validation, same handler, same answer, and the open window updates live. input follows the schema ${commands} shows. Answers the output as JSON, or an error with the window's message (invalid input names the field). A few large answers come back short, and their short field says what is left out: artifacts.boardApply (only the cards the batch touched), agents.list and agents.spawn, extensions.index and extensions.installed, artifacts.list, and settings.get (only the names of the settings: pass path for the values of one part). Ask for full: true only when the short answer is not enough, and never run a command that changes something a second time for it. A command marked countdown waits for a countdown the person can cancel: say in one sentence what you are about to do before you call, and when it comes back cancelled, do not try again; ask what they want. A few commands exist only for the window itself (the person's own sign-in, the countdown's own buttons, a native picker outside drive mode) and are refused with what to do instead.`,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: `A command name from ${commands}, e.g. "artifacts.boardApply".` },
        input: { description: 'The command input, as its schema says. Leave it out for a command that takes none.' },
        path: { type: 'string', description: 'settings.get only: the part to answer, e.g. "agents.autopilot" or "agents.maxRunning". Goes here, not in input.' },
        full: { type: 'boolean', description: 'true: the complete output of a command that otherwise answers in short.' },
        mode: { type: 'string', enum: ['drive', 'background'], description: 'drive ("show me": the window goes where the person would do it and what changed pulses) or background ("in the background": the window stays). Leave it out to follow the request’s mode.' },
      },
      required: ['command'],
    },
  },
] as const;

/**
 * The text `oide_invoke` answers. Success: the command's output as JSON (what the window gets; the orchestrator's
 * transcript reads it to name what an action touched), cut at `max` characters with a note. Failure: `{ ok: false,
 * error: { code, message } }`, marked as an error.
 */
export function formatInvokeResult(result: IpcResult<unknown>, max = OIDE_INVOKE_OUTPUT_MAX): { text: string; isError: boolean } {
  if (!result.ok) return { text: JSON.stringify({ ok: false, error: { code: result.error.code ?? 'internal', message: result.error.message } }), isError: true };
  const text = JSON.stringify(result.value ?? null) ?? 'null';
  if (text.length <= max) return { text, isError: false };
  return {
    text: JSON.stringify({ truncated: true, characters: text.length, note: `The output is ${text.length} characters; only the first ${max} are shown. Ask for less (a limit, a filter, one id).`, start: text.slice(0, max) }),
    isError: false,
  };
}
