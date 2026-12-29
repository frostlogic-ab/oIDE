import { z } from 'zod';
import { Commands, type CommandName } from './ipc.js';
import { CONFIRM_COMMANDS } from './orchestrator-approvals.js';
import { UiCallMode } from './ui-open.js';

/**
 * Parity with the person (ADR 0059, wiki orchestrator.md › Every command): the orchestrator's `oide_commands` lists the
 * IPC `Commands` registry (each command's JSDoc in ipc.ts is its description, its input schema as JSON Schema) and
 * `oide_invoke` runs one through the same router the window uses. No allow-list: a new command reaches the
 * orchestrator with its JSDoc. Only `ORCHESTRATOR_LEFT_OUT` is refused, and `CONFIRM_COMMANDS` waits for the countdown.
 */

/** `oide_commands`: no argument lists the areas and their command names; `area` and/or `search` list commands in full. */
export const OideCommandsInput = z
  .object({
    /** Words that must all occur in a command's name or description ("move card", "merge"). */
    search: z.string().trim().max(200).optional(),
    /** One area: the part of a command name before its dot (`agents`, `artifacts`, `settings`, `git`, …). */
    area: z.string().trim().max(60).optional(),
  })
  .strict();
export type OideCommandsInput = z.infer<typeof OideCommandsInput>;

/**
 * `oide_invoke`: one command and its input, exactly as the window's `oide.invoke(command, input)`. `mode`: drive or
 * background for this call (the person said "show me" or "in the background"); unset follows the request's mode.
 * `path` and `full` shape only the answer (`ORCHESTRATOR_SHORT_ANSWERS`), never the command.
 */
export const OideInvokeInput = z
  .object({
    command: z.string().trim().min(1).max(120),
    input: z.unknown().optional(),
    mode: UiCallMode.optional(),
    /** `settings.get` only: the part to answer (`agents.autopilot`). */
    path: z.string().trim().min(1).max(200).optional(),
    /** The whole output of a command that otherwise answers in short. */
    full: z.boolean().optional(),
  })
  .strict();
export type OideInvokeInput = z.infer<typeof OideInvokeInput>;

/** Most commands one `oide_commands` call lists in full (with schemas); it says how many more matched. */
export const OIDE_COMMANDS_LIMIT = 40;

const VAULT_REASON = "The Vault is the person's alone: you cannot see its entries or what agents ask of it, unlock it, lock it, change it or let an agent use it, whatever they allow you. Never ask for its passphrase, its recovery code or a value in it.";

/**
 * Commands the orchestrator is refused, each with the sentence it is told. Only commands that exist to show the
 * window itself (a native picker the person clicks, the window reporting its own screens), the person's own answer
 * to a countdown or sign-in (hard rule 2), the person's own channel to the orchestrator, and the whole Vault (ADR 0068).
 * Everything else in `Commands` is available.
 */
export const ORCHESTRATOR_LEFT_OUT: Readonly<Record<string, string>> = {
  'dialog.pickFolder': 'It only opens a folder picker for the person to click. Ask them to pick the folder in the window, or give a command that takes a path.',
  'dialog.pickFile': 'It only opens a file picker for the person to click. Ask them to pick the file in the window.',
  'dialog.pickFiles': 'It only opens a file picker for the person to click. Ask them to attach the files in the window.',
  'dialog.pickArtifactFiles': 'It only opens a file picker for the person to click. Ask them to choose the files in New artifact › From files.',
  'dialog.pickCli': "It only opens a file picker for the person to click. Ask them to choose the CLI in Settings, or set its path with settings.update.",
  'files.openDialog': 'It only opens a file picker for the person to click. Show the file with ui_open, or read it with files.read.',
  'web.dialogAnswer': "oIDE's own dialogs are the person's to answer.",
  'push.subscribe': "Only a device's own browser can turn on its notifications. Ask the person to open Settings › Notifications on that device.",
  'telemetry.track': 'The window reports its own screen views; there is nothing for you to report.',
  'voice.pressed': "The window reports what came of the person's own press of push-to-talk; there is nothing for you to report.",
  'app.reportError': "The window reports its own screens' errors; there is nothing for you to report.",
  'setup.claimOpen': 'A window asks this for itself, once, to open setup on a first start. Read setup with setup.get.',
  'cli.openSignIn': "Sign-in is the person's own, in the CLI's login flow. Show them Settings › Claude Code with ui_open and ask them to sign in.",
  'accounts.openSignIn': "Sign-in is the person's own, in the CLI's login flow. Show them Settings › Claude Code with ui_open and ask them to sign in.",
  'providers.openSignIn': "Sign-in is the person's own, in the CLI's login flow. Show them that CLI's section with ui_open (Settings › Claude Code, Settings › Antigravity or Settings › Codex) and ask them to sign in.",
  'orchestrator.confirmAnswer': "The countdown's Cancel and Now are the person's alone.",
  'orchestrator.send': 'That is how the person talks to you. Answer them in this conversation.',
  'orchestrator.thread': "It is the whole history of your panel and would fill your context. Work from this conversation, plans_list and live state.",
  'orchestrator.setRealtimeKey': 'The person types their own API key in Settings › Orchestrator; never handle a key.',
  'orchestrator.drive': "Taking the window, Show me again and Stop of a drive are the person's alone.",
  // Every `vault.*` command, also those that only read (a test fails for one that is missing here).
  'vault.status': VAULT_REASON,
  'vault.create': VAULT_REASON,
  'vault.unlock': VAULT_REASON,
  'vault.lock': VAULT_REASON,
  'vault.remove': VAULT_REASON,
  'vault.recover': VAULT_REASON,
  'vault.replaceRecoveryCode': VAULT_REASON,
  'vault.confirmTab': VAULT_REASON,
  'vault.listEntries': VAULT_REASON,
  'vault.readEntry': VAULT_REASON,
  'vault.addEntry': VAULT_REASON,
  'vault.makeSshKey': VAULT_REASON,
  'vault.editEntry': VAULT_REASON,
  'vault.replaceValue': VAULT_REASON,
  'vault.replaceSshKey': VAULT_REASON,
  'vault.removeEntry': VAULT_REASON,
  'vault.reveal': VAULT_REASON,
  'vault.clearCopied': VAULT_REASON,
  'vault.listRequests': VAULT_REASON,
  'vault.listReasons': VAULT_REASON,
  'vault.answerRequest': VAULT_REASON,
  'vault.listAccess': VAULT_REASON,
  'vault.giveAccess': VAULT_REASON,
  'vault.revokeAccess': VAULT_REASON,
  'vault.listUses': VAULT_REASON,
  'vault.readLog': VAULT_REASON,
  'vault.checkLog': VAULT_REASON,
  'vault.listSystem': VAULT_REASON,
  'vault.moveIn': VAULT_REASON,
  'vault.removeSystem': VAULT_REASON,
};

/**
 * Native pickers the orchestrator cannot answer through a command. In drive mode they run anyway, each only after the
 * person's countdown (its line, below): the window comes forward and the person picks (the orchestrator first says
 * what to pick); in background mode they stay left out. Never the CLI picker (a picked CLI skips its own confirmation)
 * nor message attachments (their contents go to the agent).
 */
export const DRIVE_DIALOG_COMMANDS: Readonly<Record<string, string>> = {
  'dialog.pickFolder': 'Open a folder picker for you',
  'dialog.pickFile': 'Open a file picker for you',
  'dialog.pickArtifactFiles': 'Open a file picker for you (new artifact from files)',
  'projects.open': 'Open a folder picker for you (open a project)',
  'extensions.addFromFolder': 'Open a folder picker for you (add an extension)',
};

/** The countdown line of a native picker the orchestrator opens in drive mode, or undefined when it is not one. */
export function driveDialogLabel(command: string): string | undefined {
  return Object.hasOwn(DRIVE_DIALOG_COMMANDS, command) ? DRIVE_DIALOG_COMMANDS[command] : undefined;
}

/**
 * True for an export that asks the person where to save it in a native dialog. It is no picker of the list above: in
 * drive mode it runs with no countdown. It is refused in background mode, and once the person took the window from a
 * drive: the dialog would open over what they do. A copied image asks nothing, nor does a PNG or PDF without a save
 * dialog (`saveDialog` false: a browser downloads it).
 */
export function exportOpensDialog(command: string, input: unknown, saveDialog: boolean): boolean {
  if (command === 'artifacts.exportVideo') return true;
  if (command !== 'artifacts.export') return false;
  const { format } = input as { format?: string };
  return format === 'files' || (saveDialog && format !== 'clipboard');
}

/** True for a `settings.update` patch that names `orchestrator.bypassApprovals`, whatever its value and whatever else it changes. */
function patchesBypassApprovals(i: Record<string, unknown>): boolean {
  const orchestrator = i.patch && typeof i.patch === 'object' ? (i.patch as Record<string, unknown>).orchestrator : undefined;
  return !!orchestrator && typeof orchestrator === 'object' && Object.hasOwn(orchestrator, 'bypassApprovals');
}

/**
 * True for a `settings.update` input whose patch changes the pause of notifications: it names
 * `agents.notifications.snoozedUntil`, whatever its value and whatever else it changes, or resets it from above
 * (`null` for `agents` or `agents.notifications`). Not left out: main refuses it only in a turn the person did not start.
 */
export function patchesNotificationsPause(input: unknown): boolean {
  let at = input;
  for (const key of ['patch', 'agents', 'notifications']) {
    if (!at || typeof at !== 'object' || !Object.hasOwn(at, key)) return false;
    at = (at as Record<string, unknown>)[key];
    if (at === null) return key !== 'patch';
  }
  return typeof at === 'object' && Object.hasOwn(at as object, 'snoozedUntil');
}

/**
 * Commands left out only for some input: the call that just opens a native picker (no path given; with a path they
 * run, under the command's own rules: a folder the person picked this session or one already open in oIDE), trusting a
 * project with the window's own question on top of the countdown, and the settings change that would switch the orchestrator's own approvals off (or on again): the person's alone.
 */
export const ORCHESTRATOR_LEFT_OUT_WHEN: Readonly<Record<string, { when: (input: Record<string, unknown>) => boolean; reason: string }>> = {
  'projects.open': {
    when: (i) => typeof i.path !== 'string' || !i.path.trim(),
    reason: 'Without a path it only opens a folder picker for the person to click. It takes the path of a project already open in oIDE; for a new folder, ask the person to open it in the window (Open folder).',
  },
  'extensions.addFromFolder': {
    when: (i) => typeof i.path !== 'string' || !i.path.trim(),
    reason: 'Without a path it only opens a folder picker for the person to click. Ask them to add the extension in Settings › Extensions.',
  },
  // Its countdown is the question: with `ask` the person would be asked twice about one step.
  'projects.trust': {
    when: (i) => i.trusted === true && i.ask === true,
    reason: 'Leave ask out: your countdown already asks the person. Send projectId and trusted only.',
  },
  'settings.update': {
    when: patchesBypassApprovals,
    reason: 'Only the person can change orchestrator.bypassApprovals (Bypass all permissions). Ask them to do it in Settings › Orchestrator, and send any other setting without it.',
  },
};

/**
 * The reason the orchestrator may not run `command` (with this input, when given), or undefined when it may. `drive`:
 * the call is in drive mode, where a native picker (`DRIVE_DIALOG_COMMANDS`) is shown to the person instead.
 */
export function orchestratorLeftOut(command: string, input?: unknown, drive = false): string | undefined {
  if (drive && driveDialogLabel(command)) return undefined;
  if (Object.hasOwn(ORCHESTRATOR_LEFT_OUT, command)) return ORCHESTRATOR_LEFT_OUT[command];
  const rule = Object.hasOwn(ORCHESTRATOR_LEFT_OUT_WHEN, command) ? ORCHESTRATOR_LEFT_OUT_WHEN[command] : undefined;
  if (!rule || input === undefined) return undefined;
  return rule.when(input && typeof input === 'object' ? (input as Record<string, unknown>) : {}) ? rule.reason : undefined;
}

/** A command's area: the part of its name before the first dot (`artifacts.boardApply` → `artifacts`). */
export function commandArea(name: string): string {
  const dot = name.indexOf('.');
  return dot < 0 ? name : name.slice(0, dot);
}

/**
 * Each command's JSDoc in the source of ipc.ts (the `Commands` object): name → the comment as one line. A command
 * with no JSDoc directly above it (line comments may sit between) is left out; a blank line ends a JSDoc's reach, and
 * two blocks in a row are joined.
 * Main passes the source it bundled (`ipc.ts?raw`); the protocol test checks every command has one.
 */
export function parseCommandDocs(source: string): Record<string, string> {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('export const Commands = {'));
  const out: Record<string, string> = {};
  if (start < 0) return out;
  let doc: string | undefined;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('}')) break;
    if (/^ {2}\/\*\*/.test(line)) {
      const parts: string[] = [];
      let j = i;
      for (; j < lines.length; j++) {
        parts.push(lines[j]!);
        if (lines[j]!.includes('*/')) break;
      }
      i = j;
      const text = parts
        .join('\n')
        .replace(/^\s*\/\*\*/, '')
        .replace(/\*\/\s*$/, '')
        .split('\n')
        .map((l) => l.replace(/^\s*\*(?!\/) ?/, '').trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      // Two JSDoc blocks in a row both describe the command below them.
      doc = doc ? `${doc} ${text}` : text;
      continue;
    }
    const m = /^ {2}'([A-Za-z0-9.]+)':/.exec(line);
    if (m) {
      if (doc) out[m[1]!] = doc;
      doc = undefined;
      continue;
    }
    if (!line.trim()) doc = undefined;
  }
  return out;
}

/** A JSON Schema object (`z.toJSONSchema`). */
export type JsonSchema = Record<string, unknown>;

const schemas = new Map<string, JsonSchema>();

/** The JSON Schema of a command's input (what the router parses), cached. An input that cannot be drawn is `{}`. */
export function commandInputSchema(name: CommandName): JsonSchema {
  const hit = schemas.get(name);
  if (hit) return hit;
  let schema: JsonSchema;
  try {
    const { $schema: _drop, ...rest } = z.toJSONSchema(Commands[name].input, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
    schema = rest;
  } catch {
    schema = {};
  }
  schemas.set(name, schema);
  return schema;
}

/** One command as `oide_commands` lists it in full. */
export interface ListedCommand {
  name: string;
  area: string;
  description: string;
  /** JSON Schema of `input` for `oide_invoke`. */
  input: JsonSchema;
  /** Runs only after the person's countdown: what the pill says (and when only some input needs it). */
  countdown?: string;
}

/** What `oide_commands` answers. */
export type CommandListing =
  | { areas: Array<{ area: string; commands: string[] }>; note: string }
  | { commands: ListedCommand[]; total: number; note?: string };

/** Every command the orchestrator may run, in registry order. */
export function orchestratorCommandNames(): CommandName[] {
  return (Object.keys(Commands) as CommandName[]).filter((c) => !orchestratorLeftOut(c));
}

/**
 * `oide_commands`: with neither `area` nor `search`, the areas and their command names (small); otherwise the
 * matching commands with description, input schema and countdown, at most `OIDE_COMMANDS_LIMIT`. `docs` comes from
 * `parseCommandDocs`.
 */
export function listOrchestratorCommands(input: OideCommandsInput, docs: Readonly<Record<string, string>>): CommandListing {
  const names = orchestratorCommandNames();
  const area = input.area?.toLowerCase().replace(/\.\*?$/, '');
  const words = (input.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!area && !words.length) {
    const byArea = new Map<string, string[]>();
    for (const n of names) {
      const a = commandArea(n);
      byArea.set(a, [...(byArea.get(a) ?? []), n]);
    }
    return {
      areas: [...byArea].map(([a, commands]) => ({ area: a, commands })),
      note: 'Call oide_commands again with area (e.g. "agents") or search (e.g. "move card") for descriptions and input schemas, then run one with oide_invoke.',
    };
  }
  const matches = names.filter((n) => {
    if (area && commandArea(n).toLowerCase() !== area) return false;
    if (!words.length) return true;
    const hay = `${n} ${docs[n] ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  // Names that hold the words first: "merge" finds git.mergeLocal before commands that only mention merging.
  if (words.length) {
    const inName = (n: string) => words.every((w) => n.toLowerCase().includes(w));
    matches.sort((a, b) => Number(inName(b)) - Number(inName(a)));
  }
  const commands = matches.slice(0, OIDE_COMMANDS_LIMIT).map((n): ListedCommand => {
    const rule = Object.hasOwn(CONFIRM_COMMANDS, n) ? CONFIRM_COMMANDS[n] : undefined;
    return {
      name: n,
      area: commandArea(n),
      description: Object.hasOwn(ORCHESTRATOR_LEFT_OUT_WHEN, n) ? `${docs[n] ?? ''} (For you: ${ORCHESTRATOR_LEFT_OUT_WHEN[n]!.reason})` : (docs[n] ?? ''),
      input: commandInputSchema(n),
      ...(rule ? { countdown: rule.when ? `${rule.label} (only for some input)` : rule.label } : {}),
    };
  });
  if (!matches.length) {
    const areas = [...new Set(names.map(commandArea))].join(', ');
    return { commands: [], total: 0, note: area && !names.some((n) => commandArea(n).toLowerCase() === area) ? `No area is named "${input.area}". Areas: ${areas}.` : 'No command matches. Try fewer or other words, or list an area.' };
  }
  return {
    commands,
    total: matches.length,
    ...(matches.length > commands.length ? { note: `${matches.length - commands.length} more matched: narrow the search or name an area.` } : {}),
  };
}
