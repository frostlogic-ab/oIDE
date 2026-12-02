import type { ConflictHotspot } from '@oide/protocol';

/**
 * Conflict hotspots (ADR 0038 amendment 2026-12-02): the files that conflicted most often over the last 30
 * days when oIDE merged main into an agent's branch (keep branches current, local landing) or an agent's
 * branch into main. Kept in the local kv store, one row per file and conflict; local only, never sent
 * (telemetry has counts, never paths). Shown under Usage › Flow so a team can act on them.
 */

export const CONFLICT_FILES_KEY = 'merge.conflictFiles';
export const HOTSPOT_DAYS = 30;
const DAY_MS = 86_400_000;
/** Rows kept at most (oldest dropped first). */
const MAX_ROWS = 5000;
/** Files noted per conflict at most. */
const MAX_FILES = 200;
const SHOWN = 10;

/** One file in one conflict: project, path, when, and whether oIDE kept both sides (`k`). */
export interface ConflictFileRow {
  p: string;
  f: string;
  at: number;
  k?: 1;
}

interface Kv {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

function rows(kv: Kv): ConflictFileRow[] {
  const raw = kv.get<unknown>(CONFLICT_FILES_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is ConflictFileRow => !!r && typeof r === 'object' && typeof r.p === 'string' && typeof r.f === 'string' && typeof r.at === 'number');
}

/** Note the files of one conflict. Rows older than the window, and past the cap, go. */
export function noteConflictFiles(kv: Kv, projectId: string, files: readonly string[], keptBoth: boolean, now: number): void {
  if (!files.length) return;
  const since = now - (HOTSPOT_DAYS + 1) * DAY_MS;
  const fresh = [...new Set(files)].slice(0, MAX_FILES).map((f): ConflictFileRow => ({ p: projectId, f: f.slice(0, 1000), at: now, ...(keptBoth ? { k: 1 as const } : {}) }));
  const kept = rows(kv).filter((r) => r.at >= since);
  kv.set(CONFLICT_FILES_KEY, [...kept, ...fresh].slice(-MAX_ROWS));
}

/** The files that conflicted most often since `since`, most first (then most recent). */
export function conflictHotspots(list: readonly ConflictFileRow[], since: number, projects: ReadonlyArray<{ id: string; name: string }>): ConflictHotspot[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const by = new Map<string, { projectId: string; path: string; count: number; keptBoth: number; lastAt: number }>();
  for (const r of list) {
    if (r.at < since) continue;
    const key = `${r.p}\0${r.f}`;
    let h = by.get(key);
    if (!h) by.set(key, (h = { projectId: r.p, path: r.f, count: 0, keptBoth: 0, lastAt: 0 }));
    h.count++;
    if (r.k) h.keptBoth++;
    h.lastAt = Math.max(h.lastAt, r.at);
  }
  return [...by.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.path.localeCompare(b.path))
    .slice(0, SHOWN)
    .map((h) => ({ path: h.path, count: h.count, keptBoth: h.keptBoth, lastAt: h.lastAt, ...(names.has(h.projectId) ? { projectId: h.projectId, project: names.get(h.projectId)! } : {}) }));
}

/** `conflictHotspots` over the stored rows and the last 30 days. */
export function storedHotspots(kv: Kv, now: number, projects: ReadonlyArray<{ id: string; name: string }>): ConflictHotspot[] {
  return conflictHotspots(rows(kv), now - HOTSPOT_DAYS * DAY_MS, projects);
}
