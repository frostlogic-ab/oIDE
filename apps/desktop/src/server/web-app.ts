import WORKER_SOURCE from './push-worker.js?raw';
import icon256 from '../../build/icons/256x256.png?inline';
import icon512 from '../../build/icons/512x512.png?inline';

/**
 * What makes the page an app a phone can add to its home screen, which an iPhone wants before it allows notifications
 * (ADR 0069): the manifest, its icons and the service worker (push-worker.js). Bundled into the server, so the desktop
 * app has none of it.
 */

const MANIFEST = {
  id: '/',
  name: 'oIDE',
  short_name: 'oIDE',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#0E1013',
  theme_color: '#0B0D10',
  icons: [
    { src: '/icon-256.png', sizes: '256x256', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
  ],
};

/** In the page's head. `use-credentials`: without it the browser asks for the manifest without the proxy's password. */
export const WEB_APP_HEAD = '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />\n    <link rel="apple-touch-icon" href="/icon-256.png" />\n    <meta name="theme-color" content="#0B0D10" />';

const png = (dataUrl: string) => ({ body: Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'), type: 'image/png' });

/** Path → file. `csp`: the worker's own policy, as strict as it can be; it only loads the notification's icon. */
export const WEB_APP_FILES: Readonly<Record<string, { body: string | Buffer; type: string; csp?: string }>> = {
  '/manifest.webmanifest': { body: JSON.stringify(MANIFEST), type: 'application/manifest+json; charset=utf-8' },
  '/push-worker.js': { body: WORKER_SOURCE, type: 'text/javascript; charset=utf-8', csp: "default-src 'none'; img-src 'self'" },
  '/icon-256.png': png(icon256),
  '/icon-512.png': png(icon512),
};
