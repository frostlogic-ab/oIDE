import { z } from 'zod';
import { heardAutopilotLine, quotedData } from '@oide/agent-core';
import { changeValueText, HEARD_NOTICE_LIMITS, LINE_CHANGE_LABELS, orchestratorChangesBlock, type LineChange, type Settings } from '@oide/protocol';
import type { KvRepo } from '@oide/store';
import type { AutopilotSwitches } from './autopilot.js';
import { lineChangesOf, LineValues, lineValuesOf } from './line-changes.js';

/**
 * What the orchestrator was last told of the live state (wiki orchestrator.md › What changed since its last message):
 * Autopilot's switches and the values of the line's settings. The person changes them in the window and its
 * conversation is resumed for days, so what differs from the state now goes in one short block before the person's next
 * message (`OrchestratorService.flush`). It never starts a turn, and it compares values, not clicks.
 *
 * Kept in `ui_state` (`orchestrator-told`) for its agent, so a change made while it was off or before a restart
 * counts. Typed values and ids only: never the settings themselves, a title or a name.
 */

export const ORCHESTRATOR_TOLD_KEY = 'orchestrator-told';

/** Changes a block names; the rest are counted. */
export const TOLD_CHANGES_MAX = 10;

const Told = z.object({
  /** The conversation that was told: another agent's record says nothing about this one. */
  agentId: z.string(),
  /** Unset: Autopilot could not be read yet. */
  autopilot: z.object({ paused: z.boolean(), boards: z.array(z.string()) }).optional(),
  line: LineValues,
});
type Told = z.infer<typeof Told>;

export interface OrchestratorLiveStateDeps {
  kv: Pick<KvRepo, 'get' | 'set'>;
  settings(): Settings;
  /** `AutopilotService.switches`; undefined while it cannot be read. */
  autopilot(): AutopilotSwitches | undefined;
  /** A board's title and project now (it may be off, so not in the switches); may throw when it is gone. */
  board(boardId: string): { title: string; projectId?: string | null | undefined } | undefined;
  projectName(projectId: string): string | undefined;
  log?(message: string, detail?: unknown): void;
  now?(): number;
}

/** What to put before the person's next message, and what to call once it was sent. Neither throws. */
export interface ToldChanges {
  block?: string;
  sent(): void;
}

export class OrchestratorLiveState {
  constructor(private readonly d: OrchestratorLiveStateDeps) {}

  /** A new conversation begins: the state now, recorded as told once its agent is known. */
  started(): (agentId: string) => void {
    try {
      const now = this.read(this.d.autopilot());
      return (agentId) => this.save({ ...now, agentId });
    } catch (err) {
      this.failed(err);
      return () => undefined;
    }
  }

  /** What changed since `agentId` was last told. The state compared here is what `sent` records, not a later one. */
  changes(agentId: string): ToldChanges {
    try {
      const saved = this.d.kv.get(ORCHESTRATOR_TOLD_KEY, Told);
      const told = saved?.agentId === agentId ? saved : undefined;
      const switches = this.d.autopilot();
      const now = this.read(switches);
      // Not readable now: what it was told of Autopilot stands until it can be compared.
      const autopilot = now.autopilot ?? told?.autopilot;
      const text = [
        told ? this.changedText(told, now, switches) : '',
        // Nothing to compare with (a conversation from before this was kept): how Autopilot stands, once.
        switches && !told?.autopilot ? `oIDE has no earlier record of Autopilot for you. ${this.autopilotNow(switches)}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      return {
        ...(text ? { block: orchestratorChangesBlock(text) } : {}),
        sent: () => this.save({ agentId, line: now.line, ...(autopilot ? { autopilot } : {}) }),
      };
    } catch (err) {
      // The person's words go out all the same.
      this.failed(err);
      return { sent: () => undefined };
    }
  }

  // ------------------------------------------------------------------ internals

  private read(switches: AutopilotSwitches | undefined): Omit<Told, 'agentId'> {
    return {
      ...(switches ? { autopilot: { paused: switches.paused, boards: switches.boards.map((b) => b.boardId) } } : {}),
      line: lineValuesOf(this.d.settings()),
    };
  }

  /** "Autopilot is now on for "Backlog"; Max running is now 5 (was 3)."; empty when nothing changed. */
  private changedText(told: Told, now: Omit<Told, 'agentId'>, switches: AutopilotSwitches | undefined): string {
    const autopilot = told.autopilot && switches ? this.autopilotChanges(told.autopilot, switches) : [];
    const settings = lineChangesOf(told.line, now.line, this.now()).flatMap((c) => this.settingText(c) ?? []);
    const all = [...autopilot, ...settings];
    if (!all.length) return '';
    const more = all.length - TOLD_CHANGES_MAX;
    const read = autopilot.length > TOLD_CHANGES_MAX ? '`settings.get` and `autopilot.status`' : '`settings.get`';
    return `${all.slice(0, TOLD_CHANGES_MAX).join('; ')}${more > 0 ? `; and ${more} more ${more === 1 ? 'change' : 'changes'}: read ${read}` : ''}.`;
  }

  private autopilotChanges(told: NonNullable<Told['autopilot']>, now: AutopilotSwitches): string[] {
    const on = new Set(now.boards.map((b) => b.boardId));
    const was = new Set(told.boards);
    return [
      ...(told.paused === now.paused ? [] : [now.paused ? 'Autopilot is now paused, so it starts nothing' : 'Autopilot is now resumed (was paused)']),
      ...now.boards.filter((b) => !was.has(b.boardId)).map((b) => `Autopilot is now on for ${this.boardName(b.boardId, b)}`),
      ...told.boards.filter((id) => !on.has(id)).map((id) => `Autopilot is now off for ${this.boardName(id)}`),
    ];
  }

  /** "Max running is now 5 (was 3)"; undefined for a project oIDE no longer has. */
  private settingText(c: LineChange): string | undefined {
    const project = c.projectId === undefined ? undefined : this.d.projectName(c.projectId);
    if (c.projectId !== undefined && !project) return undefined;
    const where = project ? ` in project ${quotedData(project, 60)}` : '';
    return `${LINE_CHANGE_LABELS[c.setting]}${where} is now ${changeValueText(c.setting, c.to)} (was ${changeValueText(c.setting, c.from)})`;
  }

  /** `"Backlog" in project "shop"`: names are data, quoted. */
  private boardName(boardId: string, known?: { title?: string; projectId?: string }): string {
    let board: { title?: string | undefined; projectId?: string | null | undefined } | undefined = known;
    if (!board?.title) {
      try {
        board = this.d.board(boardId);
      } catch {
        // Deleted: its id is all there is.
      }
    }
    const project = board?.projectId ? this.d.projectName(board.projectId) : undefined;
    return `${board?.title?.trim() ? quotedData(board.title, 80) : `board ${quotedData(boardId, 60)}`}${project ? ` in project ${quotedData(project, 60)}` : ''}`;
  }

  /** The same line an event notice carries. */
  private autopilotNow(s: AutopilotSwitches): string {
    const boards = s.boards.slice(0, HEARD_NOTICE_LIMITS.boards).map(({ projectId, ...b }) => {
      const project = projectId ? this.d.projectName(projectId) : undefined;
      return { ...b, ...(project ? { project } : {}) };
    });
    return heardAutopilotLine({ at: this.now(), paused: s.paused, boards, more: s.boards.length - boards.length });
  }

  /** Never throws: after a send, an error here must not read as a send that failed. */
  private save(told: Told): void {
    try {
      this.d.kv.set(ORCHESTRATOR_TOLD_KEY, told);
    } catch (err) {
      this.failed(err);
    }
  }

  private failed(err: unknown): void {
    this.d.log?.("the orchestrator's last told state failed", (err as Error).message);
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
}
