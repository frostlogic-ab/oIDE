import type { PeerInfo } from './types.js';

/** Limits of `peers` (ADR 0049): short enough to be cheap on every call of every agent. */
export const PEERS_LIMITS = {
  /** A note: one line, cut to this many characters. */
  note: 200,
  /** Files listed per peer (main cuts there; the rest is "+N more"). */
  files: 40,
  /** The whole answer, in UTF-8 bytes. */
  outputBytes: 3072,
  /** A title or card title in the answer. */
  title: 80,
} as const;

export const NO_PEERS = 'No other agents are working in this project.';

/** A note as stored: one line (whitespace and control characters folded), cut to PEERS_LIMITS.note. */
export function cleanPeerNote(note: string): string {
  const line = note.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...line].slice(0, PEERS_LIMITS.note).join('');
}

function cut(s: string, max: number): string {
  const chars = [...s.replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

/**
 * The plain-text answer of `peers`: one block per peer, the ones that change the caller's files first,
 * and within a block the shared files first (marked `*`). Kept under PEERS_LIMITS.outputBytes: the
 * headers come first, then the shared files, then each peer gets a fair share of what is left for its
 * other files; whatever does not fit is "+N more".
 */
export function formatPeers(peers: readonly PeerInfo[], notes: ReadonlyMap<string, string>, own?: { note?: string }): string {
  const cap = PEERS_LIMITS.outputBytes;
  const head: string[] = [];
  if (own?.note) head.push(`Your note, shown to your peers: ${own.note}`);
  if (!peers.length) return [...head, NO_PEERS].join('\n');
  const ordered = [...peers].sort((a, b) => b.overlapping - a.overlapping);
  const sharing = ordered.filter((p) => p.overlapping > 0).length;
  head.push(
    `${ordered.length} other agent${ordered.length === 1 ? '' : 's'} in this project${sharing ? `, ${sharing} changing files you change too (marked *)` : ''}. Changed files are against each one's base, uncommitted edits included.`,
  );
  const headers = ordered.map((p) => {
    const lines = [`\n"${cut(p.title, PEERS_LIMITS.title)}" (${p.agentId}, ${p.status})${p.cardTitle ? `, card "${cut(p.cardTitle, PEERS_LIMITS.title)}"` : ''}`];
    const note = notes.get(p.agentId);
    if (note) lines.push(`  Note: ${note}`);
    lines.push(p.total ? `  ${p.total} changed file${p.total === 1 ? '' : 's'}${p.overlapping ? `, ${p.overlapping} also changed by you` : ''}:` : '  No changed files yet.');
    return lines.join('\n');
  });
  const out: string[] = [head.join('\n')];
  let used = bytes(out[0]!);
  // Room kept for a last "+N more agents" line, and per peer for its own "+N more" line.
  const reserve = 64;
  const moreLine = 24;
  const fileLine = (f: { path: string; overlap: boolean }) => `  ${f.overlap ? '*' : ' '} ${f.path}`;
  const cost = (line: string) => bytes(line) + 1;
  let shown = 0;
  // Headers first, each with room for its first shared file: a peer that does not fit is left out (counted at the end).
  for (const [i, h] of headers.entries()) {
    const first = ordered[i]!.files.find((f) => f.overlap);
    const c = cost(h) + moreLine + (first ? cost(fileLine(first)) : 0);
    if (used + c > cap - reserve) break;
    used += c;
    shown++;
  }
  let pool = cap - reserve - used;
  const listed: string[][] = ordered.slice(0, shown).map(() => []);
  // Then the shared files (the first of each peer is already paid for), then a fair share of the rest each.
  for (let i = 0; i < shown; i++) {
    let first = true;
    for (const f of ordered[i]!.files.filter((x) => x.overlap)) {
      const line = fileLine(f);
      if (!first) {
        if (cost(line) > pool) break;
        pool -= cost(line);
      }
      first = false;
      listed[i]!.push(line);
    }
  }
  for (let i = 0; i < shown; i++) {
    const share = Math.floor(pool / (shown - i));
    let spent = 0;
    for (const f of ordered[i]!.files.filter((x) => !x.overlap)) {
      const line = fileLine(f);
      if (spent + cost(line) > share) break;
      listed[i]!.push(line);
      spent += cost(line);
    }
    pool -= spent;
  }
  for (let i = 0; i < shown; i++) {
    const p = ordered[i]!;
    const lines = [headers[i]!, ...listed[i]!];
    if (p.total > listed[i]!.length) lines.push(`  +${p.total - listed[i]!.length} more`);
    out.push(lines.join('\n'));
  }
  const left = ordered.length - shown;
  if (left > 0) out.push(`\n+${left} more agent${left === 1 ? '' : 's'} not shown.`);
  return out.join('\n');
}
