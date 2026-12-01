import { ArtifactHost } from '@oide/protocol';

/**
 * Proxy of the default session (the app window, artifact previews and extension panels; the
 * updater has its own session). SEC-33: `disable_non_proxied_udp` still lets WebRTC reach a TURN
 * server over TCP (checked on Electron 45: a sandboxed iframe connected to `turn:…?transport=tcp`),
 * and CSP does not cover WebRTC, so a preview or panel could send data anywhere. Every non-loopback
 * connection of this session therefore goes to a proxy that does not exist and fails. Loopback
 * (the dev server, Browser preview's localhost frames) is bypassed implicitly by Chromium. Nothing
 * the window shows may load remote content anyway (CSP), so this blocks no feature. The one exception
 * is artifact previews: hosts the user allowed them to load from are let through (`setPreviewHosts`,
 * ADR 0032).
 */
export const NO_NETWORK_PROXY = { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '' } as const;

/**
 * ADR 0032: the proxy settings with the web hosts the user allowed artifact previews to load from
 * let through (exact host names, comma separated; no wildcards). The preview's CSP still decides
 * which artifact may reach which of them; this only stops the proxy from failing those requests.
 */
export function previewProxy(hosts: readonly string[]): { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string } {
  const safe = hosts.filter((h) => ArtifactHost.safeParse(h).success);
  return { ...NO_NETWORK_PROXY, proxyBypassRules: [...new Set(safe)].sort().join(',') };
}
