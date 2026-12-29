import type { ArtifactContext, OrchestratorCommandsBackend } from '@oide/mcp-server';
import {
  autopilotSwitchedOn,
  BOARD_APPLY_APPROVES,
  boardApplyApproval,
  boardApprovalLine,
  Commands,
  confirmationFor,
  driveDialogLabel,
  driveHighlightAfter,
  drivePlanFor,
  driveRouteAfter,
  exportOpensDialog,
  hasShortAnswer,
  listOrchestratorCommands,
  orchestratorLeftOut,
  orchestratorShortAnswer,
  parseCommandDocs,
  patchesNotificationsPause,
  settingsAtPath,
  type ArtifactFolders,
  type CommandListing,
  type CommandName,
  type CommandOutput,
  type ConfirmNameOf,
  type IpcResult,
  type KanbanBoard,
  type OideCommandsInput,
  type OideInvokeInput,
  type Settings,
  type Station,
} from '@oide/protocol';
// The source of the command registry, bundled as text: each command's JSDoc is its description for `oide_commands`.
import IPC_SOURCE from '../../../../../packages/protocol/src/ipc.ts?raw';
import { IpcError } from '../ipc/router.js';
import { watchConfirms } from '../security/confirm.js';
import type { ConfirmResult } from './orchestrator-approvals.js';
import { EXPORT_BACKGROUND_REFUSAL, PICKER_WINDOW_TAKEN_REFUSAL, type OrchestratorDriveService } from './orchestrator-drive.js';

/**
 * Parity with the person (ADR 0059, wiki orchestrator.md › Every command): main's side of `oide_commands` and
 * `oide_invoke`. Only the live orchestrator (`AgentSpec.kind: 'orchestrator'`) may call them; every call checks it
 * again here.
 * - `oide_commands` lists the `Commands` registry with each command's JSDoc and input JSON Schema.
 * - `oide_invoke` runs a command through `dispatch`, the window's own `IpcRouter.dispatch`: the same Zod input, the
 *   same handler, the same output or error, and the events it raises reach the window as usual. Bad input is
 *   answered by the router itself (the window's exact message) before any countdown. A command in `CONFIRM_COMMANDS`
 *   (for its input) runs only after the approval countdown, whose line names what it changes (`nameOf`); one in `ORCHESTRATOR_LEFT_OUT` is refused with its reason.
 *   When the command is certain to ask in its own native dialog (`opensOwnDialog`), that is the one question and no
 *   countdown runs. A no in any dialog the command opened comes back refused, with `DIALOG_DECLINED`.
 *   An `artifacts.boardApply` batch that would approve a card (ADR 0037: into the queue column, or an approved card
 *   changed there) also waits for the countdown, checked on the board as it is now (`boardApplyApproval`).
 * - In a turn the person's words did not start, that batch and `artifacts.boardApprove` are refused, before any
 *   countdown and also with Bypass all permissions on, as `cards_approve` is (ADR 0037). So are `notifications.pause`
 *   and `notifications.resume` (`PERSON_ONLY_PAUSE`), and a `settings.update` whose patch sets or resets the same
 *   setting (`patchesNotificationsPause`; the whole patch): text from an agent or a card must not hide prompts that wait.
 * - Autopilot switched on while a readiness station is missing: the answer names the stations (`missing`), and in drive
 *   mode the window goes on to the board with its readiness panel (`driveRouteAfter`).
 * - A command in `ORCHESTRATOR_SHORT_ANSWERS` answers in short (`answer`), once the drive has read its whole output;
 *   `full: true` answers it all, and `path` one part of `settings.get`. The window's own calls are never shortened.
 * - Telemetry `orchestrator_invoke`: the registered command name, whether it succeeded and whether `full` was asked for,
 *   never its input or output.
 */
export interface OrchestratorCommandsDeps {
  isOrchestrator(agentId: string): boolean;
  /** The running turn was started by the person's words (`OrchestratorService.turnFromPerson`). */
  turnFromPerson(): boolean;
  /** The window's router (`IpcRouter.dispatch`); unset until main has built it. */
  dispatch(request: { command: string; input?: unknown }): Promise<IpcResult<unknown>>;
  /** The approval countdown (`ConfirmationService.confirm` for a command). */
  confirm(label: string, signal?: AbortSignal): Promise<ConfirmResult>;
  /**
   * True when the command is certain to ask the person in its own native dialog now, and someone can see it
   * (`main/ipc/own-dialog.ts`): that dialog is then the only question. Unset: every risky command counts down.
   */
  opensOwnDialog?(command: CommandName, input: unknown): Promise<boolean>;
  /** Such a dialog is about to open instead of a countdown: `label` is the line the countdown would have had. */
  asksInDialog?(label: string): void;
  /** A command's native dialog opened and waits for the person; the function it returns is told their answer. */
  dialogOpened?(): (ok: boolean) => void;
  /** The title of the agent, artifact or project a command is about, for the countdown's line. May throw for an unknown id. */
  nameOf?: ConfirmNameOf;
  /** Bypass all permissions is on: `oide_commands` marks no command with a countdown, as none runs. */
  bypass?(): boolean;
  /** Exports ask where to save in a native dialog (default true); false on a web server, where the browser downloads them. */
  saveDialog?(): boolean;
  /** Each command's description; defaults to the JSDoc of the bundled ipc.ts. */
  docs?(): Readonly<Record<string, string>>;
  /** A command started or wrote to this agent: the orchestrator hears every event of it (OrchestratorHandedOff). */
  handedOff?(agentId: string): void;
  /** The board's readiness stations that need the person (`OrchestratorGuideService.missingStations`). Unset: not read. */
  missingStations?(boardId: string): Promise<Station[]>;
  track?(props: { command: CommandName; ok: boolean; mode?: 'drive' | 'background'; full?: true }): void;
  /**
   * A board as it is now and the cards that hold a person's approval, for `boardApplyApproval`. Unset: every
   * `artifacts.boardApply` batch that adds, moves or edits a card waits for the countdown.
   */
  board?(id: string): Promise<{ board: KanbanBoard; approved: ReadonlySet<string> }>;
  /**
   * Drive or background (wiki orchestrator.md › Drive or background): in drive mode the window goes where the person
   * would run the command first and what changed pulses after. Unset: every call runs in the background.
   */
  drive?: Pick<OrchestratorDriveService, 'modeFor' | 'personHasWindow' | 'before' | 'goOn' | 'after' | 'dialog'>;
}

/** Board operations that can put a card into the queue column or change an approved one. */
const CARD_PLACING_OPS: ReadonlySet<string> = new Set(['add_card', 'update_card', 'move_card', 'delete_column', 'set_roles']);

const NOT_ORCHESTRATOR = "These tools are only for oIDE's orchestrator.";

/** What the orchestrator is told when the countdown did not let the command go ahead. */
export const COUNTDOWN_REFUSALS = {
  cancelled: { code: 'cancelled', message: 'The person cancelled it, so it did not run. Do not try again; ask them what they want.' },
  'denied-no-ui': { code: 'denied-no-ui', message: 'It did not run: no oIDE window was open to show the countdown, and no voice session could say it. Say so.' },
  aborted: { code: 'aborted', message: 'The call was cancelled before it ran.' },
} as const;

/** Added to the command's own error when the person said no in its native dialog. */
export const DIALOG_DECLINED = "The person did not say yes in oIDE's dialog, so it did not run. Do not try again; ask them what they want.";

/** What the orchestrator is told when a turn the person did not start would approve work. */
export const NOT_ASKED_INVOKE_REFUSAL = {
  code: 'not-asked',
  message:
    "It did not run: it approves a card for work or changes an approved one, and the person did not start this turn (one of oIDE's notices or a subagent's report did). Ask them in your reply, and do it in the turn their answer starts (cards_approve approves cards).",
} as const;

/** The pause of notifications: the person's to ask for, so refused in a turn their words did not start. */
const PERSON_ONLY_PAUSE: ReadonlySet<CommandName> = new Set<CommandName>(['notifications.pause', 'notifications.resume']);

/** What the orchestrator is told when a turn the person did not start would pause or resume notifications. */
export const NOT_ASKED_PAUSE_REFUSAL = {
  code: 'not-asked',
  message:
    "It did not run: only the person pauses or resumes notifications, and they did not start this turn (one of oIDE's notices or a subagent's report did). A pause would hide prompts that wait for them. Do it only in a turn where they ask for it.",
} as const;

let parsedDocs: Record<string, string> | undefined;
/** The JSDoc of every command in the bundled ipc.ts, parsed once. */
export function bundledCommandDocs(): Readonly<Record<string, string>> {
  parsedDocs ??= parseCommandDocs(IPC_SOURCE);
  return parsedDocs;
}

/** The agents a command that succeeded handed work to: the ones it started, or the one it wrote to. */
function handedOffBy(command: CommandName, input: unknown, output: unknown): string[] {
  switch (command) {
    case 'agents.spawn':
      return (output as CommandOutput<'agents.spawn'>).map((a) => a.id);
    case 'artifacts.planBoard':
    case 'artifacts.startAgent':
      return [(output as CommandOutput<'artifacts.planBoard'>).id];
    case 'artifacts.startResearch':
      return [(output as CommandOutput<'artifacts.startResearch'>).agent.id];
    case 'agents.send':
      return [(input as { agentId: string }).agentId];
    default:
      return [];
  }
}

/** Commands that answer a no in their dialog as a success (the window just stays as it is): true for that answer. */
function saysDeclined(command: CommandName, output: unknown): boolean {
  if (command === 'agents.deletePermanently') return !(output as CommandOutput<'agents.deletePermanently'>).deleted;
  return command === 'shell.openLink' && !(output as CommandOutput<'shell.openLink'>).opened;
}

/** What the answer of `autopilot.setEnabled` adds while stations are missing. */
function missingAnswer(missing: readonly Station[]) {
  return {
    missing: missing.map((s) => ({ id: s.id, name: s.name, text: s.text })),
    note: 'Autopilot is on, but these readiness stations are missing: say which in your reply.',
  };
}

function isCommand(name: string): name is CommandName {
  return Object.hasOwn(Commands, name);
}

export class OrchestratorCommandsService implements OrchestratorCommandsBackend {
  constructor(private readonly d: OrchestratorCommandsDeps) {}

  isOrchestrator(agentId: string): boolean {
    return this.d.isOrchestrator(agentId);
  }

  list(ctx: ArtifactContext, input: OideCommandsInput): CommandListing {
    this.caller(ctx);
    const listing = listOrchestratorCommands(input, (this.d.docs ?? bundledCommandDocs)());
    if (this.d.bypass?.() !== true || !('commands' in listing)) return listing;
    return { ...listing, commands: listing.commands.map(({ countdown: _none, ...c }) => c) };
  }

  async invoke(ctx: ArtifactContext, input: OideInvokeInput, signal?: AbortSignal): Promise<IpcResult<unknown>> {
    this.caller(ctx);
    const command = input.command.trim();
    if (!isCommand(command)) {
      // The router's own answer, with where to look. An unregistered name is never sent to telemetry.
      const r = await this.d.dispatch({ command, input: input.input });
      return r.ok ? r : { ok: false, error: { ...r.error, message: `${r.error.message}. Find the command with oide_commands.` } };
    }
    if (input.path !== undefined && command !== 'settings.get') return this.done(command, { ok: false, error: { code: 'invalid_input', message: `path is only for settings.get. ${command} did not run: put what it takes in input.` } });
    const mode = this.d.drive?.modeFor(input.mode) ?? 'background';
    const drive = mode === 'drive';
    // While the person has the window everything runs in the background, but a picker is told why it does not open.
    const pickers = drive || this.d.drive?.personHasWindow === true;
    const leftOut = orchestratorLeftOut(command, undefined, pickers);
    if (leftOut) return this.refused(command, leftOut);
    const parsed = Commands[command].input.safeParse(input.input);
    // Bad input: the router answers it, with the message the window gets, and runs nothing.
    if (!parsed.success) return this.done(command, await this.d.dispatch({ command, input: input.input }));
    // Left out for this input only (a call that would just open a native picker; drive mode shows it to the person).
    const leftOutHere = orchestratorLeftOut(command, parsed.data ?? {}, pickers);
    if (leftOutHere) return this.refused(command, leftOutHere);
    // In the background an export's save dialog would open over what the person does, as a picker would.
    const savesInDialog = exportOpensDialog(command, parsed.data, this.d.saveDialog?.() ?? true);
    if (savesInDialog && !pickers) return this.done(command, { ok: false, error: { ...EXPORT_BACKGROUND_REFUSAL } });
    // Only the person's own turn approves work or pauses notifications: refused before the window moves or a countdown shows.
    const fromPerson = this.d.turnFromPerson();
    const pauses = PERSON_ONLY_PAUSE.has(command) || (command === 'settings.update' && patchesNotificationsPause(parsed.data));
    if (!fromPerson && pauses) return this.done(command, { ok: false, error: { ...NOT_ASKED_PAUSE_REFUSAL } });
    if (!fromPerson && (command === 'artifacts.boardApprove' || (await this.approvesWork(command, parsed.data)))) return this.notAsked(command);
    // Drive mode: the window goes where the person would run it before any countdown.
    const plan = drive ? drivePlanFor(command, parsed.data) : undefined;
    // Only a call that would just open a picker (`projects.open` with a path is an ordinary command).
    const picker = pickers && orchestratorLeftOut(command, parsed.data ?? {}) ? driveDialogLabel(command) : undefined;
    if (picker) this.d.drive?.dialog();
    else await this.d.drive?.before(mode, plan?.route);
    // An export's save dialog neither: checked after the rest, as the person may have taken the window meanwhile.
    const dialog = picker !== undefined || savesInDialog;
    const taken = () => dialog && this.d.drive?.personHasWindow === true;
    if (taken()) return this.done(command, { ok: false, error: { ...PICKER_WINDOW_TAKEN_REFUSAL } });
    // A native picker in drive mode opens only after the person's countdown: the orchestrator chose to show it.
    const approves = await this.approvesWork(command, parsed.data);
    // The board may have changed while the drive rested.
    if (approves && !fromPerson) return this.notAsked(command);
    const label = picker ?? approves ?? confirmationFor(command, parsed.data, this.nameOf);
    // Asked last, right before it runs: what the dialog depends on may have changed while the drive rested.
    const ownDialog = label !== undefined && !picker && !approves && (await this.d.opensOwnDialog?.(command, parsed.data)) === true;
    if (label && ownDialog) {
      if (signal?.aborted) return this.done(command, { ok: false, error: { ...COUNTDOWN_REFUSALS.aborted } });
      this.d.asksInDialog?.(label);
    } else if (label) {
      const result = await this.d.confirm(label, signal);
      if (result !== 'allowed') return this.done(command, { ok: false, error: { ...COUNTDOWN_REFUSALS[result] } });
      // The person went on working in the window while the countdown ran: no picker over that.
      if (taken()) return this.done(command, { ok: false, error: { ...PICKER_WINDOW_TAKEN_REFUSAL } });
    }
    const result = await this.run(command, input.input, ownDialog);
    if (result.ok) for (const id of handedOffBy(command, parsed.data, result.value)) this.d.handedOff?.(id);
    if (result.ok && plan) await this.d.drive?.after(mode, driveHighlightAfter(plan, command, result.value));
    const missing = result.ok ? await this.missingAfter(command, parsed.data, result.value) : [];
    if (result.ok) await this.d.drive?.goOn(mode, driveRouteAfter(command, parsed.data, result.value, missing.length));
    const value = result.ok ? await this.answer(command, input, parsed.data, result.value) : undefined;
    const answer: IpcResult<unknown> = result.ok ? { ok: true, value: missing.length ? { ...(value as object), ...missingAnswer(missing) } : value } : result;
    return this.done(command, answer, this.d.drive ? mode : undefined, input.full === true && hasShortAnswer(command));
  }

  /** The stations Autopilot still lacks on the board this command switched it on for; none when they can't be read (it is on all the same). */
  private async missingAfter(command: CommandName, input: unknown, output: unknown): Promise<Station[]> {
    const boardId = autopilotSwitchedOn(command, input, output);
    return boardId ? ((await this.d.missingStations?.(boardId).catch(() => [])) ?? []) : [];
  }

  /** Runs it through the router, and reports a no in a native dialog it opened as refused. `owed`: no countdown ran, so it must ask. */
  private async run(command: CommandName, input: unknown, owed: boolean): Promise<IpcResult<unknown>> {
    let declined = false;
    let over = false;
    const watch = () => {
      // Work the command left running in the background asks for itself.
      if (over) return () => undefined;
      const answered = this.d.dialogOpened?.();
      return (ok: boolean) => {
        if (!ok) declined = true;
        answered?.(ok);
      };
    };
    const r = await watchConfirms(watch, () => this.d.dispatch({ command, input }), owed);
    over = true;
    if (!declined) return r;
    // A no to a later question (the checks, after Merge into main was saved) leaves a success: its output says so.
    // `declined` is for the window (it shows no error); the orchestrator reads every no as `forbidden`.
    if (!r.ok) return { ok: false, error: { ...r.error, code: r.error.code === 'declined' ? 'forbidden' : r.error.code, message: `${r.error.message} ${DIALOG_DECLINED}` } };
    return saysDeclined(command, r.value) ? { ok: false, error: { code: 'forbidden', message: DIALOG_DECLINED } } : r;
  }

  /** What the orchestrator reads of a command's output: one part of the settings, the short answer, or all of it. */
  private async answer(command: CommandName, input: OideInvokeInput, parsed: unknown, output: unknown): Promise<unknown> {
    try {
      if (command === 'settings.get' && input.path !== undefined) return settingsAtPath(output as Settings, input.path);
      if (input.full || !hasShortAnswer(command)) return output;
      const folders = command === 'artifacts.list' ? await this.d.dispatch({ command: 'artifacts.folders', input: {} }) : undefined;
      return orchestratorShortAnswer(command, output as never, parsed as never, folders?.ok ? { folders: folders.value as ArtifactFolders } : {});
    } catch {
      // The command has run: an output that cannot be shortened is answered whole, never as a failure to be retried.
      return output;
    }
  }

  /** `artifacts.boardApply` as the orchestrator's: the pill's line when the batch would approve work (ADR 0037). */
  private async approvesWork(command: CommandName, input: unknown): Promise<string | undefined> {
    if (command !== 'artifacts.boardApply') return undefined;
    const i = input as Parameters<typeof boardApplyApproval>[1] & { id: string };
    if (!this.d.board) return i.ops.some((o) => CARD_PLACING_OPS.has(o.op)) ? BOARD_APPLY_APPROVES : undefined;
    // An unreadable board: the router refuses the batch the same way, with its own message.
    const now = await this.d.board(i.id).catch(() => undefined);
    const line = now && boardApplyApproval(now.board, i, now.approved);
    return line && boardApprovalLine(line, i.id, this.nameOf);
  }

  /** The title of what a command is about; an id nobody knows leaves the countdown's general line. */
  private readonly nameOf: ConfirmNameOf = (target, id) => {
    try {
      return this.d.nameOf?.(target, id);
    } catch {
      return undefined;
    }
  };

  private notAsked(command: CommandName): IpcResult<unknown> {
    return this.done(command, { ok: false, error: { ...NOT_ASKED_INVOKE_REFUSAL } });
  }

  private refused(command: CommandName, reason: string): IpcResult<unknown> {
    return this.done(command, { ok: false, error: { code: 'forbidden', message: `${command} is not for the orchestrator: ${reason}` } });
  }

  private done(command: CommandName, result: IpcResult<unknown>, mode?: 'drive' | 'background', full = false): IpcResult<unknown> {
    this.d.track?.({ command, ok: result.ok, ...(mode ? { mode } : {}), ...(full ? { full: true } : {}) });
    return result;
  }

  private caller(ctx: ArtifactContext): void {
    if (!this.d.isOrchestrator(ctx.agentId)) throw new IpcError(NOT_ORCHESTRATOR, 'forbidden');
  }
}
