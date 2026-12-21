import { app } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hardenApp } from '../src/main/security/hardening.js';
import { capturePublicPage, closeCaptureWindows } from '../src/main/services/page-capture-window.js';
import { cleanWebPage } from '../src/main/services/page-capture.js';

const outDir = process.env.WEBCHECK_OUT!;
const cases: Array<[string, string]> = [
  ['plain', 'https://example.com/'],
  ['redirect', 'https://wikipedia.org/'],
  ['script', 'https://excalidraw.com/'],
  ['public-name-to-loopback', 'https://localtest.me/'],
  ['http', 'http://example.com/'],
];
app.whenReady().then(async () => {
  await hardenApp({ isAppUrl: () => false, dev: false });
  mkdirSync(outDir, { recursive: true });
  const results: unknown[] = [];
  for (const [name, url] of cases) {
    const t = Date.now();
    const r = await capturePublicPage({ url, width: 1280, height: 800, fullPage: false });
    const ms = Date.now() - t;
    if (r.ok) {
      writeFileSync(join(outDir, `${name}.png`), r.png);
      const page = cleanWebPage(r.page, url);
      results.push({ name, url, ok: true, ms, width: r.width, height: r.height, final: page.url, title: page.title, textChars: page.text.length, textHead: page.text.slice(0, 160), links: page.links.length, firstLinks: page.links.slice(0, 3) });
    } else results.push({ name, url, ok: false, ms, reason: r.reason, message: r.message });
  }
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  closeCaptureWindows();
  app.exit(0);
});
