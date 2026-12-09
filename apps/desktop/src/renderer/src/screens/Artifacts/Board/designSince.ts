/**
 * Plan with an agent's Changes since (screen-artifacts.md › Plan the build, kanban-boards.md › Plan with
 * an agent › From a design): per design in the context, the version the planner lists the changes from.
 * The dialog guesses it so the person does not have to remember which version the last build came from:
 *
 * 1. the version recorded by the design's last plan (`artifacts.designPlanned`), "last planned <date>";
 * 2. else the design's version that was current when the newest card on this board linking the design
 *    was created (cards' `designs` and `createdAt`, versions' `ts`), "when the cards were planned";
 * 3. else nothing: a first build plans the whole design.
 *
 * A guessed version that is no longer kept (old versions are pruned) is skipped for the next rule.
 */
import type { ArtifactVersion, BoardPlanDesignSince, DesignPlanned, KanbanBoard } from '@oide/protocol';
import { clockTime } from '../model';

/** Where the default came from: the last plan, the board's cards, or none (a first build). */
export type DesignSinceSource = 'planned' | 'cards' | 'none';

export interface DesignSinceDefault {
  /** The version to list the changes from; null: the whole design. */
  version: number | null;
  source: DesignSinceSource;
  /** When that plan ran or that card was made (ms). */
  at?: number;
}

/** A design in the dialog's context, as Changes since needs it. */
export interface SinceDesign {
  id: string;
  title: string;
  /** Its current version. */
  version: number;
  /** Its kept versions (any order). */
  versions: readonly ArtifactVersion[];
  planned: DesignPlanned | null;
}

/** The default starting version of `design` for a plan on `board` (rules above). */
export function defaultDesignSince(design: SinceDesign, board: KanbanBoard | null): DesignSinceDefault {
  const kept = (v: number) => v <= design.version && design.versions.some((x) => x.version === v);
  if (design.planned && kept(design.planned.version)) return { version: design.planned.version, source: 'planned', at: design.planned.at };
  let newest: number | undefined;
  for (const c of board?.cards ?? []) if (c.designs?.includes(design.id) && (newest === undefined || c.createdAt > newest)) newest = c.createdAt;
  if (newest !== undefined) {
    // The version current then: the newest one saved at or before the card.
    const then = design.versions.filter((v) => v.ts <= newest! && v.version <= design.version).sort((a, b) => b.version - a.version)[0];
    if (then) return { version: then.version, source: 'cards', at: newest };
  }
  return { version: null, source: 'none' };
}

/** The select's value for the whole design. */
export const SINCE_NOTHING = 'nothing';

/** "v3 · Header tweak · Dec 7 10:52" (the note left out when there is none). */
export function sinceVersionLabel(v: ArtifactVersion, now = Date.now()): string {
  const note = v.note?.trim();
  return `v${v.version}${note ? ` · ${note}` : ''} · ${clockTime(v.ts, now)}`;
}

/** Why a version is the default: "last planned Dec 7 10:52", "when the cards were planned". */
export function sinceDefaultReason(d: DesignSinceDefault, now = Date.now()): string | undefined {
  if (d.source === 'planned') return `last planned ${d.at !== undefined ? clockTime(d.at, now) : ''}`.trim();
  if (d.source === 'cards') return 'when the cards were planned';
  return undefined;
}

/**
 * The select's options: Nothing, then every earlier version, newest first. The current version is
 * offered only when it is the default (the design is unchanged since it was planned). The default's
 * option says why it is the default.
 */
export function sinceOptions(design: SinceDesign, def: DesignSinceDefault, now = Date.now()): { value: string; label: string }[] {
  const reason = sinceDefaultReason(def, now);
  const versions = design.versions
    .filter((v) => v.version < design.version || (v.version === design.version && def.version === v.version))
    .sort((a, b) => b.version - a.version);
  return [
    { value: SINCE_NOTHING, label: 'Nothing: plan the whole design' },
    ...versions.map((v) => ({ value: String(v.version), label: `${sinceVersionLabel(v, now)}${def.version === v.version && reason ? ` (${reason})` : ''}` })),
  ];
}

/** "6 versions, 4 files changed", "1 version, 1 file changed". */
export function sinceCounts(c: { versions: number; files: number }): string {
  return `${c.versions} ${c.versions === 1 ? 'version' : 'versions'}, ${c.files} ${c.files === 1 ? 'file' : 'files'} changed`;
}

/** What the person did with the default, for telemetry (`board_plan_started.design_since`). */
export function sinceChoice(def: DesignSinceDefault, chosen: number | null): BoardPlanDesignSince {
  if (chosen === def.version) return def.source === 'planned' ? 'last_planned' : def.source === 'cards' ? 'cards' : 'first_build';
  return chosen === null ? 'picked_whole' : 'picked_version';
}
