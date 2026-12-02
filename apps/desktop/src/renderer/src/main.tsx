import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import './styles/app.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installFallbackBridge, oide } from './lib/bridge';
import { keymap } from './lib/keymap';
import { installWebBridge, isWebMode } from './lib/web/bridge';

async function boot() {
  // Web mode (ADR 0025): a page served by the oIDE web server talks to it over HTTP.
  installWebBridge();
  // Dev only: a plain browser (no preload) gets the in-memory mock bridge. Dead code in builds.
  if (import.meta.env.DEV && !window.oide) {
    const { createMockBridge } = await import('./lib/mock');
    installFallbackBridge(createMockBridge());
    console.info('[oide] running with the mock bridge (no Electron preload found)');
    // `?settings=<section>[&anchor=<block>&project=<id>]` opens Settings there (dev screenshots).
    const q = new URLSearchParams(location.search);
    const section = q.get('settings');
    if (section) {
      const { useRouter } = await import('./stores/router');
      const anchor = q.get('anchor') as import('./stores/router').SettingsAnchor | null;
      const projectId = q.get('project');
      useRouter.getState().replace('settings', { section, ...(anchor ? { anchor } : {}), ...(projectId ? { projectId } : {}) });
    }
    // `?review=<agentId>` opens Review on that agent, `?usage=30d` the Usage screen (dev screenshots).
    const reviewOf = q.get('review');
    const usage = q.get('usage');
    if (reviewOf || usage) {
      const { useRouter } = await import('./stores/router');
      if (reviewOf) useRouter.getState().replace('review', { agentId: reviewOf });
      else if (usage === '7d' || usage === '30d' || usage === '1y') useRouter.getState().replace('usage', { range: usage });
    }
    // `&bottom` scrolls the Usage screen to its end (the Flow card) once it has loaded.
    if (usage && q.has('bottom')) setTimeout(() => document.querySelector('[data-testid="usage-scroll"]')?.scrollTo({ top: 1e6 }), 800);
  }
  // Web mode: shortcuts follow the browser's OS (a Mac user on a Linux server keeps Cmd), not the server's.
  keymap.setPlatform(isWebMode() ? /Mac|iPhone|iPad/i.test(navigator.platform) : oide.platform === 'darwin');
  keymap.attach(window);

  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
