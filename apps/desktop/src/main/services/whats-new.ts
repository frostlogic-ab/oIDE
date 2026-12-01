import type { ReleaseNotes, WhatsNew } from '@oide/protocol';

/**
 * What's new after an update (docs/wiki/pages/whats-new.md).
 *
 * The build bundles the repository's CHANGELOG.md (release-please writes it in the release pull
 * request, together with the version bump, so the tag a release is built from always has its own
 * section). On start, main compares the running version with the last one the user ran (kept in the
 * `ui_state` table): after an update the first window shows the changelog of every version in
 * between, until the user closes it. A fresh install records its version and shows nothing.
 */

/** Injected by electron-vite / the web server build (`define`) from CHANGELOG.md; absent in tests. */
declare const __OIDE_CHANGELOG__: string | undefined;

export function bundledChangelog(): string {
  return typeof __OIDE_CHANGELOG__ === 'string' ? __OIDE_CHANGELOG__ : '';
}

/** `ui_state` key: the last version that ran and whose What's new was seen (or skipped). */
export const LAST_VERSION_KEY = 'whats-new.last-version';
/** More versions than this are left out (oldest first); the full changelog link covers them. */
export const MAX_RELEASES = 20;

export interface ParsedChangelog {
  releases: ReleaseNotes[];
  /** `https://github.com/<owner>/<repo>` from the version headings' compare links. */
  repoUrl?: string;
}

// `## [0.11.0](https://github.com/o/r/compare/v0.10.0...v0.11.0) (2026-11-30)`, `## 0.1.0 (2026-01-01)`
const HEADING = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\(([^)\s]+)\))?(?:\s+\((\d{4}-\d{2}-\d{2})\))?\s*$/;
// ` ([4c87d86](https://github.com/o/r/commit/4c87…))`: commit links say nothing to a reader.
const COMMIT_LINK = /\s*\(\[[0-9a-f]{7,40}\]\([^)\s]*\)\)/g;

/** Splits release-please's CHANGELOG.md into one entry per version, newest first as in the file. */
export function parseChangelog(md: string): ParsedChangelog {
  const releases: ReleaseNotes[] = [];
  let repoUrl: string | undefined;
  let cur: { version: string; date?: string; lines: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const markdown = cur.lines
      .join('\n')
      .replace(COMMIT_LINK, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (markdown) releases.push({ version: cur.version, ...(cur.date ? { date: cur.date } : {}), markdown });
    cur = null;
  };
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.startsWith('## ')) {
      flush();
      const m = HEADING.exec(line);
      if (!m) continue;
      cur = { version: m[1]!, ...(m[3] ? { date: m[3] } : {}), lines: [] };
      repoUrl ??= /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/compare\//.exec(m[2] ?? '')?.[1];
    } else if (line.startsWith('# ')) {
      flush();
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  flush();
  return { releases, ...(repoUrl ? { repoUrl } : {}) };
}

/** Semantic version order (`1.2.3` > `1.2.3-beta.2` > `1.2.3-beta.1`); unparsable versions sort first. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim());
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4]?.split('.') ?? [] } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export interface WhatsNewOptions {
  currentVersion: string;
  /** CHANGELOG.md text (`bundledChangelog()` in the app). */
  changelog: string;
  kv: { get(key: string): unknown; set(key: string, value: unknown): void };
  /**
   * True when this profile was used before (projects, an answered privacy question). Profiles from
   * before What's new existed have no last version; this tells an update apart from a fresh install.
   */
  usedBefore: () => boolean;
  /** Telemetry `whats_new_closed`. */
  onClosed?: (e: { via: 'button' | 'dismissed' | 'changelog'; releases: number }) => void;
}

export class WhatsNewService {
  private pending: WhatsNew | null;

  constructor(private readonly o: WhatsNewOptions) {
    this.pending = this.compute();
  }

  /** What the dialog shows this run, or null. The same answer for every window until it is closed. */
  get(): WhatsNew | null {
    return this.pending;
  }

  /** The user closed the dialog: record the running version so it never comes back for it. */
  seen(via: 'button' | 'dismissed' | 'changelog'): void {
    const was = this.pending;
    this.o.kv.set(LAST_VERSION_KEY, this.o.currentVersion);
    this.pending = null;
    if (was) this.o.onClosed?.({ via, releases: was.releases.length });
  }

  private compute(): WhatsNew | null {
    const current = this.o.currentVersion;
    const stored = this.o.kv.get(LAST_VERSION_KEY);
    const last = typeof stored === 'string' ? stored : undefined;
    const record = () => {
      this.o.kv.set(LAST_VERSION_KEY, current);
      return null;
    };
    if (last === undefined && !this.o.usedBefore()) return record();
    // Same version, or a downgrade: nothing new to tell.
    if (last !== undefined && compareVersions(last, current) >= 0) return last === current ? null : record();
    const { releases, repoUrl } = parseChangelog(this.o.changelog);
    // Unknown previous version (a profile from before this feature): only the running version's notes.
    const between = releases
      .filter((r) => (last === undefined ? r.version === current : compareVersions(r.version, last) > 0 && compareVersions(r.version, current) <= 0))
      .sort((a, b) => compareVersions(b.version, a.version));
    if (!between.length) return record();
    return {
      version: current,
      ...(last !== undefined ? { previousVersion: last } : {}),
      releases: between.slice(0, MAX_RELEASES),
      truncated: between.length > MAX_RELEASES,
      ...(repoUrl ? { changelogUrl: `${repoUrl}/blob/main/CHANGELOG.md` } : {}),
    };
  }
}
