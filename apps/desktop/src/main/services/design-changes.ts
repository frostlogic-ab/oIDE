import type { ArtifactFile, ArtifactFileContent, ArtifactMeta, ArtifactVersion } from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { diffRows, renderRows, type DiffRow } from './line-diff.js';

/**
 * Design changes (screen-artifacts.md › History › What changed): what changed in a design between two
 * of its kept versions, for a planner that only sees the design as it is now.
 *
 * - **Notes.** Every version in (from, to], oldest first: its note, author and date.
 * - **Files.** Added, removed and changed between the two snapshots (`files(id, v)`). A changed text
 *   file gets a line diff (`line-diff.ts`); a changed line over `LONG_LINE` characters (minified HTML or
 *   CSS, a long class list) shows only the span that differs, with some context on each side. Binary
 *   files (images, fonts) are listed with their sizes, never diffed.
 * - **Text.** `formatDesignChanges` writes the Markdown an agent reads; over `max` it keeps the summary,
 *   the notes and the file list, and leaves out the diffs that do not fit, saying so.
 *
 * A `from` that is no longer kept (artifacts keep their newest N versions, ADR 0051) is not refused: the
 * changes are listed from the oldest kept version after it, and `notKept` names the version asked for
 * ("v3 is no longer kept; showing changes from v5"). A `from` at or past `to`, a `to` that is not kept,
 * a `from` with no kept version between it and `to`, or an artifact that is not a design is refused
 * with `invalid_input`.
 */

/** What design-changes reads of the artifact store (`ArtifactStore`). */
export interface DesignChangesStore {
  metaOf(id: string): ArtifactMeta;
  versions(id: string): Promise<ArtifactVersion[]>;
  files(id: string, version?: number): Promise<ArtifactFile[]>;
  readFile(id: string, path: string, version?: number): Promise<ArtifactFileContent>;
}

/** Lines longer than this show only the span that changed. */
export const LONG_LINE = 300;
/** The longest version note kept (one line). */
const NOTE_MAX = 500;

export interface DesignFileChange {
  path: string;
  status: 'added' | 'removed' | 'changed';
  /** Text (diffed) or binary (listed with its sizes). */
  text: boolean;
  /** Bytes in `from` (not for an added file) and in `to` (not for a removed one). */
  sizeBefore?: number;
  sizeAfter?: number;
  /** Lines added and removed (text files that could be diffed). */
  added: number;
  removed: number;
  /** The line diff (`- ` / `+ ` lines); undefined for a binary file or one too long to diff. */
  diff?: string;
}

export interface DesignChanges {
  id: string;
  title: string;
  from: number;
  to: number;
  /** The `from` asked for, when it is no longer kept: `from` is then the oldest kept version after it. */
  notKept?: number;
  /** The versions in (from, to] that are recorded, oldest first. */
  versions: ArtifactVersion[];
  files: DesignFileChange[];
  /** Lines added and removed over every text file. */
  added: number;
  removed: number;
}

const invalid = (message: string) => new IpcError(message, 'invalid_input', 'design_changes');

/** A text's lines (no trailing empty line for a final newline; CRLF read as LF). */
function linesOf(text: string): string[] {
  return text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
}

async function snapshot(store: DesignChangesStore, meta: ArtifactMeta, version: number): Promise<Map<string, ArtifactFile>> {
  if (!Number.isInteger(version) || version < 1 || version > meta.version) throw invalid(`${meta.title} has no v${version} (it is at v${meta.version}).`);
  try {
    return new Map((await store.files(meta.id, version)).map((f) => [f.path, f]));
  } catch {
    throw invalid(`v${version} of ${meta.title} is not kept.`);
  }
}

/** A file's text, or undefined when it is binary or cannot be read. */
async function textOf(store: DesignChangesStore, id: string, f: ArtifactFile | undefined, version: number): Promise<{ text?: string; data?: string }> {
  if (!f) return {};
  try {
    const c = await store.readFile(id, f.path, version);
    return c.encoding === 'utf8' && f.text ? { text: c.data, data: c.data } : { data: c.data };
  } catch {
    return {};
  }
}

async function fileChange(store: DesignChangesStore, id: string, path: string, was: ArtifactFile | undefined, now: ArtifactFile | undefined, from: number, to: number): Promise<DesignFileChange | undefined> {
  const before = await textOf(store, id, was, from);
  const after = await textOf(store, id, now, to);
  const status = !was ? 'added' : !now ? 'removed' : 'changed';
  if (status === 'changed' && was!.size === now!.size && before.data !== undefined && before.data === after.data) return undefined;
  // A file that could not be read in both versions is compared by size alone.
  if (status === 'changed' && was!.size === now!.size && (before.data === undefined || after.data === undefined)) return undefined;
  const sizes = { ...(was ? { sizeBefore: was.size } : {}), ...(now ? { sizeAfter: now.size } : {}) };
  const text = (!was || before.text !== undefined) && (!now || after.text !== undefined);
  if (!text) return { path, status, text: false, ...sizes, added: 0, removed: 0 };
  const rows: DiffRow[] | undefined = diffRows(linesOf(before.text ?? ''), linesOf(after.text ?? ''));
  if (!rows) return { path, status, text: true, ...sizes, added: 0, removed: 0 };
  const added = rows.filter((r) => r.t === '+').length;
  const removed = rows.filter((r) => r.t === '-').length;
  return { path, status, text: true, ...sizes, added, removed, diff: renderRows(rows, { longLine: LONG_LINE }) };
}

/**
 * The snapshot to list the changes from: `from`'s, or (`from` no longer kept) the oldest kept version's
 * after it and before `end`. Refused when no kept version is left in between.
 */
async function fromSnapshot(store: DesignChangesStore, meta: ArtifactMeta, from: number, end: number, kept: readonly ArtifactVersion[]): Promise<{ start: number; files: Map<string, ArtifactFile> }> {
  let gone: unknown;
  try {
    return { start: from, files: await snapshot(store, meta, from) };
  } catch (e) {
    gone = e;
  }
  // Out of range: say so, as before (only a version that once existed can be no longer kept).
  if (!Number.isInteger(from) || from < 1) throw gone;
  for (const v of kept.map((x) => x.version).filter((n) => n > from && n < end).sort((x, y) => x - y)) {
    try {
      return { start: v, files: await snapshot(store, meta, v) };
    } catch {
      // That one is gone too: try the next.
    }
  }
  throw invalid(`v${from} of ${meta.title} is no longer kept, and no kept version is left before v${end} to list the changes from.`);
}

/** "v3 is no longer kept; showing changes from v5." (undefined when `from` was kept). */
export function designChangesNotKeptNote(c: Pick<DesignChanges, 'from' | 'notKept'>): string | undefined {
  return c.notKept === undefined ? undefined : `v${c.notKept} is no longer kept; showing changes from v${c.from}.`;
}

/** What changed in design `id` from version `from` to version `to` (default: the current one). */
export async function designChanges(store: DesignChangesStore, id: string, from: number, to?: number): Promise<DesignChanges> {
  let meta: ArtifactMeta;
  try {
    meta = store.metaOf(id);
  } catch {
    throw new IpcError(`Unknown artifact ${id}`, 'not_found');
  }
  if (meta.kind !== 'design') throw invalid(`${meta.title} is not a design: only designs have a change list.`);
  const end = to ?? meta.version;
  if (!(from < end)) throw invalid(`Pick an older version first: v${from} is not before v${end}.`);
  const b = await snapshot(store, meta, end);
  const kept = await store.versions(id);
  const { start, files: a } = await fromSnapshot(store, meta, from, end, kept);
  const versions = kept.filter((v) => v.version > start && v.version <= end).sort((x, y) => x.version - y.version);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  const files: DesignFileChange[] = [];
  for (const path of paths) {
    const change = await fileChange(store, id, path, a.get(path), b.get(path), start, end);
    if (change) files.push(change);
  }
  return {
    id,
    title: meta.title,
    from: start,
    to: end,
    ...(start !== from ? { notKept: from } : {}),
    versions,
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
  };
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The summary line: `v30 → v36: 6 versions, 4 files changed, +38 −21 lines`. */
export function designChangesSummary(c: DesignChanges): string {
  return `v${c.from} → v${c.to}: ${plural(c.to - c.from, 'version')}, ${plural(c.files.length, 'file')} changed, +${c.added} −${c.removed} lines`;
}

function fileLine(f: DesignFileChange): string {
  if (!f.text) {
    const size = f.status === 'added' ? bytes(f.sizeAfter ?? 0) : f.status === 'removed' ? bytes(f.sizeBefore ?? 0) : `${bytes(f.sizeBefore ?? 0)} → ${bytes(f.sizeAfter ?? 0)}`;
    return `- \`${f.path}\`: ${f.status}, binary (${size}), not diffed`;
  }
  const lines = f.diff === undefined ? 'too long to diff' : f.status === 'added' ? `+${f.added} lines` : f.status === 'removed' ? `−${f.removed} lines` : `+${f.added} −${f.removed} lines`;
  return `- \`${f.path}\`: ${f.status}, ${lines}`;
}

function noteLine(v: ArtifactVersion): string {
  const when = new Date(v.ts).toISOString().slice(0, 16).replace('T', ' ');
  const note = (v.note ?? '').replace(/\s+/g, ' ').trim();
  return `- v${v.version} (${v.author.replace(/\s+/g, ' ').slice(0, 80)}, ${when} UTC): ${note ? (note.length > NOTE_MAX ? `${note.slice(0, NOTE_MAX)}…` : note) : '(no note)'}`;
}

/** A fence longer than any run of backticks in the diff. */
function fenced(diff: string): string {
  const longest = Math.max(2, ...[...diff.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}diff\n${diff}\n${fence}`;
}

/** The default length of the text an agent reads. */
export const DESIGN_CHANGES_MAX = 40_000;

/** The title, summary line, version notes and file list, without the line diffs. */
export function designChangesOutline(c: DesignChanges): string {
  return outlineLines(c).join('\n');
}

function outlineLines(c: DesignChanges): string[] {
  const gone = designChangesNotKeptNote(c);
  const head = [`# What changed in "${c.title.replace(/\s+/g, ' ')}"`, '', designChangesSummary(c), ...(gone ? ['', gone] : []), '', '## Version notes', ''];
  head.push(...(c.versions.length ? c.versions.map(noteLine) : ['(no versions recorded)']));
  head.push('', '## Files', '');
  head.push(...(c.files.length ? c.files.map(fileLine) : ['(no file changed)']));
  return head;
}

/**
 * The Markdown an agent reads: the summary line, the version notes, the file list, then a section per
 * diffed file. Over `max` characters the summary, notes and file list stay and the diffs that do not
 * fit are left out, saying so.
 */
export function formatDesignChanges(c: DesignChanges, opts: { max?: number } = {}): { text: string; cut: boolean } {
  const max = opts.max ?? DESIGN_CHANGES_MAX;
  const head = outlineLines(c);
  const sections = c.files
    .filter((f) => f.diff !== undefined && f.diff !== '')
    .map((f) => ({ path: f.path, text: [`## \`${f.path}\` (${f.status})`, '', fenced(f.diff!)].join('\n') }));
  const intro = sections.length ? ['', 'Lines starting with "- " were removed, "+ " added; "…" marks lines or parts of a long line that are left out.'] : [];
  let text = [...head, ...intro].join('\n');
  const left: string[] = [];
  for (const s of sections) {
    // Room for the note saying what was left out.
    const room = max - text.length - 2 - 200 - left.reduce((n, p) => n + p.length + 4, 0);
    if (!left.length && s.text.length <= room) text += `\n\n${s.text}`;
    else left.push(s.path);
  }
  const cut = left.length > 0;
  if (cut) {
    const shown = left.length === sections.length ? 'The line diffs are' : `The line diffs of ${left.map((p) => `\`${p}\``).join(', ')} are`;
    text += `\n\n${shown} left out: this list is limited to ${max.toLocaleString('en-US')} characters. Read those files of v${c.to} (and of v${c.from} to compare) to see them.`;
  }
  if (text.length > max) return { text: `${text.slice(0, max - 1)}…`, cut: true };
  return { text, cut };
}

/** `artifacts.designChanges`: the counts and the text an agent reads. */
export async function designChangesCommand(store: DesignChangesStore, input: { id: string; from: number; to?: number | undefined }, opts: { max?: number } = {}) {
  const c = await designChanges(store, input.id, input.from, input.to);
  const { text, cut } = formatDesignChanges(c, opts);
  return { from: c.from, to: c.to, ...(c.notKept !== undefined ? { notKept: c.notKept } : {}), versions: c.to - c.from, files: c.files.length, added: c.added, removed: c.removed, text, cut };
}
