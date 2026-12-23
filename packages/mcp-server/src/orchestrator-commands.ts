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
    description: `Only for oIDE's orchestrator. Find what oIDE can do: every command the oIDE window runs (the same ones the person clicks through), by area (agents, artifacts, git, settings, review, autopilot, …). With no argument: the areas and their command names. With area (e.g. "agents") and/or search (words that must all occur, e.g. "move card"): each matching command's description, the JSON Schema of its input, and countdown when it waits for the person's countdown first. At most 40 commands per call. Look a command up here before you run it with ${invoke}; never guess its input. Read-only.`,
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
    description: `Only for oIDE's orchestrator. Run one oIDE command { command, input } exactly as the oIDE window does: the same validation, the same handler, the same answer, and the open window updates live. input follows the schema ${commands} shows. Answers the command's output as JSON, or an error with the same message the window would get (invalid input names the field). A few large answers come back short, and their short field says what is left out: artifacts.boardApply (only the cards the batch touched), agents.list and agents.spawn (id, title, status, project, what each waits for), extensions.index and extensions.installed (name, version, on or off), artifacts.list (id, title, kind, folder, version) and settings.get (the names of the settings; pass path for the values of one part). full: true answers everything: ask for it only when the short answer is not enough, and never run a command that changes something a second time for it. A command marked countdown first shows the person a countdown they can cancel, and the call waits for it: say in one sentence what you are about to do before you call. When it comes back cancelled, do not try again; ask the person what they want. A few commands only exist for the window itself (a native file picker, the person's own sign-in, the countdown's own buttons) and are refused with what to do instead.`,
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
