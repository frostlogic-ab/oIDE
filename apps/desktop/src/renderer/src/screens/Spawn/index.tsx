/**
 * Spawn an agent (docs/wiki/raw/design/Spawn.dc.html), rendered as a dialog over the Wall
 * (`overlay: true` in screens/registry.tsx). Page: docs/wiki/pages/screen-spawn.md.
 *
 * Builds a protocol `AgentSpec` (spawnModel.buildSpec, Zod-validated), calls `agents.spawn`, then
 * returns to the Wall with the new tile(s) highlighted. Controls the detected CLI lacks are hidden.
 *
 * Minimize (next to ×) docks the dialog as a tab in the status bar (stores/spawnDock.ts) and returns
 * to the previous screen; AppFrame's SpawnHost keeps this component mounted, hidden, so the draft
 * survives until the tab restores it (or opening Spawn again does).
 *
 * On a phone it covers the visible window, one column, with Spawn agent at full width in the footer.
 */
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { AGENT_PROVIDER_LABELS, DEFAULT_ACCOUNT, AGY_DEFAULT_MODEL as AGY_DEFAULT, CODEX_DEFAULT_MODEL, MODEL_FAMILIES, KNOWN_MODEL_VERSIONS, type AgentProvider, type ModelFamily, type PermissionMode, type ScheduleSpecInput, type Technique } from '@oide/protocol';
import { Badge, Button, Checkbox, Dialog, Icon, IconButton, Kbd, SegmentedControl, Select, TextArea, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, isMac, oide } from '../../lib/bridge';
import { useBackStep } from '../../lib/backStep';
import { usePhone, useTouch } from '../../lib/phone';
import { useKeymapScope } from '../../lib/useKeymap';
import { useAccounts } from '../../stores/accounts';
import { useAgents } from '../../stores/agents';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useCli } from '../../stores/cli';
import { useProjects } from '../../stores/projects';
import { openNewProject } from '../../stores/newProject';
import { navigate, useRouter, type ScreenParams } from '../../stores/router';
import { setDockedSpawn, useSpawnDock } from '../../stores/spawnDock';
import { SIGN_IN_GROUP, useTerminals } from '../../stores/terminals';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';
import { trackCliNotice, trackSpawnDock } from '../../lib/telemetry';
import { claudeProblem, cliProblem } from '../../lib/cliReady';
import { useProjectExtensions } from '../../extensions/useProjectExtensions';
import { highlightTiles } from '../Wall/wallState';
import { CardRadioGroup } from './components/CardRadioGroup';
import { useAttachments } from '../../components/Attachments';
import { ContextChips } from './components/ContextChips';
import { CliNotReady, openCliPath } from '../../components/CliNotReady';
import { OnceTip } from '../../components/OnceTip';
import { ScheduleDialog } from '../../components/ScheduleDialog';
import { useSchedules } from '../../stores/schedules';
import {
  CUSTOM_PREFIX,
  EFFORTS,
  MAX_ATTEMPTS,
  MODE_OPTIONS,
  PRESET_HINTS,
  accountOptions,
  accountResetHint,
  STRATEGY_OPTIONS,
  WORK_IN_OPTIONS,
  applyVersions,
  startModeFor,
  availableEfforts,
  availableStrategies,
  buildSpec,
  codexOffered,
  defaultExtensions,
  defaultModelFor,
  defaultTechniques,
  extensionRisk,
  familyOf,
  hasFeature,
  initialForm,
  matchPreset,
  modelFor,
  modesFor,
  presetsOf,
  slotRows,
  slotVersion,
  slotsFromStrategy,
  strategySummary,
  type SlotKey,
  type SpawnField,
  type SpawnForm,
  type StrategyKind,
} from './spawnModel';

/** The Spawn dialog's tips come one at a time: Add context first (800 ms, ContextChips.tsx), then these. */
const SPAWN_TIP_DELAY_MS = { workIn: 1200, minimize: 1600 } as const;

const LBL = 'text-[12px] font-semibold text-ink-2';

function closeToWall() {
  const { back, goBack, replace } = useRouter.getState();
  if (back[back.length - 1]?.screen === 'wall') goBack();
  else replace('wall');
}

function cancel() {
  const { back, goBack, navigate: nav } = useRouter.getState();
  if (back.length) goBack();
  else nav('wall');
}

export default function SpawnScreen() {
  const route = useRouter((s) => s.route);
  /** On the Spawn route; otherwise minimized to the status bar dock (hidden, still mounted). */
  const visible = route.screen === 'spawn';
  const routeParams = visible ? route.params : null;
  // The draft's params outlive the route while minimized: restoring navigates back with them.
  const [params, setParams] = useState<ScreenParams['spawn']>(() => routeParams ?? {});
  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  const scope = useScope((s) => s.scope);
  const cli = useCli((s) => s.info);
  const agy = useAgy((s) => s.info);
  const codex = useCodex((s) => s.info);
  const accountUsage = useAccounts((s) => s.usage);

  const allowBypass = settings?.claude.allowBypass ?? false;
  const agyAllowBypass = settings?.antigravity.allowBypass ?? false;
  const codexAllowBypass = settings?.codex.allowBypass ?? false;
  const versions = settings?.models.versions ?? {};
  const customModels = settings?.models.custom ?? [];
  const presets = presetsOf(settings);

  const [form, setForm] = useState<SpawnForm>(() => initialForm({ settings, projects, scope, params, cli, agy, codex }));
  const touched = useRef(false);
  /** The user picked a mode / a model setup themselves: a project's defaults no longer replace it. */
  const modeTouched = useRef(false);
  const strategyTouched = useRef(false);
  /** The chosen project's effective defaults (`settings.forProject`: its `.oide/config.json` under trust). */
  const [projectDefaults, setProjectDefaults] = useState<{ projectId: string; defaultMode: PermissionMode; presetId: string; projectMode?: PermissionMode } | null>(null);
  const [errors, setErrors] = useState<Partial<Record<SpawnField, string>>>({});
  /** Each field's wrapper (control plus its error text), and the form-level error line: the first error is brought into view. */
  const fieldEls = useRef<Partial<Record<SpawnField, HTMLElement | null>>>({});
  const fieldEl = (field: SpawnField) => (el: HTMLElement | null) => {
    fieldEls.current[field] = el;
  };
  /** Set by `showErrors`: the next render takes the person to the first error (typing in a field never does). */
  const revealPending = useRef(false);
  const showErrors = (next: Partial<Record<SpawnField, string>>) => {
    revealPending.current = true;
    setErrors(next);
  };
  useEffect(() => {
    if (!revealPending.current) return;
    revealPending.current = false;
    revealFirstError(errors, fieldEls.current);
  }, [errors]);
  const [busy, setBusy] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [techOpen, setTechOpen] = useState(false);
  const [techniques, setTechniques] = useState<Technique[]>(settings?.techniques ?? []);
  const goalRef = useRef<HTMLTextAreaElement>(null);
  /** A close / navigation waiting on "Discard this agent?" (set when the form holds work the user did). */
  const [pendingLeave, setPendingLeave] = useState<{ run: () => void } | null>(null);
  /** Screenshots pasted into the goal, files dropped on it or picked: sent with the first message. */
  const atts = useAttachments({ disabled: busy });

  // Spawn opened again while the draft was minimized (Give to an agent, Start an agent, the header
  // button): the draft comes back. An untouched draft simply follows the new params (the effect
  // below re-derives the form); one the user edited keeps its work and, for the same project, gains
  // the new context chips, the new goal if its own is empty, and the board card if it had none.
  // A route already handled (back / forward through history, the dock tab's restore) changes nothing.
  const handledParams = useRef(routeParams);
  useEffect(() => {
    if (!routeParams || routeParams === params || routeParams === handledParams.current) return;
    handledParams.current = routeParams;
    if (!touched.current) {
      setParams(routeParams);
      return;
    }
    if (routeParams.projectId && routeParams.projectId !== form.projectId) {
      toast('Your minimized draft for another project is back, unchanged. Discard it to start one for this project.', 'info');
      return;
    }
    const adoptGoal = !form.goal.trim() && !!routeParams.goal;
    const card = params.card ?? routeParams.card;
    setParams({
      ...params,
      context: mergeContext(params.context ?? [], routeParams.context ?? []),
      ...(card ? { card } : {}),
      // A goal the route filled in is not the user's work (`dirty`).
      ...(adoptGoal ? { goal: routeParams.goal } : {}),
    });
    setForm((f) => ({ ...f, context: mergeContext(f.context, routeParams.context ?? []), ...(adoptGoal ? { goal: routeParams.goal! } : {}) }));
    // Say so when the draft keeps its own goal or card over the one this opening asked for.
    const newGoal = routeParams.goal?.trim();
    const keptGoal = !!newGoal && form.goal.trim() !== '' && form.goal.trim() !== newGoal;
    const keptCard = !!routeParams.card && !!params.card && (routeParams.card.boardId !== params.card.boardId || routeParams.card.cardId !== params.card.cardId);
    if (keptGoal || keptCard) {
      const what = keptGoal && keptCard ? 'goal and board card' : keptGoal ? 'goal' : 'board card';
      toast(`Your minimized draft is back and keeps its own ${what}. Discard it to start from the new one.`, 'info');
    }
    // `params` and `form` are read, not tracked: only a new route should merge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeParams]);

  // Back on the Spawn route (the dock tab, opening Spawn again, history): the dock tab goes away.
  useEffect(() => {
    if (!visible || !useSpawnDock.getState().docked) return;
    trackSpawnDock('restore');
    setDockedSpawn(null);
  }, [visible]);

  // Settings / projects may arrive after the dialog opened (cold start): re-derive until the user
  // edits. The project's own defaults (mode, preset) apply too, unless the user already chose them.
  // An edited draft without a project (none was open) takes one as soon as there is one; one that has a project keeps it.
  useEffect(() => {
    setForm((prev) => {
      const forProject = (id: string) =>
        projectDefaults?.projectId === id ? { defaultMode: projectDefaults.defaultMode, presetId: projectDefaults.presetId, ...(projectDefaults.projectMode ? { projectMode: projectDefaults.projectMode } : {}) } : undefined;
      if (!touched.current) {
        const base = initialForm({ settings, projects, scope, params, cli, agy, codex });
        const pd = forProject(base.projectId);
        const next = pd ? initialForm({ settings, projects, scope, params, cli, agy, codex, projectDefaults: pd }) : base;
        // Keep what the async loaders below already filled in.
        return {
          ...next,
          techniques: Object.keys(prev.techniques).length ? prev.techniques : next.techniques,
          extensions: next.projectId === prev.projectId ? prev.extensions : next.extensions,
        };
      }
      const projectId = prev.projectId || initialForm({ settings, projects, scope, params, cli, agy, codex }).projectId;
      const f = projectId === prev.projectId ? prev : { ...prev, projectId };
      const pd = forProject(f.projectId);
      if (!pd || (modeTouched.current && strategyTouched.current)) return f;
      const next = initialForm({ settings, projects, scope, params, cli, agy, codex, projectDefaults: pd });
      return {
        ...f,
        ...(modeTouched.current ? {} : { mode: startModeFor(f.provider, settings, cli, pd) }),
        ...(strategyTouched.current ? {} : { kind: next.kind, slots: next.slots, customPicked: false }),
      };
    });
  }, [settings, projects, scope, params, cli, agy, codex, projectDefaults]);

  // "Pick a project." goes away once the draft has one, also when it was not picked by hand.
  useEffect(() => {
    if (form.projectId) setErrors((e) => (e.projectId ? { ...e, projectId: undefined } : e));
  }, [form.projectId]);

  // Techniques and defaults: global + the project's .oide/ (config.json, techniques.json).
  useEffect(() => {
    let cancelled = false;
    const projectId = form.projectId;
    const load = projectId
      ? invokeOr('settings.forProject', { projectId }, null).then((d) => {
          if (!d) return invokeOr('settings.techniques', { projectId }, settings?.techniques ?? []);
          if (!cancelled) setProjectDefaults({ projectId, defaultMode: d.defaultMode, presetId: d.presetId, ...(d.projectMode ? { projectMode: d.projectMode } : {}) });
          return d.techniques;
        })
      : invokeOr('settings.techniques', {}, settings?.techniques ?? []);
    void load.then(
      (list) => {
        if (cancelled) return;
        setTechniques(list);
        setForm((f) => ({ ...f, techniques: { ...defaultTechniques(list), ...pick(f.techniques, list.map((t) => t.id)) } }));
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [form.projectId, settings]);

  // Extension tools offered to this agent, defaulting to the ones on for the project. None until they are known (or
  // when they can't be read): the agent then gets every extension on for the project.
  const { data: projectExtensions } = useProjectExtensions(form.projectId);
  // Starts from the last selection (settings.spawn.lastExtensions); choices made in this dialog stay.
  const lastExtensions = settings?.spawn?.lastExtensions;
  const extTouched = useRef(false);
  useEffect(() => {
    setForm((f) => {
      if (projectExtensions && projectExtensions.projectId !== f.projectId) return f;
      // Choices made in this dialog outlive the read for another project.
      if (!projectExtensions && extTouched.current) return f;
      const next = projectExtensions ? defaultExtensions(projectExtensions.installed, projectExtensions.on, lastExtensions) : {};
      return { ...f, extensions: extTouched.current ? { ...next, ...pick(f.extensions, Object.keys(next)) } : next };
    });
  }, [projectExtensions, form.projectId, lastExtensions]);

  const update = (patch: Partial<SpawnForm>) => {
    touched.current = true;
    if ('mode' in patch) modeTouched.current = true;
    if ('kind' in patch || 'slots' in patch || 'customPicked' in patch) strategyTouched.current = true;
    if ('extensions' in patch) extTouched.current = true;
    setForm((f) => ({ ...f, ...patch }));
    setErrors((e) => {
      const next = { ...e };
      for (const k of Object.keys(patch)) delete next[(k === 'kind' || k === 'slots' ? 'strategy' : k) as SpawnField];
      delete next.form;
      return next;
    });
  };
  const setSlot = (key: SlotKey, patch: Partial<SpawnForm['slots'][SlotKey]>) => update({ slots: { ...form.slots, [key]: { ...form.slots[key], ...patch } }, customPicked: false });

  const antigravity = form.provider === 'antigravity';
  const codexAgent = form.provider === 'codex';
  // Antigravity and Codex agents (ADR 0030, ADR 0040): their own CLI's model, sign-in and worktree.
  const other = form.provider !== 'claude';
  // Another CLI is offered once it was found (Codex: and not signed out), or when the form already picked it.
  const showProvider = Boolean(agy?.found) || codexOffered(codex) || other;
  // Known problems only: a CLI still being looked for, or whose sign-in nobody confirmed yet, may start an agent. A
  // custom lead model uses no Claude sign-in; without extra accounts the agent runs on the CLI's own.
  const claudeAccount = form.slots.lead.model.startsWith(CUSTOM_PREFIX) ? null : settings?.accounts.list.length ? form.account : DEFAULT_ACCOUNT;
  const problem = antigravity ? cliProblem('antigravity', agy) : codexAgent ? cliProblem('codex', codex) : claudeProblem(cli, claudeAccount, accountUsage);
  const problemRef = useRef<HTMLDivElement>(null);
  /** The sign-in dialog is open, over this one. */
  const signingIn = useTerminals((s) => Boolean(s.groups[SIGN_IN_GROUP]?.active));
  // The notice took the focused button with it (the CLI works now): go on with the goal, once the sign-in dialog closed.
  const hadProblem = useRef(false);
  useEffect(() => {
    if (problem) hadProblem.current = true;
    else if (hadProblem.current && !signingIn) {
      hadProblem.current = false;
      if (visible && document.activeElement === document.body) goalRef.current?.focus();
    }
  }, [problem, signingIn, visible]);
  const modes = modesFor(form.provider, settings, cli);
  const strategies = availableStrategies(cli);
  const efforts = availableEfforts(cli);
  const focus = form.customPicked ? 'custom' : matchPreset(form.kind, form.slots, presets);
  // Antigravity gets oIDE's MCP servers (and extension tools) through ACP session/new; Codex through thread/start.
  const toolsSupported = other || hasFeature(cli, 'mcp-config');
  const agyModels = agy?.models ?? [];
  const codexModels = codex?.models ?? [];
  /** Switch the agent CLI: its own default mode (unless picked), never the project folder for Antigravity. */
  const setProvider = (provider: AgentProvider) => {
    if (provider === form.provider) return;
    const pd = projectDefaults?.projectId === form.projectId ? projectDefaults : undefined;
    const nextModes = modesFor(provider, settings, cli);
    // The mode set here is the CLI's own start mode, not the user's pick: switching back later restores that CLI's
    // own default, and the project's defaults keep applying (update() below would count it as picked).
    const picked = modeTouched.current;
    update({
      provider,
      // A mode the user picked carries over when the other CLI offers it; else that CLI's own start mode.
      mode: modeTouched.current && nextModes.includes(form.mode) ? form.mode : startModeFor(provider, settings, cli, pd),
      ...(provider !== 'claude' && form.workIn === 'project-folder' ? { workIn: 'worktree-from-main' as const } : {}),
    });
    modeTouched.current = picked;
  };
  const offeredExtensions = (projectExtensions?.installed ?? []).filter((e) => e.id in form.extensions);

  // Work the user put in: a goal they typed, context they added, attachments. A goal or context the
  // route pre-filled (Spawn from an artifact or a retry) is still on its source, so it is not lost.
  const dirty =
    (form.goal.trim() !== '' && form.goal.trim() !== (params.goal ?? '').trim()) ||
    !sameContext(form.context, params.context ?? []) ||
    atts.attachments.length > 0;
  /** Runs `action` now, or after the user confirms discarding what they entered. */
  const leave = (action: () => void) => {
    // Mid-spawn there is nothing to cancel: `agents.spawn` runs on in main, so closing would only hide
    // the agents that still appear, and any error with them. Stay until it settles.
    if (busy) return;
    if (dirty) setPendingLeave({ run: action });
    else action();
  };

  /** Save as schedule…: the spec Spawn would start, checked first; the rule comes from the dialog. */
  const [scheduleSpec, setScheduleSpec] = useState<ScheduleSpecInput | null>(null);

  const submit = async () => {
    // Ctrl+Enter while the schedule or sign-in dialog is open must not start an agent now.
    if (busy || atts.busy || pendingLeave || scheduleSpec || signingIn) return;
    // It would only fail: take the person to the notice with the fix. The draft stays as it is.
    if (problem) {
      trackCliNotice(problem, 'spawn', 'spawn_stopped');
      problemRef.current?.scrollIntoView?.({ block: 'nearest' });
      problemRef.current?.focus({ preventScroll: true });
      return;
    }
    const res = buildSpec(form, { allowBypass, agyAllowBypass, codexAllowBypass, customModels, ...(settings ? { accounts: settings.accounts } : {}), techniqueOrder: techniques.map((t) => t.id) });
    if (!res.ok) {
      showErrors(res.errors);
      return;
    }
    setBusy(true);
    try {
      const created = await oide.invoke('agents.spawn', atts.attachments.length ? { ...res.spec, attachments: atts.attachments } : res.spec);
      const agents = useAgents.getState();
      for (const a of created) agents.applySummary(a);
      // Started from a board card (Start an agent): the card shows its agents and their status.
      if (params.card && created.length) {
        const { boardId, cardId } = params.card;
        void oide
          .invoke('artifacts.boardApply', { id: boardId, ops: created.map((a) => ({ op: 'link_agent' as const, cardId, agentId: a.id })) })
          .catch((err) => toast(`The agent started, but the card could not be linked to it: ${ipcErrorMessage(err)}`, 'warning'));
      }
      void useSettings
        .getState()
        .update({
          ...(other ? {} : { models: { lastUsedStrategy: res.spec.strategy } }),
          ...(toolsSupported && Object.keys(form.extensions).length ? { spawn: { lastExtensions: form.extensions } } : {}),
        })
        .catch(() => {});
      const sc = useScope.getState().scope;
      if (sc !== 'all' && sc !== res.spec.projectId) void useScope.getState().setScope(res.spec.projectId);
      closeToWall();
      highlightTiles(created.map((a) => a.id));
    } catch (err) {
      showErrors({ form: `Could not spawn: ${ipcErrorMessage(err)}` });
      setBusy(false);
    }
  };

  /** Save as schedule…: checks the form as Spawn would, then opens the rule dialog. */
  const saveAsSchedule = () => {
    if (busy || atts.busy || pendingLeave) return;
    const res = buildSpec(form, { allowBypass, agyAllowBypass, codexAllowBypass, customModels, ...(settings ? { accounts: settings.accounts } : {}), techniqueOrder: techniques.map((t) => t.id) });
    if (!res.ok) {
      showErrors(res.errors);
      return;
    }
    if (res.spec.mode === 'bypassPermissions') {
      showErrors({ mode: 'A schedule never runs in Bypass: it runs with nobody watching. Pick another mode.' });
      return;
    }
    if (atts.attachments.length) {
      showErrors({ form: 'Attachments are not saved with a schedule. Remove them, or put what the agent needs in the goal.' });
      return;
    }
    if (res.spec.workIn !== 'worktree-from-main' || (res.spec.attempts ?? 1) > 1 || res.spec.baseRef) {
      showErrors({ form: 'Each scheduled run is one agent in a new worktree from main. Set Work in to a new worktree from main and Parallel attempts to 1.' });
      return;
    }
    const { provider, projectId, title, autoTitle, goal, context, mode, strategy, customModel, accountId, techniques: tech, extensions: ext, extensionsOnly } = res.spec;
    setErrors({});
    setScheduleSpec({ ...(provider ? { provider } : {}), projectId, title, ...(autoTitle ? { autoTitle } : {}), goal, context, mode, strategy, ...(customModel ? { customModel } : {}), ...(accountId ? { accountId } : {}), techniques: tech, extensions: ext, ...(extensionsOnly ? { extensionsOnly } : {}) });
  };

  // On a phone the dialog is the screen: the browser's Back closes what is on top, and asks before typed work is lost.
  const phone = usePhone();
  const touch = useTouch();
  useBackStep(visible && (phone || touch), () => {
    // Sign-in and Sketch lie over Spawn and close with their own buttons.
    if (signingIn || atts.sketching) return;
    if (pendingLeave) setPendingLeave(null);
    else if (scheduleSpec) setScheduleSpec(null);
    else leave(cancel);
  });

  useKeymapScope('spawn', { 'composer.send': () => void submit() }, { modal: true, enabled: visible || pendingLeave !== null });

  const minimizeRef = useRef<HTMLButtonElement>(null);
  const workInRef = useRef<HTMLDivElement>(null);
  /** Docks the draft as a status bar tab, so it outlives leaving Spawn. False when Spawn must stay open. */
  const dock = (): boolean => {
    if (busy || pendingLeave) return false;
    trackSpawnDock('minimize');
    setDockedSpawn({
      label: dockLabel(form.goal),
      restore: () => navigate('spawn', params),
      discard: () => leaveRef.current(() => {
        trackSpawnDock('discard');
        setDockedSpawn(null);
        // Spawn came back while the confirm was open (a mouse back / forward button): close it too.
        if (useRouter.getState().route.screen === 'spawn') cancel();
      }),
    });
    return true;
  };
  // For what leaves Spawn from outside it: the toast of a project added here.
  const dockRef = useRef(dock);
  dockRef.current = dock;
  useEffect(() => {
    useSpawnDock.setState({ dock: () => dockRef.current() });
    return () => useSpawnDock.setState({ dock: null });
  }, []);
  /** Minimize: dock the draft and go back to the screen the user came from. */
  const minimize = () => {
    if (!dock()) return;
    // Back to where the user came from; never to another Spawn route, which would show the dialog again.
    const { back, goBack } = useRouter.getState();
    const prev = back[back.length - 1];
    if (prev && prev.screen !== 'spawn') goBack();
    else navigate('wall');
  };
  // The dock's discard runs the latest `leave` (it reads the current draft for the confirmation).
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  const goalId = useId();
  const modeLbl = useId();
  const focusLbl = useId();
  const stratLbl = useId();
  const parLbl = useId();
  const toolsLbl = useId();
  const modeErr = useId();
  const strategyErr = useId();
  const attemptsErr = useId();

  const spawnLabel = form.attempts === 1 ? 'Spawn agent' : `Spawn ${form.attempts} agents`;
  const projectFolder = form.workIn === 'project-folder';
  const showAccount = !other && (settings?.accounts.list.length ?? 0) > 0 && !form.slots.lead.model.startsWith(CUSTOM_PREFIX);
  const noProjects = projects.length === 0;
  // The footer note: which CLI process the agent runs as.
  const runs = antigravity ? { cmd: 'agy acp', rest: 'in a worktree' } : codexAgent ? { cmd: 'codex app-server', rest: 'in a worktree' } : { cmd: 'claude', rest: 'CLI in its own terminal' };

  return (
    <>
      <Dialog
        open={visible}
        onClose={() => leave(cancel)}
        dismissOnScrim={false}
        title="Spawn an agent"
        position="top"
        width={720}
        className="phone:fixed phone:inset-x-0 phone:top-(--app-top) phone:h-(--app-height) phone:rounded-none phone:border-0"
        initialFocus={goalRef}
        headerActions={
          <IconButton
            ref={minimizeRef}
            icon="minimize"
            aria-label="Minimize"
            title={busy ? 'The agent is being spawned' : 'Minimize to the status bar and keep the draft'}
            size={32}
            onClick={minimize}
            disabled={busy}
          />
        }
        footer={
          // One row: the note gives way (truncates, full text on hover) so the buttons never wrap. On a phone there is no
          // note, and Spawn agent has a row of its own over the other two (one row again when the phone is turned).
          <div className="-mx-5 -my-4 px-5 py-3.5 flex-1 min-w-0 flex items-center gap-2.5 bg-panel phone:-my-2.5 phone:py-2.5 phone:flex-wrap phone:gap-2">
            <span className="phone:hidden flex-1 min-w-0 truncate text-[12px] text-ink-3" title={`Runs ${runs.cmd} ${runs.rest}`}>
              Runs <span className="font-mono text-ink-2">{runs.cmd}</span> {runs.rest}
            </span>
            <div className="contents phone:flex phone:grow phone:gap-2 phone:*:grow">
              <Button size={36} className="h-[34px]! shrink-0" onClick={() => leave(cancel)} disabled={busy} title={busy ? 'The agent is being spawned' : undefined}>
                Cancel
              </Button>
              <Button size={36} className="h-[34px]! shrink-0" onClick={saveAsSchedule} disabled={busy || atts.busy || noProjects} title="Start this agent at set times instead, while oIDE is open">
                Save as schedule…
              </Button>
            </div>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={busy || atts.busy || noProjects}
              aria-keyshortcuts={isMac() ? 'Meta+Enter' : 'Control+Enter'}
              className="h-[34px] touch:min-h-11 shrink-0 whitespace-nowrap px-4 rounded-md border-0 bg-accent text-on-accent font-semibold text-[13px] flex items-center gap-2 hover:brightness-110 disabled:opacity-50 phone:order-first phone:grow phone:shrink phone:basis-96 phone:justify-center phone:text-[14px]"
            >
              {busy ? 'Spawning…' : atts.busy ? 'Attaching…' : spawnLabel}
              <Kbd className="touch:hidden text-on-accent! border-[rgba(11,13,16,0.35)]!">{isMac() ? '⌘ ↵' : 'Ctrl ↵'}</Kbd>
            </button>
          </div>
        }
      >
        <form
          className="flex flex-col gap-[18px] px-5 py-[18px]"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          noValidate
        >
          {problem && (
            <CliNotReady
              ref={problemRef}
              problem={problem}
              where="spawn"
              // Settings is another screen: the draft waits in the status bar.
              onSetPath={(provider) => {
                if (dock()) openCliPath(provider);
              }}
            />
          )}
          {noProjects && (
            <Notice tone="warn">
              Open a project first. Agents run in a git worktree of a project.{' '}
              <button type="button" className="underline bg-transparent border-0 p-0 text-warn touch:py-3 touch:-my-3" onClick={() => openNewProject('open')}>
                New project
              </button>
            </Notice>
          )}

          {/* Goal + context */}
          <div ref={fieldEl('goal')} className="flex flex-col gap-2" {...atts.dropProps}>
            <TextArea
              ref={goalRef}
              onPaste={atts.onPaste}
              id={goalId}
              label="Goal"
              rows={3}
              resizable
              // No edge to drag by touch: the box grows with the text instead.
              className="max-h-[60vh] touch:field-sizing-content phone:min-h-[calc(5lh+22px)]! writing-low:min-h-[calc(2lh+22px)]! phone:max-h-[calc(var(--app-height)*0.5)]"
              value={form.goal}
              placeholder={atts.dragging ? 'Drop to attach' : 'What should the agent do? For example: Add a usage panel that opens from the status bar.'}
              onChange={(e) => update({ goal: e.target.value })}
              error={errors.goal}
            />
            <ContextChips value={form.context} onChange={(context) => update({ context })} projectId={form.projectId} attachments={atts} />
            {/* No single control holds the chips, so this one is announced as it appears. */}
            {errors.context && (
              <FieldError elRef={fieldEl('context')} alert>
                {errors.context}
              </FieldError>
            )}
          </div>

          {/* Agent CLI (ADR 0030, ADR 0040): shown once a second CLI (Antigravity's agy, Codex) was found. */}
          {showProvider && (
            <div className="flex flex-col gap-2">
              <span className={LBL} aria-hidden="true">
                Agent CLI
              </span>
              <SegmentedControl<AgentProvider>
                label="Agent CLI"
                variant="inset"
                size={28}
                className="self-start"
                value={form.provider}
                onChange={setProvider}
                options={[
                  { value: 'claude', label: AGENT_PROVIDER_LABELS.claude },
                  { value: 'antigravity', label: AGENT_PROVIDER_LABELS.antigravity, disabled: !agy?.found },
                  { value: 'codex', label: AGENT_PROVIDER_LABELS.codex, disabled: !codexOffered(codex) },
                ]}
              />
            </div>
          )}

          {/* Project + Work in */}
          <div className="grid grid-cols-2 phone:grid-cols-1 gap-3.5">
            <div ref={fieldEl('projectId')} className="min-w-0">
              <Select
                label="Project"
                size={36}
                surface="chrome"
                value={form.projectId}
                onChange={(e) => update({ projectId: e.target.value })}
                options={noProjects ? [{ value: '', label: 'No projects open' }] : projects.map((p) => ({ value: p.id, label: p.name }))}
                error={errors.projectId}
              />
            </div>
            <div
              ref={(el) => {
                workInRef.current = el;
                fieldEls.current.workIn = el;
              }}
              className="min-w-0"
            >
              <Select
                label="Work in"
                size={36}
                surface="chrome"
                value={form.workIn}
                onChange={(e) => update({ workIn: e.target.value as SpawnForm['workIn'] })}
                options={WORK_IN_OPTIONS.map((o) =>
                  o.value === 'project-folder' && other
                    ? { ...o, label: `${o.label} (not with ${AGENT_PROVIDER_LABELS[form.provider]})`, disabled: true }
                    : o,
                )}
                error={errors.workIn}
                hint={projectFolder ? 'Only one agent at a time can work in the project folder.' : undefined}
              />
            </div>
          </div>
          <OnceTip id="spawn.work-in" anchorRef={workInRef} when={!noProjects && !other} inDialog placement="bottom" delayMs={SPAWN_TIP_DELAY_MS.workIn} title="Where the agent works">
            A new worktree gives the agent its own branch and copy of the files, so agents never edit the same files and
            your checkout stays as it is until you merge. Project folder directly edits your checkout: one agent at a time.
          </OnceTip>
          <OnceTip id="spawn.minimize" byTouch="Minimize parks this draft at the bottom of the screen, so you can check the code or another agent and come back to it." anchorRef={minimizeRef} inDialog placement="bottom" delayMs={SPAWN_TIP_DELAY_MS.minimize} title="Need to look something up?">
            Minimize parks this draft in the status bar, so you can check the code or another agent and come back to it.
          </OnceTip>

          {/* Account: only with two or more Claude Code accounts, and not for a custom model (no Claude plan). */}
          {showAccount && settings && (
            <div ref={fieldEl('account')} className="grid grid-cols-2 phone:grid-cols-1 gap-3.5">
              <Select
                label="Account"
                size={36}
                surface="chrome"
                value={form.account}
                onChange={(e) => update({ account: e.target.value as SpawnForm['account'] })}
                options={accountOptions(settings.accounts, accountUsage)}
                error={errors.account}
                hint={[accountResetHint(accountUsage, form.account), 'The agent keeps this Claude Code account for its whole life.'].filter(Boolean).join('. ')}
              />
            </div>
          )}

          {/* Mode */}
          <div ref={fieldEl('mode')} className="flex flex-col gap-2">
            <div className="flex items-baseline gap-2.5">
              <span id={modeLbl} className={cn(LBL, 'flex-1')}>
                Mode
              </span>
              <span className="touch:hidden text-[12px] text-ink-3">Shift + Tab switches mode on a running agent</span>
            </div>
            <CardRadioGroup
              labelledBy={modeLbl}
              describedBy={errors.mode ? modeErr : undefined}
              invalid={!!errors.mode}
              value={form.mode}
              onChange={(mode) => update({ mode })}
              options={MODE_OPTIONS.filter((m) => modes.includes(m.mode)).map((m) => {
                const bypass = m.mode === 'bypassPermissions';
                return {
                  value: m.mode,
                  label: m.label,
                  desc: m.desc,
                  danger: bypass,
                };
              })}
            />
            {form.mode === 'bypassPermissions' && (
              <div role="alert" className="flex gap-2.5 items-start px-3 py-2.5 rounded-lg border border-[#6B3434] bg-[#241517] text-bad-bright text-[12.5px] leading-[1.45]">
                <Icon name="warning" size={16} className="mt-px" />
                <span>{other ? AGENT_PROVIDER_LABELS[form.provider] : 'Claude'} will not ask before running potentially dangerous commands.{' '}
                  {projectFolder ? 'It edits your checkout directly, uncommitted work included.' : 'It works in its own worktree.'} Avoid it on projects with production credentials.
                </span>
              </div>
            )}
            {errors.mode && <FieldError id={modeErr}>{errors.mode}</FieldError>}
          </div>

          {/* Models: Antigravity agents pick one agy model (its slug carries the thinking level). */}
          {antigravity ? (
            <div ref={fieldEl('strategy')} className="flex flex-col gap-2">
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <span className={cn(LBL, 'flex-1')}>Model</span>
                <NavLink onClick={() => leave(() => navigate('settings', { section: 'antigravity' }))}>Antigravity settings</NavLink>
              </div>
              <Select
                label="Antigravity model"
                hideLabel
                size={36}
                surface="chrome"
                value={form.agyModel}
                onChange={(e) => update({ agyModel: e.target.value })}
                options={[
                  { value: AGY_DEFAULT, label: 'Antigravity’s default' },
                  ...(form.agyModel !== AGY_DEFAULT && !agyModels.some((m) => m.id === form.agyModel) ? [{ value: form.agyModel, label: `${form.agyModel} (not listed by agy)` }] : []),
                  ...agyModels.map((m) => ({ value: m.id, label: m.label })),
                ]}
                error={errors.strategy}
                hint={agyModels.length ? 'The model and its thinking level. Change it later from the agent’s model menu.' : 'agy lists its models once it is signed in.'}
              />
            </div>
          ) : codexAgent ? (
            <div ref={fieldEl('strategy')} className="flex flex-col gap-2">
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <span className={cn(LBL, 'flex-1')}>Model</span>
                <NavLink onClick={() => leave(() => navigate('settings', { section: 'codex' }))}>Codex settings</NavLink>
              </div>
              <Select
                label="Codex model"
                hideLabel
                size={36}
                surface="chrome"
                value={form.codexModel}
                onChange={(e) => update({ codexModel: e.target.value })}
                options={[
                  { value: CODEX_DEFAULT_MODEL, label: 'Codex’s default' },
                  ...(form.codexModel !== CODEX_DEFAULT_MODEL && !codexModels.some((m) => m.id === form.codexModel) ? [{ value: form.codexModel, label: `${form.codexModel} (not listed by Codex)` }] : []),
                  ...codexModels.map((m) => ({ value: m.id, label: m.label })),
                ]}
                error={errors.strategy}
                hint={codexModels.length ? 'Change it later from the agent’s model menu.' : 'Codex lists its models once it is found.'}
              />
            </div>
          ) : (
          <div ref={fieldEl('strategy')} className="flex flex-col gap-2">
            <div className="flex items-baseline gap-2.5 flex-wrap">
              <span id={focusLbl} className={cn(LBL, 'phone:flex-1')}>
                Models
              </span>
              <span className="flex-1 text-right text-[12px] text-ink-3 phone:order-last phone:basis-full phone:text-left">{strategySummary(form.kind, form.slots, customModels, efforts.length > 0)}</span>
              <NavLink onClick={() => leave(() => navigate('settings', { section: 'models' }))}>Edit presets</NavLink>
            </div>
            <CardRadioGroup
              labelledBy={focusLbl}
              describedBy={errors.strategy ? strategyErr : undefined}
              invalid={!!errors.strategy}
              size="sm"
              value={focus}
              onChange={(id) => {
                if (id === 'custom') {
                  setAdvOpen(true);
                  update({ customPicked: true });
                  return;
                }
                const p = presets.find((x) => x.id === id);
                if (p) update({ kind: p.strategy.kind, slots: applyVersions(slotsFromStrategy(p.strategy, form.slots), versions), customPicked: false });
              }}
              options={[
                ...presets.map((p) => {
                  // Greyed out without a reason reads as broken: say what is missing.
                  const off = !strategies.includes(p.strategy.kind);
                  return { value: p.id, label: p.name, desc: off ? 'Needs a newer claude CLI (subagents).' : (PRESET_HINTS[p.id] ?? p.description), disabled: off };
                }),
                { value: 'custom', label: 'Custom', desc: 'Your own mix, set under Advanced.' },
              ]}
              columns={Math.min(4, presets.length + 1)}
              phoneColumns={2}
            />
            {errors.strategy && <FieldError id={strategyErr}>{errors.strategy}</FieldError>}

            <button
              type="button"
              aria-expanded={advOpen}
              aria-controls="spawn-adv"
              onClick={() => setAdvOpen((o) => !o)}
              className="self-start h-[30px] touch:min-h-11 pl-1 pr-2 border-0 rounded-sm bg-transparent text-ink-2 text-[12.5px] flex items-center gap-1.5 hover:bg-raised"
            >
              <Icon name="chevron-right" size={16} className={cn('transition-transform', advOpen && 'rotate-90')} />
              Advanced model settings
            </button>

            {advOpen && (
              <div id="spawn-adv" className="flex flex-col gap-3.5 p-3.5 rounded-xl border border-line-2 bg-panel">
                <div className="flex flex-col gap-2">
                  <span id={stratLbl} className={LBL}>
                    How agents pick models
                  </span>
                  <CardRadioGroup<StrategyKind>
                    labelledBy={stratLbl}
                    value={form.kind}
                    onChange={(kind) => update({ kind, customPicked: false })}
                    options={STRATEGY_OPTIONS.filter((s) => strategies.includes(s.kind)).map((s) => ({ value: s.kind, label: s.label, desc: s.desc }))}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  {/* One grid for every slot row: the pill groups share a column (sized to the
                      widest, the orchestrator's with custom models) so the effort selects line up. */}
                  <div className={MODEL_GRID}>
                  {slotRows(form.kind).map((r) => (
                    <ModelRow
                      key={r.key}
                      label={r.label}
                      slot={form.slots[r.key]}
                      allowCustom={r.key === 'lead'}
                      efforts={efforts}
                      versions={versions}
                      customModels={customModels}
                      onChange={(patch) => setSlot(r.key, patch)}
                    />
                  ))}
                  </div>
                  <VersionsRow slots={form.slots} keys={slotRows(form.kind).map((r) => r.key)} onChange={(slots) => update({ slots })} />
                  {form.kind === 'routed' && (
                    <span className="text-[12px] text-ink-3 leading-[1.45]">
                      The orchestrator rates each subagent task as simple, standard or complex, and starts it on the model you picked for that level.
                    </span>
                  )}
                </div>
                <span className="text-[12px] text-ink-3 leading-[1.45] pt-2.5 border-t border-line-6">
                  Picking a focus preset resets these. Changing them so they no longer match a preset switches the focus to Custom.
                </span>
              </div>
            )}
          </div>
          )}

          {/* Advanced techniques */}
          {techniques.length > 0 && (
            <TechniquesSection
              techniques={techniques}
              on={form.techniques}
              open={techOpen}
              onToggleOpen={() => setTechOpen((o) => !o)}
              onToggle={(id) => update({ techniques: { ...form.techniques, [id]: !form.techniques[id] } })}
              onEdit={() => leave(() => navigate('settings', { section: 'tech' }))}
              systemPromptSupported={other || hasFeature(cli, 'append-system-prompt')}
            />
          )}

          {/* Parallel attempts */}
          <div ref={fieldEl('attempts')} className="flex flex-col gap-2">
            <span id={parLbl} className={LBL}>
              Parallel attempts
            </span>
            <div
              role="group"
              aria-labelledby={parLbl}
              aria-describedby={errors.attempts ? attemptsErr : undefined}
              aria-invalid={errors.attempts ? true : undefined}
              className="flex items-center gap-2"
            >
              <button
                type="button"
                aria-label="Fewer attempts"
                disabled={form.attempts <= 1}
                onClick={() => update({ attempts: Math.max(1, form.attempts - 1) })}
                className="w-9 h-9 touch:w-11 touch:h-11 shrink-0 rounded-md border border-line-3 bg-transparent text-ink text-[16px] hover:bg-raised disabled:opacity-40"
              >
                −
              </button>
              <span className="font-mono w-7 text-center text-[15px]" aria-live="polite" aria-label={`${form.attempts} ${form.attempts === 1 ? 'attempt' : 'attempts'}`}>
                {form.attempts}
              </span>
              <button
                type="button"
                aria-label="More attempts"
                disabled={form.attempts >= MAX_ATTEMPTS}
                onClick={() => update({ attempts: Math.min(MAX_ATTEMPTS, form.attempts + 1) })}
                className="w-9 h-9 touch:w-11 touch:h-11 shrink-0 rounded-md border border-line-3 bg-transparent text-ink text-[16px] hover:bg-raised disabled:opacity-40"
              >
                +
              </button>
              <span className="text-[12px] text-ink-3 leading-[1.4]">{form.attempts === 1 ? 'One agent' : `${form.attempts} agents try the same goal in separate worktrees; keep the best`}</span>
            </div>
            {errors.attempts && <FieldError id={attemptsErr}>{errors.attempts}</FieldError>}
          </div>

          {/* Tools from extensions */}
          {toolsSupported && (
            <div className="flex flex-col gap-2">
              <span id={toolsLbl} className={LBL}>
                Tools from extensions
              </span>
              <div className="flex gap-1.5 flex-wrap" role="group" aria-labelledby={toolsLbl}>
                {offeredExtensions.map((ext) => {
                  const risk = extensionRisk(ext);
                  return (
                    <Checkbox
                      key={ext.id}
                      variant="pill"
                      checked={form.extensions[ext.id] ?? false}
                      onChange={(on) => update({ extensions: { ...form.extensions, [ext.id]: on } })}
                      label={
                        <span className="inline-flex items-center gap-1.5">
                          {ext.displayName}
                          {risk === 'ask' ? <span className="text-[10.5px] text-warn">asks first</span> : risk === 'read' ? <span className="text-[10.5px] text-ink-3">read only</span> : null}
                        </span>
                      }
                    />
                  );
                })}
                <a
                  href="#marketplace"
                  onClick={(e) => {
                    e.preventDefault();
                    leave(() => navigate('marketplace', {}));
                  }}
                  className="flex items-center h-[30px] touch:min-h-11 px-2.5 rounded-md border border-dashed border-line-hover text-[12.5px] text-ink-2 no-underline box-border hover:text-ink"
                >
                  + Find more in Marketplace
                </a>
              </div>
              {offeredExtensions.some((e) => form.extensions[e.id] && extensionRisk(e) === 'ask') && (
                <span className="text-[12px] text-ink-3 leading-[1.45]">Tools marked asks first always ask you before they run, whatever the mode.</span>
              )}
            </div>
          )}

          {errors.form && (
            <Notice tone="bad" elRef={fieldEl('form')}>
              {errors.form}
            </Notice>
          )}
        </form>
      </Dialog>
      <ScheduleDialog
        open={scheduleSpec !== null}
        onClose={() => setScheduleSpec(null)}
        title="Save as schedule"
        onSave={async (rule) => {
          if (!scheduleSpec) return;
          await useSchedules.getState().save({ spec: scheduleSpec, rule, enabled: true });
          toast('Schedule saved. Find it in Settings › Agents › Schedules.', 'info');
          setScheduleSpec(null);
          closeToWall();
        }}
      />
      <Dialog
        open={pendingLeave !== null}
        onClose={() => setPendingLeave(null)}
        title="Discard this agent?"
        description="Your goal, context and attachments will be lost."
        footer={
          <>
            <Button size={32} onClick={() => setPendingLeave(null)}>
              {visible ? 'Keep editing' : 'Keep the draft'}
            </Button>
            <Button
              size={32}
              variant="danger"
              onClick={() => {
                const next = pendingLeave;
                setPendingLeave(null);
                next?.run();
              }}
            >
              Discard
            </Button>
          </>
        }
      />
    </>
  );
}

/** The dock tab's text: the goal's first line, shortened; the tab truncates it further. */
export function dockLabel(goal: string): string {
  const line = goal.trim().split(/\r?\n/, 1)[0]!.trim();
  if (!line) return 'New agent';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** `a` plus the chips of `b` it does not have yet. */
function mergeContext(a: SpawnForm['context'], b: SpawnForm['context']): SpawnForm['context'] {
  const seen = new Set(a.map((c) => JSON.stringify(c)));
  return [...a, ...b.filter((c) => !seen.has(JSON.stringify(c)))];
}

function sameContext(a: SpawnForm['context'], b: SpawnForm['context']): boolean {
  return a.length === b.length && a.every((c, i) => JSON.stringify(c) === JSON.stringify(b[i]));
}

function pick(rec: Record<string, boolean>, ids: string[]): Record<string, boolean> {
  return Object.fromEntries(ids.filter((id) => id in rec).map((id) => [id, rec[id]!]));
}

/**
 * The error under a field without a Select / TextArea of its own (Mode, Models, Parallel attempts). The control
 * points at it with `aria-describedby`, so it is read when the control gets focus; `alert` announces it instead
 * where no control can (the context chips).
 */
function FieldError({ id, elRef, alert, children }: { id?: string; elRef?: Ref<HTMLSpanElement>; alert?: boolean; children: ReactNode }) {
  return (
    <span ref={elRef} id={id} className="text-[12px] text-bad" role={alert ? 'alert' : undefined}>
      {children}
    </span>
  );
}

/** Spawn's field order: Spawn agent and Save as schedule… take the person to the first of these with an error. */
const FIELD_ORDER: readonly SpawnField[] = ['goal', 'context', 'projectId', 'workIn', 'account', 'mode', 'strategy', 'attempts', 'form'];
/** What gets focus in a field's wrapper: its select or text box, the checked card of a radio group, the first enabled button. */
const FOCUSABLE = 'textarea, select, input, button:not(:disabled):not([tabindex="-1"]), [tabindex="0"]';

/**
 * Scroll the first field with an error into view (its wrapper, so the error text under it shows too) and focus
 * its control, where the error is read through `aria-describedby`. A form-level error is only scrolled to: it is
 * an alert, announced as it appears, and focus stays on the button the person pressed.
 */
function revealFirstError(errors: Partial<Record<SpawnField, string>>, els: Partial<Record<SpawnField, HTMLElement | null>>): SpawnField | undefined {
  // A field that is not shown (an Account error with a custom model, say) is skipped for the next one.
  const field = FIELD_ORDER.find((f) => errors[f] && els[f]?.isConnected);
  const el = field && els[field];
  if (!field || !el) return undefined;
  el.scrollIntoView?.({ block: 'nearest' });
  if (field !== 'form') {
    const control = el.matches(FOCUSABLE) ? el : el.querySelector<HTMLElement>(FOCUSABLE);
    control?.focus({ preventScroll: true });
  }
  return field;
}

function Notice({ tone, elRef, children }: { tone: 'warn' | 'bad'; elRef?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div
      ref={elRef}
      role="alert"
      className={cn(
        'px-3 py-2.5 rounded-lg border text-[12.5px] leading-[1.45]',
        tone === 'warn' ? 'border-warn-line bg-warn-bg text-warn' : 'border-bad-line bg-bad-bg text-bad-bright',
      )}
    >
      {children}
    </div>
  );
}

function NavLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <a
      href="#settings"
      className="text-[12px] underline underline-offset-2 touch:inline-flex touch:items-center touch:min-h-11"
      onClick={(e) => {
        e.preventDefault();
        onClick();
      }}
    >
      {children}
    </a>
  );
}

const SELECT = 'h-8 touch:min-h-11 px-2 rounded-md border border-line-3 bg-chrome text-ink text-[12px] outline-none focus:border-accent';
/** Label · model pills · effort, one shared grid (rows are subgrids); on a phone the three stand under each other. */
const MODEL_GRID = 'grid grid-cols-[160px_max-content_max-content] items-center gap-x-2.5 gap-y-2 phone:flex phone:flex-col phone:items-stretch phone:gap-y-4';
const MODEL_ROW = 'grid grid-cols-subgrid col-span-3 items-center justify-items-start phone:flex phone:flex-col phone:items-start phone:gap-2';

function ModelRow({
  label,
  slot,
  allowCustom,
  efforts,
  versions,
  customModels,
  onChange,
}: {
  label: string;
  slot: SpawnForm['slots'][SlotKey];
  allowCustom: boolean;
  efforts: string[];
  versions: Record<string, string>;
  customModels: Array<{ id: string; name: string }>;
  onChange: (patch: Partial<SpawnForm['slots'][SlotKey]>) => void;
}) {
  const isCustom = slot.model.startsWith(CUSTOM_PREFIX);
  const family = isCustom ? undefined : familyOf(slot.model);
  const value = isCustom ? slot.model : (family ?? slot.model);
  const options = [
    ...MODEL_FAMILIES.map((f) => ({ value: f as string, label: f[0]!.toUpperCase() + f.slice(1) })),
    ...(allowCustom ? customModels.map((c) => ({ value: CUSTOM_PREFIX + c.id, label: c.name })) : []),
  ];
  if (!options.some((o) => o.value === value)) options.push({ value, label: slot.model });
  return (
    <div role="group" aria-label={label} className={MODEL_ROW}>
      <span className="text-[12.5px] text-ink-2">{label}</span>
      <SegmentedControl
        label={`${label}: model`}
        variant="inset"
        className="phone:flex-wrap"
        value={value}
        options={options}
        onChange={(v) => {
          const fam = familyOf(v);
          onChange({ model: !v.startsWith(CUSTOM_PREFIX) && fam ? defaultModelFor(fam, versions) : v });
        }}
      />
      {efforts.length > 0 && (
        <select aria-label={`${label} effort`} value={slot.effort ?? ''} onChange={(e) => onChange({ effort: (e.target.value || undefined) as typeof slot.effort })} className={cn(SELECT, 'phone:w-full')}>
          {!slot.effort && <option value="">Effort: Default</option>}
          {EFFORTS.filter((e) => efforts.includes(e.value)).map((e) => (
            <option key={e.value} value={e.value}>
              {e.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/**
 * "Model versions": one select per model family the slots use. "Latest" passes the family alias to
 * `--model` (follows new releases); a version pins the exact model id for this agent.
 */
function VersionsRow({ slots, keys, onChange }: { slots: SpawnForm['slots']; keys: SlotKey[]; onChange: (slots: SpawnForm['slots']) => void }) {
  const families = [...new Set(keys.map((k) => (slots[k].model.startsWith(CUSTOM_PREFIX) ? undefined : familyOf(slots[k].model))).filter((f): f is ModelFamily => !!f))];
  if (!families.length) return null;
  return (
    <div role="group" aria-label="Model versions" className="flex items-center gap-2.5 flex-wrap">
      <span className="w-40 phone:w-full text-[12.5px] text-ink-2">Model versions</span>
      {families.map((fam) => {
        const first = keys.find((k) => familyOf(slots[k].model) === fam)!;
        const label = fam[0]!.toUpperCase() + fam.slice(1);
        return (
          <label key={fam} className="flex items-center gap-1.5 text-[12px] text-ink-3 phone:w-full phone:justify-between">
            {label}
            <select
              value={slotVersion(slots[first].model)}
              onChange={(e) => {
                const next = { ...slots };
                for (const k of keys) if (!next[k].model.startsWith(CUSTOM_PREFIX) && familyOf(next[k].model) === fam) next[k] = { ...next[k], model: modelFor(fam, e.target.value) };
                onChange(next);
              }}
              className={cn(SELECT, 'phone:w-52')}
            >
              <option value="latest">Latest</option>
              {KNOWN_MODEL_VERSIONS[fam].map((v) => (
                <option key={v.id} value={v.version}>
                  {v.version} (pinned)
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

function TechniquesSection({
  techniques,
  on,
  open,
  onToggleOpen,
  onToggle,
  onEdit,
  systemPromptSupported,
}: {
  techniques: Technique[];
  on: Record<string, boolean>;
  open: boolean;
  onToggleOpen: () => void;
  onToggle: (id: string) => void;
  onEdit: () => void;
  systemPromptSupported: boolean;
}) {
  const count = techniques.filter((t) => on[t.id]).length;
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="spawn-tech"
        onClick={onToggleOpen}
        className="self-stretch h-[34px] touch:min-h-11 pl-1 pr-2.5 border-0 rounded-sm bg-transparent text-ink text-[13px] font-semibold flex items-center gap-1.5 text-left hover:bg-raised"
      >
        <Icon name="chevron-right" size={16} className={cn('transition-transform', open && 'rotate-90')} />
        <span className="flex-1">Advanced techniques</span>
        <span className={cn('text-[12px] font-normal', count ? 'text-ok' : 'text-ink-3')}>{count === 0 ? 'None on' : `${count} of ${techniques.length} on`}</span>
      </button>
      {open && (
        <div id="spawn-tech" className="flex flex-col gap-2.5 p-3.5 rounded-xl border border-line-2 bg-panel">
          <span className="text-[12px] text-ink-3 leading-[1.45]">
            Each one adds instructions to the agent's prompt when it starts. You don't see them in the goal, but they show in the agent's first message.
          </span>
          {techniques.map((t) => {
            const enabled = !!on[t.id];
            const unsupported = t.placement === 'system-prompt' && !systemPromptSupported;
            return (
              <div key={t.id} className={cn('flex flex-col gap-2 px-3 py-2.5 rounded-lg border bg-card', enabled ? 'border-line-3' : 'border-line-2')}>
                <div className="flex items-start gap-2">
                  <Checkbox
                    checked={enabled}
                    disabled={unsupported}
                    onChange={() => onToggle(t.id)}
                    label={<span className="font-semibold">{t.name}</span>}
                    description={unsupported ? 'This CLI has no --append-system-prompt flag.' : t.description}
                    className="flex-1"
                  />
                  <Badge tone="neutral" title={t.placement === 'first-message' ? 'Appended to the first message' : 'Passed with --append-system-prompt'}>
                    {t.placement === 'first-message' ? 'First message' : 'System prompt'}
                  </Badge>
                </div>
                {enabled && <div className="ml-[26px] phone:ml-0 px-2.5 py-2 rounded-md bg-chrome font-mono text-[11.5px] leading-[1.6] text-ink-code whitespace-pre-wrap">{t.text}</div>}
              </div>
            );
          })}
          <NavLink onClick={onEdit}>Edit the text or add your own techniques in Settings</NavLink>
        </div>
      )}
    </div>
  );
}
