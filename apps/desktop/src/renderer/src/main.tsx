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
import { beforeFirstPaint } from './lib/boot';
import { followBackSteps } from './lib/backStep';
import { installFallbackBridge, oide } from './lib/bridge';
import { keymap } from './lib/keymap';
import { followVisualViewport } from './lib/viewport';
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
    // `?setup=<step>` (how, agents, voice, suggested, vault, project, finish) opens first-run setup on that step (dev screenshots).
    const { SETUP_PAGES } = await import('./lib/setup/steps');
    const setupPage = SETUP_PAGES.find((p) => p === q.get('setup'));
    if (setupPage) {
      const { useRouter } = await import('./stores/router');
      useRouter.getState().replace('setup', { step: setupPage });
    }
    // `?focus=<agentId>` opens Focus on that agent (dev screenshots; `a-invoice` gets a card and a to-do list).
    const focus = q.get('focus');
    if (focus) {
      const { useRouter } = await import('./stores/router');
      useRouter.getState().replace('focus', { agentId: focus });
    }
    // `?review=<agentId>` and `?usage=<range>` open Review or Usage (dev screenshots).
    const review = q.get('review');
    const usage = q.get('usage');
    if (review || usage) {
      const { useRouter } = await import('./stores/router');
      if (review) useRouter.getState().replace('review', { agentId: review });
      else useRouter.getState().replace('usage', { range: usage as import('@oide/protocol').UsageRange });
    }
    // `?orchestrator=...&panel=open|pinned` opens the orchestrator's panel (dev screenshots; lib/mock/orchestrator.ts).
    const orchestratorPanel = q.get('panel');
    if (orchestratorPanel === 'open' || orchestratorPanel === 'pinned') {
      const { useOrchestrator } = await import('./stores/orchestrator');
      useOrchestrator.setState({ panel: orchestratorPanel });
    }
    // `?orchestrator=working&drive=driving|paused` shows drive mode's banner (dev screenshots).
    const drive = q.get('drive');
    if (drive === 'driving' || drive === 'paused') {
      const { useOrchestrator } = await import('./stores/orchestrator');
      useOrchestrator.getState().apply({ kind: 'drive', state: drive });
    }
    // `?orchestrator=idle&voice=listening|speaking[&level=0.6]` shows the top bar circle in that voice look (dev screenshots).
    const voice = q.get('voice');
    if (voice === 'listening' || voice === 'speaking') {
      const [{ useOrchestrator }, { useVoiceIn }] = await Promise.all([import('./stores/orchestrator'), import('./lib/voice/voiceIn')]);
      const level = Number(q.get('level')) || 0;
      const started = Date.now();
      // Once the button is there: the voice controller clears the level as it mounts.
      const tick = () => {
        if (!document.querySelector('[data-orchestrator-ui] button[data-look]')) {
          if (Date.now() - started < 5000) setTimeout(tick, 100);
          return;
        }
        // The listening look follows the voice session (VoicePillHost), so the session listens too.
        if (voice === 'listening') useVoiceIn.setState({ state: 'listening', level });
        useOrchestrator.getState().setVoice(voice, level);
      };
      setTimeout(tick, 100);
    }
    // `?focus=<agentId>` opens that agent in Focus (dev screenshots; `&video=demo` for a video export session,
    // `&command=<id>` for one of its background commands).
    const focusAgent = q.get('focus');
    if (focusAgent) {
      const { useRouter } = await import('./stores/router');
      const commandId = q.get('command');
      useRouter.getState().replace('focus', commandId ? { agentId: focusAgent, commandId } : { agentId: focusAgent });
    }
    // `?screen=source-control` opens Source control (dev screenshots).
    const screenName = q.get('screen');
    if (screenName === 'source-control') {
      const { useRouter } = await import('./stores/router');
      useRouter.getState().replace('source-control');
    }
    // `?screen=usage[&range=30d]` opens the Usage screen (dev screenshots).
    if (screenName === 'usage') {
      const { useRouter } = await import('./stores/router');
      const range = q.get('range');
      useRouter.getState().replace('usage', range === '30d' || range === '1y' ? { range } : {});
    }
    // `?screen=autopilot[&node=review | &edge=checks-build][&runs=1][&run=<agentId>][&through=review][&changes=1 | &linecompare=1][&scope=<projectId>]`
    // opens the Autopilot screen, with a stage or a send-back edge selected, or its Runs tab on a run or a stage, for
    // one project's scope (dev screenshots).
    if (screenName === 'autopilot') {
      const { useRouter } = await import('./stores/router');
      const scope = q.get('scope');
      if (scope) await (await import('./stores/scope')).useScope.getState().setScope(scope as import('@oide/protocol').Scope);
      const { LineNode } = await import('@oide/protocol');
      const node = LineNode.safeParse(q.get('node'));
      const edge = q.get('edge');
      const through = LineNode.safeParse(q.get('through'));
      const runId = q.get('run');
      const runs = q.get('runs') === '1' || runId || through.success ? { tab: 'runs' as const, ...(runId ? { runId } : {}), ...(through.success ? { through: through.data } : {}) } : {};
      // `&changes=1` opens the Changes tab; `&linecompare=1` compares the newest change before and after.
      let changes = {};
      if (q.get('linecompare') === '1') {
        const [{ oide }, { changeKey }] = await Promise.all([import('./lib/bridge'), import('./screens/Autopilot/changes')]);
        const list = await oide.invoke('autopilot.lineChanges', {}).catch(() => []);
        changes = { tab: 'changes' as const, ...(list[0] ? { change: changeKey(list[0]) } : {}) };
      } else if (q.get('changes') === '1') changes = { tab: 'changes' as const };
      useRouter.getState().replace('autopilot', { ...(edge ? { edge } : node.success ? { node: node.data } : {}), ...runs, ...changes });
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
      // `&draft=<text>` keeps unsaved edits of the artifact's entry (`&entry=<file>`, default index.html) to
      // open on, as if typed before (dev screenshots of what unsaved edits change).
      const draftText = q.get('draft');
      if (draftText !== null) {
        const { useArtifactDrafts } = await import('./screens/Artifacts/draftStore');
        useArtifactDrafts.getState().set(artifactId, { baseVersion: 1, baseContent: '', baseline: '', entry: q.get('entry') ?? 'index.html', draft: draftText });
      }
      // `&attach=<id>,<id>` puts those artifacts in the Agent panel's start composer (Attach artifact);
      // `&start=<text>` then starts the conversation with them (dev screenshots of the chips and the first message).
      const attach = q.get('attach');
      if (attach) {
        const { setFirstMessageDraft } = await import('./screens/Focus/composerDrafts');
        const metas = await Promise.all(attach.split(',').map(async (id) => (await mock.invoke('artifacts.get', { id })).meta));
        const startText = q.get('start');
        if (startText === null) setFirstMessageDraft(artifactId, { text: '', items: [], sketches: {}, artifacts: metas });
        else {
          const { useArtifactFeedback } = await import('./screens/Artifacts/feedbackStore');
          const agent = await mock.invoke('artifacts.startAgent', { id: artifactId, text: startText, context: metas.map((m) => ({ kind: 'artifact' as const, id: m.id, title: m.title })) });
          useArtifactFeedback.getState().selectConversation(artifactId, agent.id);
        }
      }
      // `&view=canvas` (preview, canvas, code) opens a design on that view.
      const view = q.get('view');
      if (view === 'preview' || view === 'canvas' || view === 'code') {
        const { useArtifactFeedback } = await import('./screens/Artifacts/feedbackStore');
        useArtifactFeedback.getState().setView(view);
      }
    }
    // `?research=1[&project=<id>]` opens Research with an agent… as the Command bar does (dev screenshots).
    if (q.get('research') === '1') {
      const { openResearch } = await import('./screens/Artifacts/Research/researchStore');
      openResearch({ source: 'command_bar', projectId: q.get('project') ?? undefined });
    }
    // `&click=<aria-label>` clicks that button once it renders, e.g. to open a dialog; several `&click`s run
    // in order (a variation's Comment, then More actions), then `&menuitem=<label start>` picks that item
    // of the open menu (dev screenshots).
    const clicks = q.getAll('click');
    const menuitem = q.get('menuitem');
    if (clicks.length || menuitem) {
      const steps: Array<() => HTMLElement | undefined> = [
        ...clicks.map((label) => () => document.querySelector<HTMLElement>(`button[aria-label="${CSS.escape(label)}"]:not(:disabled)`) ?? undefined),
        ...(menuitem ? [() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.startsWith(menuitem))] : []),
      ];
      let started = Date.now();
      const tick = () => {
        const el = steps[0]?.();
        if (el) {
          el.click();
          steps.shift();
          started = Date.now();
        }
        if (steps.length && Date.now() - started < 5000) setTimeout(tick, 100);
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
  followVisualViewport();
  followBackSteps();
  await beforeFirstPaint();

  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
