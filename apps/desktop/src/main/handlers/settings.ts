import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isAllowedModelEnvKey, isAllowedModelEnvEntry, MODEL_ENV_ALLOW_LIST } from '@oide/agent-core';
import { pathKey, samePath } from '@oide/git';
import { BUILTIN_HUMAN_PATHS, CustomModel, humanPathPatternProblem, LandingMode, landingModeOf, marketplaceIndexUrlProblem, notificationsPausedUntil, type NotificationsPauseState, providerOf, settingsPatchLeaves, snoozeEnd, type Settings, type Technique } from '@oide/protocol';
import { BUILTIN_PRESETS, BUILTIN_TECHNIQUES, readOideFile, VaultError } from '@oide/store';
import { ZodError } from 'zod';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { confirmNative, confirmOwed, dialogOrigin, safeDialogText, type ConfirmOptions } from '../security/confirm.js';
import { modelBinding } from '../security/model-keys.js';
import type { Services } from '../services/index.js';
import { usageStats } from '../services/usage-stats.js';
import { usageSubscriptions } from '../services/usage-subscriptions.js';
import { describeDesignRules, saveProjectDesignRules } from '../services/design-rules.js';
import { LineChanges } from '../services/line-changes.js';
import { askToAcceptChecks } from './checks.js';

const OK = { ok: true as const };

/** Never Anthropic's API on the user's plan: a custom endpoint test only talks to third-party hosts. */
export function isAnthropicHost(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    // SEC-19: every Anthropic-operated domain, so a typo in a custom endpoint cannot reach one.
    return ['anthropic.com', 'claude.ai', 'claude.com'].some((d) => h === d || h.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/** A minimal request to a custom model endpoint (`POST <base>/v1/messages`, 1 token). */
export async function testCustomModel(model: CustomModel, key: string | undefined, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; detail: string }> {
  if (model.provider === 'bedrock' || model.provider === 'vertex') {
    return { ok: false, detail: `${model.provider === 'bedrock' ? 'Bedrock' : 'Vertex'} uses your cloud credentials, which oIDE does not read. Spawn an agent with this model to check it.` };
  }
  if (!model.baseUrl) return { ok: false, detail: 'Add a base URL first.' };
  if (isAnthropicHost(model.baseUrl)) return { ok: false, detail: "oIDE never calls Anthropic's API directly; Claude models go through the Claude Code CLI." };
  let url: URL;
  try {
    url = new URL(model.baseUrl.replace(/\/+$/, '') + '/v1/messages');
  } catch {
    return { ok: false, detail: 'The base URL is not a valid URL.' };
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return { ok: false, detail: 'Use https (plain http is only allowed for localhost).' };
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(key ? { 'x-api-key': key, authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ model: model.model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true, detail: `Connected: ${url.host} answered for ${model.model}.` };
    const text = (await res.text().catch(() => '')).slice(0, 200).replace(/\s+/g, ' ');
    return { ok: false, detail: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${text ? `: ${text}` : ''}` };
  } catch (err) {
    return { ok: false, detail: `Could not reach ${url.host}: ${(err as Error).message}` };
  }
}

/** A time as the person reads it: "2:30 PM", with the day when it is not today ("Thu 24 Dec, 8:00 AM"). */
function localTimeText(ts: number, now: number): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const today = d.toDateString() === new Date(now).toDateString();
  return today ? time : `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

/** The project whose setup command can be saved, and the one it has; throws why it cannot. */
async function writableSetup(s: Services, projectId: string) {
  const p = s.projects.require(projectId);
  if (!p.trusted) throw new IpcError('Trust this project before setting its setup command', 'forbidden');
  const cur = await readOideFile(p.path, 'config');
  if (cur.errors.length && cur.exists) throw new IpcError(`Fix .oide/config.json first: ${cur.errors.join('; ')}`, 'conflict');
  return { p, current: cur.value.setup };
}

/** `settings.saveProjectSetup` opens its dialog for this command: a new one. Throws when it cannot be saved. */
export async function setupAsks(s: Services, { projectId, setup }: { projectId: string; setup: string | null }): Promise<boolean> {
  return setup !== null && setup !== (await writableSetup(s, projectId)).current;
}

/** settings.*, notifications.* and usage.summary */
export function registerSettingsHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const svc = s.store.settings;
  const withKeys = (st: Settings): Settings => ({ ...st, models: { ...st.models, custom: st.models.custom.map((m) => ({ ...m, hasKey: s.modelKeys.has(m) })) } });
  const project = (id: string) => s.projects.require(id);

  router.register('settings.get', () => withKeys(svc.get()));
  // The line's setting changes (screen-autopilot.md › Before and after): compared around each save in the person's
  // path; a failure to record never fails the save.
  const lineChanges = new LineChanges(s.store.ui.kv);
  const noteLine = (before: Settings) => {
    try {
      lineChanges.record(before, svc.get());
    } catch (err) {
      ctx.log.warn('line changes: could not record', err);
    }
  };
  router.register('settings.update', async ({ patch }) => {
    const afterSave = await confirmExecSettings(s, ctx, patch);
    let mergesNow: string[];
    try {
      const before = svc.get();
      const saved = svc.update(patch);
      noteLine(before);
      afterSave();
      mergesNow = Object.keys(saved.agents.landing.mode).filter((id) => landingModeOf(saved, id) === 'merge_main' && landingModeOf(before, id) !== 'merge_main');
    } catch (err) {
      if (err instanceof ZodError) throw new IpcError(`Invalid settings: ${err.issues[0]?.path.join('.')}: ${err.issues[0]?.message}`, 'invalid_input');
      throw err;
    }
    const say = await askChecksForMergeMain(s, ctx, mergesNow);
    // Read again: another setting may have changed while the question was open.
    return { ...withKeys(svc.get()), ...(say ? { say } : {}) };
  });
  // Only main marks a technique as an extension's; a settings file cannot claim to be one.
  const own = (list: Technique[]) => list.map(({ extension: _x, ...t }) => t);
  // Extension techniques (`contributes.techniques`) come last and are read-only.
  router.register('settings.techniques', async ({ projectId }) => {
    const ext = await s.extensions.techniques(projectId);
    if (!projectId) return [...own(svc.get().techniques), ...ext];
    const p = project(projectId);
    return [...own((await svc.forProject(p.path, { trusted: p.trusted })).techniques), ...ext];
  });
  // Spawn's defaults for a project: what a launch in it would use (M4: `.oide/` travels).
  router.register('settings.forProject', async ({ projectId }) => {
    const p = project(projectId);
    const eff = await svc.forProject(p.path, { trusted: p.trusted });
    const ext = await s.extensions.techniques(projectId);
    const projectMode = p.trusted ? eff.config.defaultMode : undefined;
    return { defaultMode: eff.settings.claude.defaultMode, ...(projectMode ? { projectMode } : {}), presetId: eff.settings.models.defaultPresetId, techniques: [...own(eff.techniques), ...ext] };
  });
  router.register('settings.saveTechnique', async ({ technique, projectId }) => {
    if (technique.extension || technique.id.startsWith('ext:')) throw new IpcError('Techniques from extensions cannot be edited', 'forbidden');
    if (projectId) return svc.saveTechnique(technique, project(projectId).path);
    const before = svc.get();
    const saved = await svc.saveTechnique(technique);
    noteLine(before);
    return saved;
  });
  router.register('settings.deleteTechnique', async ({ id, projectId }) => {
    try {
      if (id.startsWith('ext:')) throw new Error('Techniques from extensions cannot be deleted; turn the extension off instead');
      const before = svc.get();
      await svc.deleteTechnique(id, projectId ? project(projectId).path : undefined);
      if (!projectId) noteLine(before);
    } catch (err) {
      throw new IpcError((err as Error).message, 'forbidden');
    }
    return OK;
  });
  // The key goes to the keychain store, or to the Vault once the person moved the model keys there, and never comes back
  // over IPC (hasKey says it exists). In the Vault only the person puts one: on a server that takes the tab's proof.
  // SEC-09 / SEC-30: a key is bound to the endpoint origin, provider and extraEnv it was entered
  // for; changing any of them without a new key in the same call deletes the old one.
  // SEC-28: denied extraEnv names are refused, and a changed endpoint, provider or env needs a
  // native confirmation in main (confirmExecSettings).
  router.register('settings.saveCustomModel', async ({ model, apiKey }, meta) => {
    if (apiKey && s.modelKeys.savesToVault(model.id)) {
      s.vaultPerson.requireSecure(meta);
      if (s.vault.status().state !== 'unlocked') throw new IpcError('Model keys are kept in the Vault. Unlock the Vault to save this one.', 'locked');
      await s.vaultPerson.requirePerson(meta, 'approve');
    }
    await confirmExecSettings(s, ctx, { models: { custom: [model] } }, (plan) => plan.questions.length > 0);
    const prev = svc.get().models.custom.find((m) => m.id === model.id);
    if (apiKey !== undefined && apiKey !== '') {
      try {
        s.modelKeys.save(model, apiKey);
      } catch (err) {
        if (err instanceof IpcError || err instanceof VaultError) throw err;
        throw new IpcError((err as Error).message, 'secure_storage_unavailable');
      }
    } else if (prev && modelBinding(prev) !== modelBinding(model)) {
      s.modelKeys.delete(model.id);
    }
    const list = svc.get().models.custom.filter((m) => m.id !== model.id);
    const saved: CustomModel = { ...model, hasKey: s.modelKeys.has(model) };
    svc.update({ models: { custom: [...list, saved] } });
    return saved;
  });
  router.register('settings.deleteCustomModel', ({ id }) => {
    s.modelKeys.delete(id);
    svc.update({ models: { custom: svc.get().models.custom.filter((m) => m.id !== id) } });
    return OK;
  });
  router.register('settings.modelKeys', () => ({
    place: s.modelKeys.savesTo() === 'vault' ? ('vault' as const) : ('keychain' as const),
    inVault: svc.get().models.custom.filter((m) => s.modelKeys.savesToVault(m.id) && s.modelKeys.has(m)).map((m) => m.id),
  }));
  router.register('settings.testCustomModel', ({ id }) => {
    const m = svc.get().models.custom.find((x) => x.id === id);
    if (!m) throw new IpcError(`Unknown custom model ${id}`, 'not_found');
    return testCustomModel(m, s.modelKeys.use(m), s.platform.fetch);
  });
  router.register('settings.projectPermissions', async ({ projectId }) => {
    const f = await readOideFile(project(projectId).path, 'permissions');
    return { allow: f.value.allow, ask: f.value.ask, deny: f.value.deny };
  });
  router.register('settings.saveProjectPermissions', async ({ projectId, allow, ask, deny }) => {
    await svc.saveProjectPermissions(project(projectId).path, { allow, ask, deny });
    return OK;
  });
  // Paths that always need a person (ADR 0035). Built-ins are constants: nothing here can remove them.
  router.register('settings.humanPaths', async ({ projectId }) => {
    const out: { builtIn: string[]; global: string[]; project?: string[]; projectTrusted?: boolean; projectError?: string } = { builtIn: [...BUILTIN_HUMAN_PATHS], global: svc.get().permissions.humanPaths };
    if (projectId) {
      const p = project(projectId);
      const f = await readOideFile(p.path, 'config');
      out.project = f.value.humanPaths ?? [];
      out.projectTrusted = p.trusted;
      if (f.errors.length) out.projectError = f.errors.join('; ');
    }
    return out;
  });
  // Writes the project's main checkout, so only for trusted projects (like its permissions).
  router.register('settings.saveProjectConfig', async ({ projectId, humanPaths }) => {
    const p = project(projectId);
    if (!p.trusted) throw new IpcError('Trust this project before changing its .oide/config.json', 'forbidden');
    const cur = await readOideFile(p.path, 'config');
    if (cur.errors.length && cur.exists) throw new IpcError(`Fix .oide/config.json first: ${cur.errors.join('; ')}`, 'conflict');
    const bad = humanPaths.map(humanPathPatternProblem).find(Boolean);
    if (bad) throw new IpcError(bad, 'invalid_input');
    await svc.saveProjectConfig(p.path, { humanPaths: [...new Set(humanPaths)] });
    return OK;
  });
  // The setup command runs in every new worktree with the person's rights: a new one is confirmed here, shown whole.
  router.register('settings.saveProjectSetup', async ({ projectId, setup }) => {
    const { p, current } = await writableSetup(s, projectId);
    if ((setup ?? undefined) === current) return OK;
    if (setup !== null) {
      const ok = await confirmNative(ctx, {
        title: 'Run this command in new worktrees?',
        message: `oIDE will run this command in each new worktree of ${safeDialogText(p.name, { max: 80 })}, on its own, with your rights.`,
        detail: `${safeDialogText(setup)}\n\nOnly accept a command you would run yourself.`,
        confirmLabel: 'Save command',
        danger: true,
      });
      if (!ok) throw new IpcError('The setup command was not saved.', 'forbidden');
      // The dialog can stay open a while: the trust or the file may have changed meanwhile.
      await writableSetup(s, projectId);
    }
    await svc.saveProjectConfig(p.path, { setup: setup ?? undefined });
    return OK;
  });
  // The project's default design rules (artifacts.md › Design rules), in its main checkout's .oide/config.json.
  router.register('settings.projectDesignRules', async ({ projectId }) => {
    const p = project(projectId);
    const rules = (await readOideFile(p.path, 'config')).value.designRules;
    if (!rules) return { trusted: p.trusted };
    const d = await describeDesignRules({ metaOf: (id) => s.artifacts.metaOf(id), project: (id) => s.projects.get(id) }, rules, p.path);
    return { trusted: p.trusted, rules, label: d.label, ...(d.problem ? { problem: d.problem } : {}) };
  });
  // Writes the project's main checkout, so only for trusted projects (like its other settings files).
  router.register('settings.saveProjectDesignRules', async ({ projectId, rules }) => {
    await saveProjectDesignRules({ metaOf: (id) => s.artifacts.metaOf(id), saveConfig: (path, patch) => svc.saveProjectConfig(path, patch) }, project(projectId), rules);
    return OK;
  });
  router.register('settings.builtIns', () => ({ presets: structuredClone(BUILTIN_PRESETS), techniques: structuredClone(BUILTIN_TECHNIQUES) }));
  router.register('settings.loadErrors', async ({ projectId }) => {
    const out: Array<{ projectId?: string; file: string; message: string }> = svc.loadErrors.map((message) => ({ file: 'settings', message }));
    const projects = projectId ? [project(projectId)] : s.projects.list();
    for (const p of projects) {
      const eff = await svc.forProject(p.path, { trusted: p.trusted }).catch(() => undefined);
      for (const message of eff?.errors ?? []) out.push({ projectId: p.id, file: /(\.oide[\\/][\w.-]+\.json)/.exec(message)?.[1] ?? '.oide', message });
    }
    return out;
  });

  // Do not disturb, as the status bar bell sets it: every window hears `settings.changed`, so each bell follows.
  const setPause = (snoozedUntil: number, now: number): NotificationsPauseState => {
    const until = notificationsPausedUntil(svc.update({ agents: { notifications: { snoozedUntil } } }).agents.notifications, now);
    return until === undefined ? { paused: false } : { paused: true, until, untilText: localTimeText(until, now) };
  };
  router.register('notifications.pause', (input) => {
    const now = Date.now();
    return setPause(snoozeEnd('minutes' in input ? input : input.until, now), now);
  });
  router.register('notifications.resume', () => setPause(0, Date.now()));

  router.register('usage.summary', () => {
    const agents = s.agents.list();
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    // Claude Code's plan limit only: an Antigravity or Codex agent's quota shows on its own status-bar chip (ADR 0030, 0040).
    const resets = agents.flatMap((a) => (a.status === 'rate-limited' && a.rateLimitResetAt && providerOf(a) === 'claude' ? [a.rateLimitResetAt] : []));
    return {
      sessions: agents.filter((a) => !['stopped', 'error', 'done'].includes(a.status)).length,
      worktrees: agents.filter((a) => {
        const p = s.projects.get(a.projectId);
        return a.worktreePath && p && !samePath(p.path, a.worktreePath);
      }).length,
      subagentsActive: agents.reduce((n, a) => n + a.subagents.filter((x) => x.status === 'running' || x.status === 'needs-permission').length, 0),
      projectsOpen: s.projects.list().length,
      tokensToday: s.store.usage.totals({ since: start.getTime() }).total,
      ...(resets.length ? { rateLimitResetAt: Math.min(...resets) } : {}),
    };
  });
  router.register('usage.stats', ({ range, oideVersion }) => usageStats(s.store, range, Date.now(), oideVersion ? { oideVersion } : {}));
  router.register('usage.subscriptions', ({ range, key, window }) => usageSubscriptions(s.store, range, { ...(key ? { key } : {}), ...(window ? { window } : {}) }));
}

/**
 * SEC-07: settings that make main execute something (the CLI path, which `cli.detect` runs at once;
 * extra CLI flags, passed to every agent) are changed from the renderer only after a native
 * confirmation in main that shows the exact value. SEC-29: only a CLI path picked in the dedicated
 * `dialog.pickCli` flow this session skips it (once); paths picked for anything else do not.
 * Clearing either value needs none.
 *
 * SEC-28: custom models (`models.custom`, also through `settings.saveCustomModel`) may only set
 * env names on agent-core's `MODEL_ENV_ALLOW_LIST`, each with a well-formed value
 * (`isAllowedModelEnvEntry`; others are refused as `invalid_input`), and
 * a model whose base URL, provider or extraEnv changes (a new model included) needs a native confirmation that shows the
 * new values, secret-looking env values as names only. SEC-31: the base URL must be http(s) with no
 * user:password part, the dialog shows its origin in full, and every value is escaped
 * (`safeDialogText`), so a crafted value cannot add lines or push the origin out of view.
 *
 * Nothing holds other saves back while a dialog is open (another window, the phone, the orchestrator), so the patch is
 * planned again after the last answer: when it now needs a question these dialogs did not ask word for word, it is a `conflict`.
 */
export async function confirmExecSettings(s: Services, ctx: MainContext, patch: Record<string, unknown>, asksEnough: (plan: SettingsPlan) => boolean = (plan) => tellsAll(s, patch, plan)): Promise<() => void> {
  const plan = await execSettingsPlan(s, patch);
  // Its countdown was skipped for these dialogs: what they no longer tell (confirmed or picked meanwhile) is not saved unasked.
  if (confirmOwed() && !asksEnough(plan)) throw new IpcError(CHANGED_MEANWHILE, 'conflict');
  for (const key of plan.picked) s.pickedCli.delete(key);
  for (const q of plan.questions) if (!(await confirmNative(ctx, q.ask))) throw new IpcError(q.refused, 'forbidden');
  const now = await planOfNow(s, patch, plan.picked);
  if (!now.questions.every((q) => plan.questions.some((asked) => isDeepStrictEqual(asked.ask, q.ask)))) throw new IpcError(CHANGED_MEANWHILE, 'conflict');
  for (const key of now.picked) s.pickedCli.delete(key);
  // Recorded only once the patch was saved: a refused or invalid save asks again next time.
  return () => {
    for (const key of plan.confirmed) s.store.ui.kv.set(key, Date.now());
    // Which mode people choose per project; never the project.
    for (const mode of now.modes) void ctx.telemetry?.service.track('landing_mode_changed', { mode });
  };
}

const CHANGED_MEANWHILE = 'The settings changed meanwhile, so nothing was saved. Try again.';

/** The plan for the settings as they are when it returns: planning reads files, and a save meanwhile makes it plan again. */
async function planOfNow(s: Services, patch: Record<string, unknown>, picked: readonly string[]): Promise<SettingsPlan> {
  for (;;) {
    const before = s.store.settings.get();
    const plan = await execSettingsPlan(s, patch, picked);
    if (isDeepStrictEqual(before, s.store.settings.get())) return plan;
  }
}

/** One native confirmation a settings patch needs. */
interface SettingsQuestion {
  ask: ConfirmOptions;
  /** The error when the person says no. */
  refused: string;
  /** The settings (paths of `settingsPatchLeaves`) whose new value this dialog tells the person. */
  covers: string[];
}

interface SettingsPlan {
  questions: SettingsQuestion[];
  /** Keys of the one-time confirmations, kept once the patch is saved. */
  confirmed: string[];
  /** Landing modes that change (telemetry). */
  modes: LandingMode[];
  /** CLI paths picked in `dialog.pickCli`, used up by this patch. */
  picked: string[];
}

/**
 * Everything `confirmExecSettings` asks for a patch, in order. Throws for a patch that is refused; changes nothing.
 * `usedPicks`: picked CLI paths this patch already used up, which still count as picked for it.
 */
async function execSettingsPlan(s: Services, patch: Record<string, unknown>, usedPicks: readonly string[] = []): Promise<SettingsPlan> {
  const plan: SettingsPlan = { questions: [], confirmed: [], modes: [], picked: [] };
  planAutoMerge(s, patch.agents, plan);
  await planLanding(s, patch.agents, plan);
  planCustomModels(s, patch.models, plan);
  planMarketplaceIndex(s, patch.marketplace, plan);
  const all = s.store.settings.get();
  // The same two settings exist for each agent CLI (ADR 0030, ADR 0040): Claude Code, Antigravity, then Codex.
  for (const [key, label] of [['claude', 'Claude Code'], ['antigravity', 'Antigravity'], ['codex', 'Codex']] as const) {
    const section = patch[key];
    if (!section || typeof section !== 'object') continue;
    const cur = all[key];
    const c = section as { cliPath?: unknown; extraFlags?: unknown };
    if (typeof c.cliPath === 'string' && c.cliPath.trim() && c.cliPath !== cur.cliPath) {
      const picked = pathKey(resolve(c.cliPath));
      // Once: a second CLI in the same patch does not share the pick.
      if ((usedPicks.includes(picked) || s.pickedCli.has(picked)) && !plan.picked.includes(picked)) plan.picked.push(picked);
      else
        plan.questions.push({
          ask: {
            title: `Use this ${label} CLI?`,
            message: `oIDE will run this program as the ${label} CLI for every ${label} agent.`,
            detail: `${safeDialogText(c.cliPath)}\n\nOnly continue if you typed or chose this path yourself.`,
            confirmLabel: 'Use this CLI',
            danger: true,
          },
          refused: 'The CLI path was not changed.',
          covers: [`${key}.cliPath`],
        });
    }
    if (typeof c.extraFlags === 'string' && c.extraFlags.trim() && c.extraFlags.trim() !== cur.extraFlags.trim()) {
      plan.questions.push({
        ask: {
          title: 'Pass these flags to every agent?',
          message: `oIDE will add these extra flags to every ${label} agent it starts.`,
          detail: `${safeDialogText(c.extraFlags)}\n\nFlags that would change oIDE's own settings, MCP servers, permissions or directories are ignored.`,
          confirmLabel: 'Use these flags',
          danger: true,
        },
        refused: 'The extra CLI flags were not changed.',
        covers: [`${key}.extraFlags`],
      });
    }
  }
  return plan;
}

/**
 * `settings.update` asks about this whole patch in its own dialogs: at least one opens, and every value the patch changes
 * is told in one of them. One change no dialog names (another setting in the same patch, "Merge into main" with push off in
 * a project where it was confirmed before) makes it false. Throws for a patch that is refused.
 */
export async function settingsUpdateAsks(s: Services, { patch }: { patch: Record<string, unknown> }): Promise<boolean> {
  const plan = await execSettingsPlan(s, patch);
  return plan.questions.length > 0 && tellsAll(s, patch, plan);
}

/** Every value the patch changes is told in one of the plan's dialogs. */
function tellsAll(s: Services, patch: Record<string, unknown>, { questions }: SettingsPlan): boolean {
  const told = new Set(questions.flatMap((q) => q.covers));
  const now = new Map(settingsPatchLeaves(s.store.settings.get()).map((l) => [l.path, l.value]));
  return settingsPatchLeaves(patch).every((l) => told.has(l.path) || (now.has(l.path) && isDeepStrictEqual(l.value, now.get(l.path))));
}

/** `settings.saveCustomModel` opens its dialog for this model: a new one, or a changed endpoint, provider or env. */
export async function customModelAsks(s: Services, { model }: { model: CustomModel }): Promise<boolean> {
  return (await execSettingsPlan(s, { models: { custom: [model] } })).questions.length > 0;
}

/** Set once a person confirmed "Merge into main" for a project (main writes it, never the renderer). */
export const LOCALMERGE_CONFIRMED_KEY = (projectId: string) => `localmerge-confirmed:${projectId}`;

export const NO_CHECKS_FOR_MERGE_MAIN = 'Declare checks first: oIDE merges only after they pass.';

/** Why a switch from before is refused, with the setting that works: the orchestrator reads it and sends that one instead. */
const oldLandingSwitch = (key: string, mode: LandingMode) =>
  `${key} no longer turns this on. Set agents.landing.mode.<projectId> to "${mode}" instead (Settings › Projects › How work lands).`;

/**
 * Settings › Projects › How work lands (ADR 0038 amendment "One choice per project"). Only through
 * `agents.landing.mode`: the switches from before (`openPr: 'verified'`, `localMerge.*.on: true`) are
 * refused, so nothing turns a mode on around these rules. Any mode but Manual needs a trusted project;
 * "Merge into main" also needs the project's declared checks, and the first time it is chosen for a
 * project a native confirmation in main says that oIDE merges Verified work into main (and pushes it) with
 * no pull request; when its checks are not accepted yet, `askChecksForMergeMain` asks that right after the save. After that first time, every patch that makes "And push" take effect asks: push turned on, or
 * "Merge into main" chosen again with push on (in the patch, or saved before). Manual, or turning push off, needs nothing.
 * Adds the projects confirmed and the modes that change (for telemetry), both used once the patch is saved.
 */
async function planLanding(s: Services, agents: unknown, plan: SettingsPlan): Promise<void> {
  if (!isObj(agents) || !isObj(agents.landing)) return;
  const landing = agents.landing;
  if (landing.openPr === 'verified') throw new IpcError(oldLandingSwitch('agents.landing.openPr', 'pull_request'), 'invalid_input');
  if (landing.localMerge !== undefined && landing.localMerge !== null && !isObj(landing.localMerge)) throw new IpcError('Invalid settings: agents.landing.localMerge', 'invalid_input');
  const pushPatch = isObj(landing.localMerge) ? landing.localMerge : {};
  for (const v of Object.values(pushPatch)) {
    if (isObj(v) && v.on === true) throw new IpcError(oldLandingSwitch('agents.landing.localMerge.<projectId>.on', 'merge_main'), 'invalid_input');
  }
  const modePatch = landing.mode;
  if (modePatch !== undefined && modePatch !== null && !isObj(modePatch)) throw new IpcError('Invalid settings: agents.landing.mode', 'invalid_input');
  const current = s.store.settings.get();
  const nextModes: Record<string, LandingMode> = {};
  if (modePatch === null) {
    for (const id of Object.keys(current.agents.landing.mode)) nextModes[id] = 'manual';
  } else if (isObj(modePatch)) {
    for (const [projectId, v] of Object.entries(modePatch)) {
      if (v === null) {
        nextModes[projectId] = 'manual';
        continue;
      }
      const parsed = LandingMode.safeParse(v);
      if (!parsed.success) throw new IpcError('Invalid settings: agents.landing.mode', 'invalid_input');
      nextModes[projectId] = parsed.data;
    }
  }
  /** "And push" as this patch leaves it (`null` puts it back to its default, off). */
  const pushAfter = (projectId: string): boolean => {
    if (landing.localMerge === null || pushPatch[projectId] === null) return false;
    const pv = pushPatch[projectId];
    if (isObj(pv) && pv.push !== undefined) return pv.push === true;
    return current.agents.landing.localMerge[projectId]?.push === true;
  };
  const coveredPush = new Set<string>();
  for (const [projectId, mode] of Object.entries(nextModes)) {
    if (mode === landingModeOf(current, projectId)) continue;
    plan.modes.push(mode);
    if (mode === 'manual') continue;
    const p = s.projects.get(projectId);
    if (!p?.trusted) throw new IpcError('How work lands can only be set for a trusted project.', 'forbidden');
    if (mode !== 'merge_main') continue;
    const checks = await s.checks.forProject(projectId).catch(() => undefined);
    if (!checks?.checks.length) throw new IpcError(NO_CHECKS_FOR_MERGE_MAIN, 'forbidden');
    const push = pushAfter(projectId);
    if (s.store.ui.kv.get(LOCALMERGE_CONFIRMED_KEY(projectId))) continue;
    const name = safeDialogText(p.name);
    plan.questions.push({
      ask: {
        title: push ? `Merge Verified work into main in ${name} and push it?` : `Merge Verified work into main in ${name}?`,
        message: push
          ? 'oIDE will merge Verified work into main and push it, with no pull request: oldest first, once all of these are true:'
          : 'oIDE will merge Verified work into main, with no pull request: oldest first, once all of these are true:',
        detail: [
          '• The work passed the verification gate, and the project’s checks passed again with main merged in (several changes may be checked together, on the tree main ends at).',
          '• The work touches no path that always needs a person, and its card is not in Won’t do.',
          ...(checks.accepted ? [] : ['• You accepted the project’s checks on this computer. oIDE asks you that next, with every command.']),
          '',
          ...(push
            ? [
                'Main moves on its upstream only as a fast-forward, never a force-push. The merge is built with git, not in your project folder: nothing you change, commit or check out there holds it or is ever pushed.',
                'Your project folder follows when git can fast-forward it without touching your changes; otherwise it is left exactly as it is.',
              ]
            : [
                'Main moves only as a fast-forward, where main is checked out (usually your project folder); git never overwrites your changes there.',
                'An uncommitted change to a file the work changes holds that work until you commit or discard it. A merge, rebase, revert or cherry-pick in progress where main is checked out holds all landing until it ends.',
              ]),
          '',
          'It never rebases or resets. Each merge’s notice offers Revert this merge (a revert commit). Pause it from the status bar at any time. On this computer only.',
        ].join('\n'),
        confirmLabel: push ? 'Merge and push' : 'Merge into main',
        danger: true,
      },
      refused: 'How work lands was not changed.',
      // It says whether oIDE pushes too, so it covers both values.
      covers: [`agents.landing.mode.${projectId}`, `agents.landing.localMerge.${projectId}.push`],
    });
    plan.confirmed.push(LOCALMERGE_CONFIRMED_KEY(projectId));
    if (push) coveredPush.add(projectId);
  }
  for (const projectId of new Set([...Object.keys(nextModes), ...Object.keys(pushPatch)])) {
    // Asked when push takes effect with this patch: on, in a project that merges into main. Elsewhere "and push" waits
    // unused, and is asked about once the mode makes it count.
    const modeBefore = landingModeOf(current, projectId);
    if ((nextModes[projectId] ?? modeBefore) !== 'merge_main' || !pushAfter(projectId) || coveredPush.has(projectId)) continue;
    const modeChanges = modeBefore !== 'merge_main';
    if (!modeChanges && current.agents.landing.localMerge[projectId]?.push === true) continue;
    const p = s.projects.get(projectId);
    if (!p?.trusted) throw new IpcError('How work lands can only be set for a trusted project.', 'forbidden');
    plan.questions.push({
      ask: {
        title: `Also push main in ${safeDialogText(p.name)} after each merge?`,
        message: modeChanges
          ? 'This turns Merge into main on: oIDE merges Verified work into main with no pull request. After each merge, it pushes the merge to main on its upstream with your own git sign-in.'
          : 'After each merge, oIDE pushes the merge to main on its upstream with your own git sign-in.',
        detail: 'Only as a fast-forward of the upstream’s main, never a force-push, and never from your project folder, so nothing of yours there is published. If the upstream moved, its new main is merged into the work and checked again first. A push the remote refuses for another reason lands nothing and stops the queue until the upstream’s main moves, you turn push off, or you resume landing.',
        confirmLabel: 'Push after each merge',
        danger: true,
      },
      refused: modeChanges ? 'How work lands was not changed.' : '“And push” was not turned on.',
      covers: [...(modeChanges ? [`agents.landing.mode.${projectId}`] : []), `agents.landing.localMerge.${projectId}.push`],
    });
  }
}

/**
 * "Merge into main" was just turned on for these projects: where the declared checks are not accepted on this computer,
 * the person is asked to accept them at once, as nothing lands without it. A separate yes, asked once the mode is saved:
 * declining it keeps the mode. Returns what to tell the person when nothing lands yet (`say` of `settings.update`; short,
 * so it survives the cut of a long answer to the orchestrator), or undefined. Never throws: the settings are saved.
 */
async function askChecksForMergeMain(s: Services, ctx: MainContext, projectIds: readonly string[]): Promise<string | undefined> {
  const held: string[] = [];
  for (const id of projectIds) {
    const p = s.projects.get(id);
    if (!p) continue;
    let outcome: 'accepted' | 'declined' | 'changed' | 'failed' = 'accepted';
    try {
      const list = await s.checks.forProject(id);
      if (list.accepted) continue;
      await askToAcceptChecks(s, ctx, p, list);
    } catch (err) {
      const code = err instanceof IpcError ? err.code : undefined;
      outcome = code === 'conflict' ? 'changed' : code === 'declined' ? 'declined' : 'failed';
      if (outcome === 'failed') ctx.log.warn('checks: could not ask to accept them after Merge into main', err);
      const why = { changed: 'its checks changed while the question was open, so they were not accepted', declined: 'its checks were not accepted', failed: 'its checks could not be accepted' }[outcome];
      held.push(`Nothing lands yet in ${safeDialogText(p.name, { max: 60 })}: ${why}.`);
    }
    void ctx.telemetry?.service.track('landing_checks_asked', { outcome });
  }
  return held.length ? `${held.join(' ')} Merge into main stays on; accept the checks in Settings › Projects › Checks.` : undefined;
}

/** Set once a person confirmed turning auto-merge on for a project (main writes it, never the renderer). */
export const AUTOMERGE_CONFIRMED_KEY = (projectId: string) => `automerge-confirmed:${projectId}`;

/**
 * Settings › Projects › Ask the forge to merge verified pull requests (ADR 0038). Turning anything on
 * needs a trusted project. The first time the switch goes on for a project, and every time "Merge even
 * without required checks" goes on, a native confirmation in main says exactly what will happen.
 * Turning things off needs nothing.
 */
function planAutoMerge(s: Services, agents: unknown, plan: SettingsPlan): void {
  // `null` resets it to the default (off everywhere): nothing to confirm.
  if (!isObj(agents) || !isObj(agents.landing) || agents.landing.autoMerge === undefined || agents.landing.autoMerge === null) return;
  const patch = agents.landing.autoMerge;
  if (!isObj(patch)) throw new IpcError('Invalid settings: agents.landing.autoMerge', 'invalid_input');
  const current = s.store.settings.get().agents.landing.autoMerge;
  for (const [projectId, v] of Object.entries(patch)) {
    if (!isObj(v)) continue;
    const cur = current[projectId];
    const turnsOn = v.on === true && !cur?.on;
    const unguarded = v.withoutRequiredChecks === true && !cur?.withoutRequiredChecks;
    if (!turnsOn && !unguarded) continue;
    const p = s.projects.get(projectId);
    if (!p?.trusted) throw new IpcError('Auto-merge can only be turned on for a trusted project.', 'forbidden');
    const name = safeDialogText(p.name);
    if (turnsOn && !s.store.ui.kv.get(AUTOMERGE_CONFIRMED_KEY(projectId))) {
      plan.questions.push({
        ask: {
          title: `Ask GitHub to merge verified pull requests in ${name}?`,
          message: 'oIDE will ask GitHub to merge a pull request once all of these are true, and GitHub does the merge when its own required checks and reviews pass.',
          detail: [
            '• oIDE opened the pull request for the agent, and it is not a draft.',
            '• The agent’s work passed the verification gate, and the pull request’s latest commit is exactly that verified work.',
            '• The work touches no path that always needs a person.',
            '• The base branch requires checks or reviews (unless you turn on “Merge even without required checks”).',
            '',
            'oIDE never merges by itself. A new unverified commit turns auto-merge off again. You can turn it off for any pull request in Review.',
          ].join('\n'),
          confirmLabel: 'Turn on',
          danger: true,
        },
        refused: 'Auto-merge was not turned on.',
        covers: [`agents.landing.autoMerge.${projectId}.on`],
      });
      plan.confirmed.push(AUTOMERGE_CONFIRMED_KEY(projectId));
    }
    if (unguarded) {
      plan.questions.push({
        ask: {
          title: `Merge even without required checks in ${name}?`,
          message: 'When the base branch requires no check and no review, GitHub merges a pull request the moment oIDE asks.',
          detail: 'Verified work would then land on the base branch without CI or a person looking at it. Only for repositories where you are the only one working.',
          confirmLabel: 'Merge without required checks',
          danger: true,
        },
        refused: '“Merge even without required checks” was not turned on.',
        covers: [`agents.landing.autoMerge.${projectId}.withoutRequiredChecks`],
      });
    }
  }
}

/**
 * Settings › Extensions › Marketplace index URL. Empty (the default) means the bundled index only.
 * A remote URL decides which extensions the Marketplace offers, so setting or changing one needs a
 * native confirmation in main that shows its origin in full; it must be https with no credentials.
 * Clearing it needs none.
 */
function planMarketplaceIndex(s: Services, marketplace: unknown, plan: SettingsPlan): void {
  if (!isObj(marketplace) || typeof marketplace.indexUrl !== 'string') return;
  const url = marketplace.indexUrl.trim();
  if (marketplace.indexUrl !== url) throw new IpcError('The marketplace index URL may not start or end with spaces.', 'invalid_input');
  if (!url || url === s.store.settings.get().marketplace.indexUrl) return;
  const problem = marketplaceIndexUrlProblem(url);
  if (problem) throw new IpcError(problem, 'invalid_input');
  plan.questions.push({
    ask: {
      title: 'Use this marketplace index?',
      message: 'oIDE will download the list of extensions offered in the Marketplace from this address, instead of using only the list built into the app.',
      detail: `Origin: ${dialogOrigin(url) ?? '(not a valid URL)'}\nURL: ${safeDialogText(url)}\n\nWhoever controls this address decides which extensions you are offered. Only continue if you trust it.`,
      confirmLabel: 'Use this index',
      danger: true,
    },
    refused: 'The marketplace index URL was not changed.',
    covers: ['marketplace.indexUrl'],
  });
}

/** Env names whose values a confirmation shows as the name only. */
const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASS|CRED|AUTH|COOKIE|SESSION|SIGNATURE|PRIVATE/i;

export interface ModelLike {
  id: string;
  name?: unknown;
  model?: unknown;
  provider?: unknown;
  baseUrl?: unknown;
  extraEnv: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const envJson = (env: Record<string, unknown> | undefined) => JSON.stringify(Object.entries(env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** SEC-31: a custom model base URL is http(s), with no `user:password@` part. Returns the problem, if any. */
export function baseUrlProblem(baseUrl: string): string | undefined {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return 'The base URL is not a valid URL.';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'The base URL must start with https:// (or http:// for a local server).';
  if (u.username || u.password) return 'The base URL may not contain a user name or password; enter the key in its own field.';
  return undefined;
}

/**
 * The confirmation text for one custom model: where its agents' traffic goes, and with what env.
 * The origin comes first and in full; only the display name is shortened (from the middle).
 */
export function describeCustomModel(m: ModelLike): string {
  const env = Object.entries(m.extraEnv);
  const url = typeof m.baseUrl === 'string' && m.baseUrl ? m.baseUrl : undefined;
  return [
    safeDialogText(m.name, { max: 80 }) || safeDialogText(m.id),
    ...(url ? [`  Endpoint: ${dialogOrigin(url) ?? '(not a valid URL)'}`, `  Base URL: ${safeDialogText(url)}`] : []),
    `  Provider: ${safeDialogText(m.provider)}`,
    ...(m.model !== undefined ? [`  Model: ${safeDialogText(m.model, { max: 120 })}`] : []),
    `  Env:${env.length ? '' : ' (none)'}`,
    ...env.map(([k, v]) => (SECRET_ENV_NAME.test(k) ? `    ${safeDialogText(k)} (value hidden)` : `    ${safeDialogText(k)}=${safeDialogText(v)}`)),
  ].join('\n');
}

function planCustomModels(s: Services, models: unknown, plan: SettingsPlan): void {
  if (!isObj(models) || !Array.isArray(models.custom)) return;
  const next: CustomModel[] = [];
  for (const raw of models.custom) {
    const r = CustomModel.safeParse(raw);
    if (!r.success) throw new IpcError(`Invalid custom model: ${r.error.issues[0]?.path.join('.')}: ${r.error.issues[0]?.message}`, 'invalid_input');
    next.push(r.data);
  }
  for (const m of next) {
    const problem = m.baseUrl ? baseUrlProblem(m.baseUrl) : undefined;
    if (problem) throw new IpcError(problem, 'invalid_input');
  }
  const entries = next.flatMap((m) => Object.entries(m.extraEnv));
  const names = [...new Set(entries.filter(([k]) => !isAllowedModelEnvKey(k)).map(([k]) => safeDialogText(k, { max: 60 })))];
  if (names.length) {
    throw new IpcError(
      `A custom model may not set ${names.join(', ')}. Allowed environment variables: ${MODEL_ENV_ALLOW_LIST.join(', ')}, VERTEX_REGION_<MODEL>. The base URL, model and key have their own fields.`,
      'invalid_input',
    );
  }
  const values = [...new Set(entries.filter(([k, v]) => !isAllowedModelEnvEntry(k, v)).map(([k]) => k))];
  if (values.length) {
    throw new IpcError(
      `Invalid value for ${values.join(', ')}: regions look like eu-west-1, project ids like my-project-123, model names may not contain / @ ? #, token counts are whole numbers up to 1000000.`,
      'invalid_input',
    );
  }
  const cur = new Map(s.store.settings.get().models.custom.map((m) => [m.id, m]));
  const changed = next.filter((m) => {
    const prev = cur.get(m.id);
    return !prev || prev.provider !== m.provider || (prev.baseUrl ?? '') !== (m.baseUrl ?? '') || envJson(prev.extraEnv) !== envJson(m.extraEnv);
  });
  if (!changed.length) return;
  // The list is saved as a whole: a model it drops, or renames beside the ones shown, is not in the dialog.
  const kept = next.filter((m) => !changed.includes(m));
  const onlyShown = [...cur.keys()].every((id) => next.some((m) => m.id === id)) && kept.every((m) => isDeepStrictEqual(m, cur.get(m.id)));
  plan.questions.push({
    ask: {
      title: 'Use this model endpoint?',
      message: `Agents that use ${changed.length === 1 ? 'this model' : 'these models'} will send your code and prompts to the endpoint below, with these environment variables.`,
      detail: `${changed.map(describeCustomModel).join('\n\n')}\n\nOnly continue if you entered these values yourself.`,
      confirmLabel: 'Use this model',
      danger: true,
    },
    refused: 'The custom model was not changed.',
    covers: onlyShown ? ['models.custom'] : [],
  });
}
