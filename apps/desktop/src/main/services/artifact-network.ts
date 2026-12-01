import { ArtifactHost, type ArtifactHostScope, type Settings } from '@oide/protocol';

/**
 * CSP for artifact previews: inline scripts/styles of the artifact itself, and no network except the
 * web hosts the user allowed for it (ADR 0032; `hosts`, each as `https://<host>` on the default port,
 * for scripts, styles, images, fonts, media and fetch). With no hosts: no network at all.
 * `'self'` (not the whole `oide-artifact:` scheme) so one artifact cannot load another's scripts
 * (SEC-18). WebRTC is not covered by CSP; the session's WebRTC policy turns it off (hardening.ts).
 * `'unsafe-eval'` because claude.ai design exports (`*.dc.html` + `_runtime/support.js`) compile
 * their component with `new Function`; inline scripts already run, so it grants nothing new inside
 * the sandboxed, opaque-origin frame (ADR 0015). The app's own CSP stays eval-free.
 * `sandbox allow-scripts` repeats the iframe's sandbox on the page itself, so a page loaded as a
 * top-level document (the hidden window that snapshots grid thumbnails) is just as confined: an
 * opaque origin with no storage, dialogs, popups, forms or top navigation. Frames, workers, forms and
 * `<base>` stay off whatever the user allowed.
 */
export function artifactCsp(hosts: readonly string[] = []): string {
  // Only well-formed host names reach a policy: a stray space or `;` could otherwise add a directive.
  const web = [...new Set(hosts)].filter((h) => ArtifactHost.safeParse(h).success).map((h) => ` https://${h}`).join('');
  return (
    `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'self'${web}; style-src 'unsafe-inline' 'self'${web}; ` +
    `img-src 'self' data: blob:${web}; font-src 'self' data:${web}; media-src 'self' data: blob:${web}; connect-src ${web ? web.trim() : "'none'"}; ` +
    "frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'"
  );
}

/** The policy of a preview with no web hosts allowed: no network at all. */
export const ARTIFACT_CSP = artifactCsp();

/**
 * Which web hosts each artifact preview may load assets from (ADR 0032). Previews have no network by
 * default; when CSP blocks a request, the page's reporter (`__oide/net.js`) names the host to the
 * Artifacts screen, which asks the user: Allow once, Always allow, or Deny.
 *
 * - `always` grants live in `settings.artifacts.allowedHosts` and apply to every artifact.
 * - `once` grants live here in memory, per artifact, until the view that asked closes
 *   (`artifacts.forgetOnceHosts`) or oIDE quits.
 * - Deny is the renderer's alone: that view stops asking about the host; nothing changes here.
 *
 * Main serves each preview page with `cspFor(id)`, and (desktop) lets exactly `allHosts()` past the
 * session's no-network proxy (hardening.ts `setPreviewHosts`), so a grant opens both locks and only
 * for that host. Listeners hear the union whenever it changes.
 */
export interface ArtifactNetworkSettings {
  get(): Pick<Settings, 'artifacts'>;
  update(patch: Record<string, unknown>): unknown;
  onChange(fn: (s: Pick<Settings, 'artifacts'>) => void): () => void;
}

/** Hosts one artifact may hold `once` grants for at a time (a page cannot grow this without the user, but bound it anyway). */
const MAX_ONCE_HOSTS = 100;

export class ArtifactNetwork {
  private readonly once = new Map<string, Set<string>>();
  private readonly listeners = new Set<(hosts: string[]) => void>();
  private last: string;
  private readonly off: () => void;

  constructor(private readonly settings: ArtifactNetworkSettings) {
    this.last = this.key();
    // Settings › Privacy removing a host (or any other settings change) may change the union.
    this.off = settings.onChange(() => this.changed());
  }

  /** Hosts every artifact may reach (`always`). */
  alwaysHosts(): string[] {
    return this.settings.get().artifacts.allowedHosts.filter((h) => ArtifactHost.safeParse(h).success);
  }

  /** Hosts this artifact's preview may reach now. */
  hostsFor(id: string): string[] {
    return [...new Set([...this.alwaysHosts(), ...(this.once.get(id) ?? [])])].sort();
  }

  /** Every host some preview may reach now (what the desktop proxy lets through). */
  allHosts(): string[] {
    const all = new Set(this.alwaysHosts());
    for (const set of this.once.values()) for (const h of set) all.add(h);
    return [...all].sort();
  }

  /** The CSP to serve this artifact's pages with. */
  cspFor(id: string): string {
    return artifactCsp(this.hostsFor(id));
  }

  allow(id: string, host: string, scope: ArtifactHostScope): void {
    const h = ArtifactHost.parse(host);
    if (scope === 'always') {
      const list = this.settings.get().artifacts.allowedHosts;
      if (!list.includes(h)) this.settings.update({ artifacts: { allowedHosts: [...list, h].sort() } });
      // An "always" host needs no "once" grant of its own any more.
      this.once.get(id)?.delete(h);
    } else {
      const set = this.once.get(id) ?? new Set<string>();
      if (!set.has(h) && set.size >= MAX_ONCE_HOSTS) throw new Error('Too many sites allowed for this preview. Close it and open it again.');
      set.add(h);
      this.once.set(id, set);
    }
    this.changed();
  }

  forgetOnce(id: string): void {
    if (this.once.delete(id)) this.changed();
  }

  /** Called with the new union of hosts whenever it changes. */
  onChange(fn: (hosts: string[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose(): void {
    this.off();
    this.listeners.clear();
    this.once.clear();
  }

  private key(): string {
    return this.allHosts().join(',');
  }

  private changed(): void {
    const next = this.key();
    if (next === this.last) return;
    this.last = next;
    const hosts = this.allHosts();
    for (const l of this.listeners) l([...hosts]);
  }
}
