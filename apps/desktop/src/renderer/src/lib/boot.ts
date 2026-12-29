import { connectAccounts, useAccounts } from '../stores/accounts';
import { connectAutopilot, useAutopilot } from '../stores/autopilot';
import { connectLanding, useLanding } from '../stores/landing';
import { connectSchedules, useSchedules } from '../stores/schedules';
import { connectAgents, conversationArtifact, useAgents } from '../stores/agents';
import { connectArchive } from '../stores/archive';
import { connectCli, useCli } from '../stores/cli';
import { connectAgy } from '../stores/agy';
import { connectCodex } from '../stores/codex';
import { connectExtensionHosts } from '../stores/extensionHosts';
import { connectProjects, useProjects } from '../stores/projects';
import { connectPrAvailability } from '../stores/prAvailability';
import { connectScope, useScope } from '../stores/scope';
import { connectSettings, useSettings } from '../stores/settings';
import { connectSetup, useSetup } from '../stores/setup';
import { artifactReportOnScreen, connectNotifications, dismissPromptToasts, promptOnScreen, retireStaleToasts, type ToastView } from '../stores/ui';
import { useRouter } from '../stores/router';
import { PUSH_OPEN_HASH } from '@oide/protocol';
import { invokeOr, isNotImplemented, oide } from './bridge';
import { connectAppMenu } from './appMenu';
import { connectCommands, registerCoreCommands } from './coreCommands';
import { connectExtensions } from '../extensions/store';
import { connectKeybindings } from './keybindings';
import { connectTelemetry } from './telemetry';
import { connectStartView } from '../screens/Wall/startView';
import { useWall } from '../screens/Wall/wallState';
import { connectOpenFiles } from '../screens/Files/filesStore';
import { connectArtifactOpenRequests, openArtifactAgent } from '../screens/Artifacts/openArtifactAgent';
import { connectVideoTakeToasts } from '../screens/Artifacts/exportDesign';
import { connectUiOpenRequests } from './uiOpen';
import { connectOrchestrator, useOrchestrator } from '../stores/orchestrator';
import { connectVault, useVault } from '../stores/vault';
import { isWebMode } from './web/bridge';
import { connectPushAlerts, connectPushOpens } from './web/push';
import { SETUP_STEPS } from './setup/steps';
import { connectShortcutStatus } from './voice/shortcutStatus';
import { connectVoiceSetup } from './voice/voiceSetup';

/**
 * Dev only (Vite HMR). A hot update that re-runs a store module (an edit to it or to anything it
 * imports, such as `packages/protocol`) gives every component a new, empty store, while
 * `startStores()` ran once and keeps loading and feeding the old one. The Wall then said "No agents
 * yet" with agents still running in main (2026-11-25). This module imports every store it wires,
 * so it is the HMR boundary for all of them: reload the page, and `startStores()` rehydrates from
 * main (`agents.list`, `agents.events`), like the reload after a renderer crash.
 */
if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
}

/** Agent summaries stream while agents work; one `usage.summary` per this window is plenty. */
export const USAGE_REFRESH_DEBOUNCE_MS = 2_000;

/**
 * The status bar's counts (sessions, worktrees, subagents, projects) are derived live from the
 * agents and projects stores. `usage.summary` adds what the renderer cannot count (tokens today,
 * the last rate-limit reset); it is refreshed when agents or projects change (debounced), and once
 * just after local midnight, when "today" rolls over without any event. No fixed-interval polling.
 */
export function connectUsage(refresh: () => Promise<unknown>, debounceMs = USAGE_REFRESH_DEBOUNCE_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, debounceMs);
  };
  let midnight: ReturnType<typeof setTimeout> | undefined;
  const armMidnight = () => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    midnight = setTimeout(() => {
      void refresh();
      armMidnight();
    }, next.getTime() - now.getTime());
  };
  armMidnight();
  const offs = [oide.on('agents.summary', schedule), oide.on('agents.removed', schedule), oide.on('agents.archived', schedule), oide.on('projects.changed', schedule)];
  return () => {
    if (timer) clearTimeout(timer);
    if (midnight) clearTimeout(midnight);
    offs.forEach((off) => off());
  };
}

/** Whether the window already shows this agent's permission prompt, so its toast would only repeat it. */
export function agentPromptOnScreen(agentId: string): boolean {
  const a = useAgents.getState().byId[agentId];
  const artifactId = conversationArtifact(a);
  return promptOnScreen(agentId, {
    route: useRouter.getState().route as ToastView['route'],
    scope: useScope.getState().scope,
    projectId: a?.projectId,
    tiles: useWall.getState().view === 'active',
    ...(artifactId ? { artifactId } : {}),
    ...(a?.kind === 'orchestrator' ? { orchestratorPanel: useOrchestrator.getState().panel !== 'closed' } : {}),
  });
}

/**
 * What Open on an agent's toast does, for agents with no tile on the Wall: an artifact agent's opens its artifact's
 * Agent panel, the orchestrator's its own panel. A video export session (ADR 0052) is on the Wall: its toasts open
 * Focus like any agent's.
 */
export function toastOpenFor(agentId: string): (() => void) | undefined {
  const a = useAgents.getState().byId[agentId];
  if (a?.kind === 'orchestrator') return () => useOrchestrator.getState().openPanel();
  const artifactId = conversationArtifact(a);
  return artifactId ? () => openArtifactAgent(artifactId, agentId) : undefined;
}

/** The orchestrator's panel opened (its button, a notification): it shows the prompt, so the prompt's toast goes. */
export function connectOrchestratorToasts(): () => void {
  return useOrchestrator.subscribe((s, prev) => {
    if (prev.panel !== 'closed' || s.panel === 'closed') return;
    for (const a of Object.values(useAgents.getState().byId)) if (a?.kind === 'orchestrator') dismissPromptToasts(a.id);
  });
}

/** The first paint waits at most this long for main to say whether setup opens by itself. */
export const FIRST_SETUP_WAIT_MS = 2_000;

async function openFirstSetup(): Promise<void> {
  // A tap on a notification opened this page: `connectPushOpens` goes to its screen.
  const taken = isWebMode() && location.hash.startsWith(PUSH_OPEN_HASH);
  if (!(await useSetup.getState().claimOpen(taken))) return;
  const left = () => void useSetup.getState().update({ left: true }).catch(() => undefined);
  const { route, back, replace } = useRouter.getState();
  // Main answered late, and the person went somewhere meanwhile.
  if (route.screen !== 'wall' || back.length) return left();
  replace('setup', { step: SETUP_STEPS[0] });
  // The screen records this itself, but not when it is left before it has loaded (a file opened just now) or after it failed.
  const off = useRouter.subscribe((s) => {
    if (s.route.screen === 'setup') return;
    off();
    left();
  });
}

/**
 * The very first start opens on setup (ADR 0070, wiki setup.md › Opening by itself). Called before anything is drawn, so
 * the empty Agents screen never shows first; a main that does not answer holds the window up for a moment only.
 */
export function beforeFirstPaint(): Promise<unknown> {
  const opening = openFirstSetup().catch((err: unknown) => console.warn('[oide] could not ask whether setup opens', err));
  return Promise.race([opening, new Promise((r) => setTimeout(r, FIRST_SETUP_WAIT_MS))]);
}

/** E2E only: main says so when `OIDE_E2E_SETUP` names a step, which an installed oIDE never reads. */
async function openSetupForTests(): Promise<void> {
  const info = await invokeOr('app.info', undefined, null);
  if (info?.openSetup) useRouter.getState().replace('setup', { step: info.openSetup });
}

/**
 * Subscribes every store to main's events, then loads initial state. Called once from App, and
 * again after a reload (also the automatic one after a renderer crash): main keeps every agent
 * running, so `agents.list` and the events from the database rebuild the same picture.
 * Commands that main does not implement yet resolve to empty state (no console errors).
 */
export function startStores(): () => void {
  const quiet = (p: Promise<unknown>) =>
    p.catch((err: unknown) => {
      if (!isNotImplemented(err)) console.warn('[oide] initial load failed', err);
    });

  const offs = [
    connectAgents(),
    connectArchive(),
    connectProjects(),
    connectScope(),
    connectSettings(),
    connectSetup(),
    connectStartView(),
    connectCli(),
    connectAgy(),
    connectCodex(),
    connectAccounts(),
    connectAutopilot(),
    connectLanding(),
    connectPrAvailability(),
    connectSchedules(),
    connectExtensionHosts(),
    connectVault(),
    connectNotifications(
      agentPromptOnScreen,
      (agentId) => artifactReportOnScreen(conversationArtifact(useAgents.getState().byId[agentId]), { route: useRouter.getState().route as ToastView['route'] }),
      toastOpenFor,
    ),
    connectOrchestratorToasts(),
    connectArtifactOpenRequests(),
    // The orchestrator's ui_open (ADR 0059): main checked the ids; the window routes there.
    connectUiOpenRequests(),
    // The screen a tap on a notification of the web server opens (ADR 0069), and alerts that are over.
    ...(isWebMode() ? [connectPushOpens(), connectPushAlerts()] : []),
    // The orchestrator's top bar button and panel (ADR 0059): its status, countdowns and drive state.
    connectOrchestrator(),
    // Voice setup: the one offer of both on-device models and its progress line (wiki voice-in.md).
    connectVoiceSetup(),
    // Whether push to talk works from other apps: the warning when another app holds its shortcut.
    connectShortcutStatus(),
    connectKeybindings(),
    connectUsage(() => Promise.all([quiet(useCli.getState().refreshUsage()), quiet(useAccounts.getState().refresh())])),
    // A needs-permission toast goes as soon as its prompt is answered (here, on the tile, or in Focus).
    useAgents.subscribe((s, prev) => {
      if (s.byId !== prev.byId || s.loaded !== prev.loaded) retireStaleToasts(s.byId, s.loaded);
    }),
    // A video export agent's takes and failures (exportDesign.ts): Take 2 of <title> saved, Show in folder.
    connectVideoTakeToasts(),
    registerCoreCommands(),
    connectCommands(),
    connectAppMenu(),
    connectExtensions(),
    connectTelemetry(),
    // Files opened from the file manager, the command line or the macOS Dock.
    connectOpenFiles(),
  ];

  void quiet(useSettings.getState().load());
  void quiet(useSetup.getState().refresh());
  void quiet(openSetupForTests());
  void quiet(useScope.getState().load());
  void quiet(useProjects.getState().load());
  // Retries with backoff by itself and keeps `loadError` for the Wall while it fails.
  void quiet(useAgents.getState().load());
  void quiet(useCli.getState().detect());
  void quiet(useCli.getState().refreshUsage());
  void quiet(useAccounts.getState().refresh());
  void quiet(useAutopilot.getState().refresh());
  void quiet(useLanding.getState().refresh());
  void quiet(useSchedules.getState().refresh());
  void quiet(useVault.getState().refresh());

  return () => offs.forEach((off) => off());
}
