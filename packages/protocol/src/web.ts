import { z } from 'zod';

/**
 * Web mode (ADR 0025, docs/wiki/pages/web-mode.md): oIDE served to a browser by the Node web server
 * (apps/desktop/src/server). There are no native dialogs on the server, so main asks the browser:
 * it sends `web.dialog`, the browser shows its own dialog (a folder/file browser over `web.browse`, or
 * a confirmation) and answers with `web.dialogAnswer`. The desktop app never sends or handles these.
 */

/** Length cap for text main puts in a web dialog (sanitized text grows: escapes replace control characters). */
const Text = z.string().max(64_000);

export const WebDialogKind = z.enum(['pickFolder', 'pickFile', 'pickFiles', 'confirm']);
export type WebDialogKind = z.infer<typeof WebDialogKind>;

/** One dialog main wants the browser to show. `id` is the only id `web.dialogAnswer` accepts for it. */
export const WebDialogRequest = z.object({
  id: z.string().min(8).max(64),
  kind: WebDialogKind,
  title: Text,
  message: Text.optional(),
  detail: Text.optional(),
  /** Confirm only: the label of the accepting button (Cancel is always the default). */
  confirmLabel: z.string().max(200).optional(),
  /** Confirm only: a warning style. */
  danger: z.boolean().optional(),
  /** File pickers only: extensions to show (without the dot); empty or absent = any file. */
  filters: z.array(z.object({ name: z.string().max(200), extensions: z.array(z.string().max(40)).max(50) })).max(20).optional(),
  /** Where the browser starts (the server's home or browse root). */
  startPath: z.string().max(4096).optional(),
});
export type WebDialogRequest = z.infer<typeof WebDialogRequest>;

export const WebDialogAnswer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cancel') }),
  z.object({ kind: z.literal('paths'), paths: z.array(z.string().min(1).max(4096)).max(200) }),
  z.object({ kind: z.literal('confirm'), ok: z.boolean() }),
]);
export type WebDialogAnswer = z.infer<typeof WebDialogAnswer>;

export const WebBrowseEntry = z.object({ name: z.string(), dir: z.boolean() });
export type WebBrowseEntry = z.infer<typeof WebBrowseEntry>;

export const WebBrowseResult = z.object({
  /** The listed folder (absolute, resolved). */
  path: z.string(),
  /** Its parent, or null at the browse root. */
  parent: z.string().nullable(),
  /** The folder the browser may not leave (`/` when unrestricted). */
  root: z.string(),
  entries: z.array(WebBrowseEntry),
  /** More entries than are listed. */
  truncated: z.boolean(),
});
export type WebBrowseResult = z.infer<typeof WebBrowseResult>;
