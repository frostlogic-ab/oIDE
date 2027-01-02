/**
 * All of what a tool without words of its own (an MCP tool) is called with, where the person allows it: a request's
 * `summary` names only the tool. One function, so Focus and the Wall show the same text. Empty when there is no input.
 */
export const wholeInput = (input: unknown): string => JSON.stringify(input, null, 2) ?? '';

/** Whether a call has an input to show: not for none, `{}`, `[]`, or an empty text. */
export const hasInput = (input: unknown): boolean => !['', 'null', '""', '{}', '[]'].includes(wholeInput(input));
