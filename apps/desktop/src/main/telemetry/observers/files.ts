import { countBucket, type ScriptRunner, type SearchResultsEvent } from '@oide/protocol';
import { capOldest, emptySearch, type ObserverContext, type ObserverSection, type SearchAgg } from './state.js';

/** Files: quick open, content search and replace, tree management, Run, discard. Never paths, names or queries. */

/** One `file_search_used` per run of queries (typing in quick open fires one query per keystroke). */
export function closeSearch(ctx: ObserverContext, kind: 'name' | 'content'): void {
  const s = ctx.state.search[kind];
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  if (!s.queries) return;
  ctx.emit('file_search_used', {
    kind,
    results: countBucket(s.results),
    queries: Math.min(s.queries, 10_000),
    ...(s.regex !== undefined ? { regex: s.regex } : {}),
    ...(s.engine ? { engine: s.engine } : {}),
  });
  ctx.state.search[kind] = emptySearch();
}

function noteSearch(
  ctx: ObserverContext,
  kind: 'name' | 'content',
  results: number,
  extra: { regex?: boolean; engine?: SearchAgg['engine'] } = {},
): void {
  const s = ctx.state.search[kind];
  s.queries++;
  s.results = results;
  if (extra.regex !== undefined) s.regex = extra.regex;
  if (extra.engine) s.engine = extra.engine;
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => closeSearch(ctx, kind), ctx.options.searchIdleMs ?? 4_000);
  (s.timer as { unref?: () => void }).unref?.();
}

export const files: ObserverSection = {
  name: 'files',
  commands: {
    'files.findByName': (ctx, { output }) => {
      noteSearch(ctx, 'name', (output as { results?: unknown[] }).results?.length ?? 0);
    },
    'files.searchContent': (ctx, { input }) => {
      // Counted when its final batch arrives (`files.searchResults` below).
      const i = input as { searchId: string; isRegex?: boolean };
      ctx.state.contentSearches.set(i.searchId, !!i.isRegex);
      capOldest(ctx.state.contentSearches, 100);
    },
    'files.replace': (ctx, { input, output }) => {
      const results = (output as { results?: Array<{ status: string }> }).results ?? [];
      ctx.emit('file_search_used', {
        kind: 'replace',
        results: countBucket(results.filter((r) => r.status === 'replaced').length),
        queries: 1,
        regex: !!(input as { isRegex?: boolean }).isRegex,
      });
    },
    // Files tree management: the action only (never a path or name).
    'files.create': (ctx, { input }) => {
      ctx.emit('file_managed', { action: (input as { kind: string }).kind === 'dir' ? 'create_folder' : 'create_file' });
    },
    'files.rename': (ctx) => {
      ctx.emit('file_managed', { action: 'rename' });
    },
    'files.delete': (ctx) => {
      ctx.emit('file_managed', { action: 'delete' });
    },
    'files.copy': (ctx, { input }) => {
      const i = input as { fromRoot: string; toRoot: string; move?: boolean };
      ctx.emit('file_managed', { action: i.move ? 'move' : 'copy', crossCheckout: i.fromRoot !== i.toRoot });
    },
    'files.discardChanges': (ctx, { output }) => {
      const o = output as { reverted: number; against: 'head' | 'branch' };
      ctx.emit('file_changes_discarded', { files: countBucket(o.reverted), checkout: o.against === 'branch' ? 'worktree' : 'main' });
    },
    // Files › Run: the runner only (never the script name or its command line).
    'terminal.runScript': (ctx, { output }) => {
      ctx.emit('script_run', { runner: (output as { script: { runner: ScriptRunner } }).script.runner });
    },
  },
  emitted: {
    'files.searchResults': (ctx, payload) => {
      const r = payload as SearchResultsEvent;
      const { contentSearches } = ctx.state;
      if (!r.done || !contentSearches.has(r.searchId)) return;
      const regex = contentSearches.get(r.searchId);
      contentSearches.delete(r.searchId);
      if (r.cancelled) return;
      const matches = r.stats?.matches ?? r.files.reduce((n, f) => n + f.matches.length, 0);
      noteSearch(ctx, 'content', matches, {
        ...(regex !== undefined ? { regex } : {}),
        ...(r.stats?.engine ? { engine: r.stats.engine } : {}),
      });
    },
  },
};
