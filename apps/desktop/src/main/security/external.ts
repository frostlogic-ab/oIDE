/**
 * Allow-list for URLs oIDE opens in the system browser (shell.openExternal, links, window.open).
 * Only https. A host matches when it equals an entry or is a subdomain of it.
 * Services may add hosts at runtime (e.g. the git service adds the host of a project's remote so
 * "Open PR" works for self-hosted forges).
 */
const DEFAULT_HOSTS = [
  'github.com',
  // Not githubusercontent.com: anyone can host content there (SEC-20).
  'gitlab.com',
  'bitbucket.org',
  'claude.ai',
  'anthropic.com',
  'claude.com',
  'npmjs.com',
  'modelcontextprotocol.io',
  'oide.dev',
  'getoide.com',
];

/**
 * Single pages on hosts that are not allowed as a whole (they host other people's content or
 * redirect links, e.g. producthunt.com/r/..., or other people's invites, e.g. discord.gg). Exact host and path; any query string is fine.
 */
const EXACT_PAGES: ReadonlyArray<{ host: string; path: string }> = [
  // oIDE's Product Hunt page (the Wall's promo card).
  { host: 'www.producthunt.com', path: '/products/oide' },
  { host: 'producthunt.com', path: '/products/oide' },
  // oIDE's Discord community invite (the Wall's promo card); not other servers' invites.
  { host: 'discord.gg', path: '/CNJC7vt9K5' },
  // git's download page (New project, when git is not installed).
  { host: 'git-scm.com', path: '/downloads' },
  // How to install the Antigravity CLI (Settings › Antigravity, `AGENT_CLI_INSTALL`).
  { host: 'antigravity.google', path: '/docs/cli' },
];

/**
 * Hosts allowed exactly, without their subdomains (other people's content lives on those):
 * `www.figma.com` for "Open in Figma" on a design imported from a Figma frame (ADR 0047).
 */
const EXACT_HOSTS: ReadonlySet<string> = new Set(['www.figma.com']);

const extraHosts = new Set<string>();

export function allowExternalHost(host: string): void {
  extraHosts.add(host.toLowerCase());
}

export function isAllowedExternalUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (EXACT_PAGES.some((p) => p.host === host && p.path === url.pathname) && !url.port) return true;
  if (EXACT_HOSTS.has(host) && !url.port) return true;
  for (const allowed of [...DEFAULT_HOSTS, ...extraHosts]) {
    if (host === allowed || host.endsWith('.' + allowed)) return true;
  }
  return false;
}
