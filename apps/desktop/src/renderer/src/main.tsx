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
    // `?settings=<section>[&anchor=<block>&project=<id>]` opens Settings there (dev screenshots).
    const q = new URLSearchParams(location.search);
    // `?review=<agentId>&compare=1`: that review gets screenshots and a linked design (Compare with design).
    const compareAgent = q.get('compare') ? q.get('review') : null;
    const mock = createMockBridge();
    installFallbackBridge(compareAgent ? (await import('./lib/mock/compareDemo')).withCompareDemo(mock, compareAgent) : mock);
    console.info('[oide] running with the mock bridge (no Electron preload found)');
    const section = q.get('settings');
    if (section) {
      const { useRouter } = await import('./stores/router');
      const anchor = q.get('anchor') as import('./stores/router').SettingsAnchor | null;
      const projectId = q.get('project');
      useRouter.getState().replace('settings', { section, ...(anchor ? { anchor } : {}), ...(projectId ? { projectId } : {}) });
    }
    // `?review=<agentId>` and `?usage=<range>` open Review or Usage (dev screenshots).
    const review = q.get('review');
    const usage = q.get('usage');
    if (review || usage) {
      const { useRouter } = await import('./stores/router');
      if (review) useRouter.getState().replace('review', { agentId: review });
      else useRouter.getState().replace('usage', { range: usage as import('@oide/protocol').UsageRange });
    }
    // `?screen=source-control` opens Source control (dev screenshots).
    const screenName = q.get('screen');
    if (screenName === 'source-control') {
      const { useRouter } = await import('./stores/router');
      useRouter.getState().replace('source-control');
    }
    // `?artifact=<id>[&card=<card id>]` opens that artifact (a board, say, on that card) in Artifacts; `&open=0`
    // selects it in the grid with its detail pane instead (dev screenshots).
    const artifactId = q.get('artifact');
    if (artifactId) {
      const { useRouter } = await import('./stores/router');
      const cardId = q.get('card');
      useRouter.getState().replace('artifacts', { artifactId, open: q.get('open') !== '0', ...(cardId ? { cardId } : {}) });
      // `&previewSize=mobile` (fit, desktop, tablet, mobile, or a Custom 1440 / 375x667) and `&landscape=1`
      // pick a design Preview's Size.
      const size = q.get('previewSize');
      if (size) {
        const { usePreviewSizes } = await import('./screens/Artifacts/previewSizeStore');
        const { parsePreviewDims } = await import('./screens/Artifacts/model');
        const landscape = q.get('landscape') === '1';
        const custom = parsePreviewDims(size);
        if (size === 'fit' || size === 'desktop' || size === 'tablet' || size === 'mobile') usePreviewSizes.getState().setSizing(artifactId, { size, landscape });
        else if (custom) usePreviewSizes.getState().setSizing(artifactId, { size: 'custom', custom, landscape });
      }
      // `&view=canvas` (preview, canvas, code) opens a design on that view.
      const view = q.get('view');
      if (view === 'preview' || view === 'canvas' || view === 'code') {
        const { useArtifactFeedback } = await import('./screens/Artifacts/feedbackStore');
        useArtifactFeedback.getState().setView(view);
      }
    }
    // `&click=<aria-label>` clicks that button once it renders, e.g. to open a dialog (dev screenshots).
    const click = q.get('click');
    if (click) {
      const started = Date.now();
      const tick = () => {
        const el = document.querySelector<HTMLElement>(`button[aria-label="${CSS.escape(click)}"]:not(:disabled)`);
        if (el) el.click();
        else if (Date.now() - started < 5000) setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    }
    // `&radio=<label>` picks that option of a radio group (a View switch, say: `&radio=Variations`) once it renders, then `&click`;
    // several labels, comma-separated, are picked in turn (`&radio=Compare,Difference`) (dev screenshots).
    const radios = q.get('radio')?.split(',').filter(Boolean) ?? [];
    if (radios.length) {
      let started = Date.now();
      const tick = () => {
        const label = radios[0];
        const el = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent?.trim() === label);
        if (el) {
          el.click();
          radios.shift();
          started = Date.now();
          if (radios.length) setTimeout(tick, 300);
        } else if (Date.now() - started < 5000) setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    }
    // `&scroll=<data-testid>` scrolls that block into view once it renders (dev screenshots).
    const scroll = q.get('scroll');
    if (scroll) {
      const started = Date.now();
      const tick = () => {
        const el = document.querySelector(`[data-testid="${CSS.escape(scroll)}"]`);
        if (el) el.scrollIntoView({ block: 'center' });
        else if (Date.now() - started < 5000) setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    }
    // `&settingsSearch=<query>` types a query in Search settings and presses Enter (dev screenshots).
    const settingsSearch = q.get('settingsSearch');
    if (settingsSearch) {
      const started = Date.now();
      const tick = () => {
        const el = document.querySelector<HTMLInputElement>('#sset');
        if (!el) {
          if (Date.now() - started < 5000) setTimeout(tick, 100);
          return;
        }
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, settingsSearch);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), 50);
      };
      setTimeout(tick, 100);
    }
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
