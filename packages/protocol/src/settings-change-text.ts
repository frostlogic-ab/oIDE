import { AGENT_PROVIDER_LABELS, PERMISSION_MODE_LABELS } from './agent.js';
import { LINE_CHOICE_WORDS, LINE_SETTING_DEFS, settingsPatchLeaves } from './autopilot-line.js';

/**
 * A `settings.update` patch in plain words for the orchestrator's countdown (wiki orchestrator.md › Voice approvals):
 * "Change Max running to 5", "Turn on Reviewer", "Change 3 settings: …". A text value shows only for a setting listed
 * here as safe to show. Every other text (extra CLI flags, a custom model's environment, a key this file does not
 * know) may hold a secret, so the line gives the setting's name alone.
 */

/** Longest title, name or text value on the countdown's line. */
export const CONFIRM_NAME_MAX = 80;

/** Free text on one line, without control or invisible (bidi, zero-width) characters, at most `max` characters. */
export function plainText(text: string, max: number): string {
  const clean = text.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  const chars = [...clean];
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

interface SettingText {
  /** The settings path; `*` stands for a project id. */
  path: string;
  name: string;
  /** Its text values may be shown: a closed choice, a model, a path. Never set for text that can hold a secret. */
  text?: true;
  words?: Readonly<Record<string, string>>;
  percent?: true;
  /** Said after a number ("seconds"). */
  unit?: string;
  /** A time in ms since the epoch; 0 is off. */
  until?: true;
  /** What is inside it are entries of the same kind (a shortcut's command, a model family), shown as they are. */
  entries?: true;
}

const CLI_NAMES = AGENT_PROVIDER_LABELS;
const cliSettings = (key: keyof typeof CLI_NAMES): SettingText[] => [
  { path: `${key}.cliPath`, name: `${CLI_NAMES[key]} CLI path`, text: true },
  { path: `${key}.defaultMode`, name: `${CLI_NAMES[key]} default mode`, text: true, words: PERMISSION_MODE_LABELS },
  { path: `${key}.allowBypass`, name: `Allow Bypass for ${CLI_NAMES[key]}` },
  { path: `${key}.extraFlags`, name: `${CLI_NAMES[key]} extra CLI flags` },
  { path: `${key}.defaultModel`, name: `${CLI_NAMES[key]} model`, text: true },
];

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The settings by path. The Autopilot line's own labels come first; an entry below with the same path replaces one. */
const SETTINGS: readonly SettingText[] = [
  ...LINE_SETTING_DEFS.map((d): SettingText => ({
    path: d.perProject ? `${d.path}.*` : d.path,
    name: capital(d.label),
    // The line's texts are closed choices, CLIs, extension ids and path patterns.
    text: true,
    ...(d.percent ? { percent: true } : {}),
  })),
  ...cliSettings('claude'),
  ...cliSettings('antigravity'),
  ...cliSettings('codex'),
  { path: 'models.defaultPresetId', name: 'Default focus', text: true },
  { path: 'models.presets', name: 'Focus presets' },
  { path: 'models.defaultEffort', name: 'Default effort', text: true },
  { path: 'models.custom', name: 'Custom models' },
  { path: 'models.versions', name: 'Model version', text: true, entries: true },
  { path: 'agents.maxRunning', name: 'Max running' },
  { path: 'agents.worktreeLocation', name: 'Worktree location', text: true, words: { 'app-data': "oIDE's app data", sibling: 'next to the project' } },
  { path: 'agents.cleanup', name: 'Clean up worktrees', text: true, words: { 'after-7-days': 'after 7 days', 'right-away': 'right away' } },
  { path: 'agents.agentsCanStartAgents', name: 'Agents can start agents' },
  { path: 'agents.contextWarnAt', name: 'Context ring turns amber at', percent: true },
  { path: 'agents.contextSuggestCompactAt', name: 'Suggest /compact at', percent: true },
  { path: 'agents.notifications.needsPermission', name: 'Notifications when an agent needs permission' },
  { path: 'agents.notifications.readyForReview', name: 'Notifications when an agent is ready for review' },
  { path: 'agents.notifications.error', name: 'Notifications when an agent has an error' },
  { path: 'agents.notifications.hasQuestion', name: 'Notifications when an agent has a question' },
  { path: 'agents.notifications.badge', name: 'App icon badge' },
  { path: 'agents.notifications.snoozedUntil', name: 'Do not disturb', until: true },
  { path: 'agents.fetchIntervalMinutes', name: 'Fetch from remotes every', unit: 'minutes' },
  { path: 'agents.collaboration.overlapNotices', name: 'Tell agents when they change the same files' },
  { path: 'agents.autoFixPrs.conflicts', name: 'Fix pull request conflicts on their own' },
  { path: 'agents.autoFixPrs.ci', name: 'Fix failed pull request CI on its own' },
  { path: 'agents.verification.reviewerModel', name: 'Reviewer model on Claude Code', text: true },
  { path: 'agents.verification.reviewerAgyModel', name: 'Reviewer model on Antigravity', text: true },
  { path: 'agents.landing.openPr', name: 'Open a pull request', text: true, words: { verified: 'once the work is verified' } },
  { path: 'agents.landing.autoMerge.*.on', name: 'Forge auto-merge' },
  { path: 'agents.landing.autoMerge.*.method', name: 'Forge auto-merge method', text: true },
  { path: 'agents.landing.autoMerge.*.withoutRequiredChecks', name: 'Forge auto-merge without required checks' },
  { path: 'agents.landing.autoMerge.*.holdWhileMainRed', name: 'Hold forge auto-merge while main fails' },
  { path: 'agents.landing.localMerge.*.on', name: 'Merge into main on its own' },
  { path: 'agents.landing.localMerge.*.push', name: 'Push main after each merge' },
  { path: 'agents.autopilot.maxHours', name: 'Working time per card', unit: 'hours' },
  { path: 'agents.autopilot.pick', name: 'How Autopilot picks an account', text: true, words: { spawn_default: "Spawn's default", round_robin: 'round robin', least_usage: 'the least used' } },
  { path: 'agents.autopilot.models.*.presetId', name: 'Builder focus', text: true },
  { path: 'agents.autopilot.models.*.model.model', name: 'Builder model', text: true },
  { path: 'agents.autopilot.models.*.model.effort', name: 'Builder effort', text: true },
  { path: 'agents.autopilot.models.*.antigravity', name: 'Builder model on Antigravity', text: true },
  { path: 'agents.autopilot.models.*.codex', name: 'Builder model on Codex', text: true },
  { path: 'techniques', name: 'Techniques' },
  { path: 'accounts.defaultLabel', name: "Default account's name", text: true },
  { path: 'accounts.list', name: 'Claude Code accounts' },
  { path: 'accounts.spawnDefault', name: 'Account Spawn picks first' },
  // A rule can hold a whole command line, with what is in it.
  { path: 'permissions.alwaysAllowed', name: 'Always allowed rules' },
  { path: 'permissions.alwaysDenied', name: 'Always denied rules' },
  { path: 'permissions.defaults.editFiles', name: 'Edit files', text: true },
  { path: 'permissions.defaults.shell', name: 'Shell commands', text: true },
  { path: 'permissions.defaults.network', name: 'Network', text: true },
  { path: 'ui.accent', name: 'Accent colour', text: true },
  { path: 'ui.agentsView', name: 'Agents view', text: true },
  { path: 'privacy.usageAnalytics', name: 'Share anonymous usage analytics' },
  { path: 'privacy.errorReports', name: 'Send crash and error reports' },
  { path: 'ui.crashReports', name: 'Save crash reports on this computer' },
  { path: 'editor.npmVersions', name: 'Show newer npm versions' },
  { path: 'editor.autoSave', name: 'Auto save' },
  { path: 'artifacts.allowedHosts', name: 'Sites artifacts may load from' },
  { path: 'artifacts.keepVersions', name: 'Versions kept per artifact', text: true },
  { path: 'updates.channel', name: 'Update channel', text: true },
  { path: 'updates.checkAutomatically', name: 'Check for updates automatically' },
  { path: 'updates.downloadAutomatically', name: 'Download updates automatically' },
  { path: 'updates.installOnQuit', name: 'Install updates when oIDE closes' },
  { path: 'keybindings', name: 'Shortcut for', text: true, entries: true },
  { path: 'orchestrator.enabled', name: 'Orchestrator' },
  { path: 'orchestrator.provider', name: 'Orchestrator CLI', text: true },
  { path: 'orchestrator.model', name: 'Orchestrator model', text: true },
  { path: 'orchestrator.effort', name: 'Orchestrator effort', text: true },
  { path: 'orchestrator.pushToTalk', name: 'Push to talk', text: true },
  { path: 'orchestrator.tapSend', name: 'When I tap to talk, send', text: true, words: { pause: 'when I pause', press: 'when I press again' } },
  { path: 'orchestrator.wakeWord', name: 'Wake word' },
  { path: 'orchestrator.microphoneId', name: 'Microphone' },
  { path: 'orchestrator.microphoneLabel', name: 'Microphone name', text: true },
  { path: 'orchestrator.sttModel', name: 'Speech model', text: true },
  { path: 'orchestrator.sttLanguage', name: 'Spoken language', text: true },
  { path: 'orchestrator.voice.id', name: 'Voice', text: true },
  { path: 'orchestrator.voice.speed', name: 'Voice speed' },
  { path: 'orchestrator.speakReplies', name: 'Speak replies' },
  { path: 'orchestrator.announceEvents', name: 'Tell me when agents finish or need me' },
  { path: 'orchestrator.announceScope', name: 'What the orchestrator is told at once', text: true, words: { needed: 'what matters now', all: 'everything' } },
  { path: 'orchestrator.confirmSeconds', name: 'Countdown', unit: 'seconds' },
  { path: 'orchestrator.bypassApprovals', name: 'Bypass all permissions' },
  { path: 'orchestrator.startOnPartial', name: 'Start working before I finish talking' },
  { path: 'orchestrator.tapPauseMs', name: 'Pause before sending', unit: 'ms' },
  { path: 'orchestrator.voiceMode', name: 'Voice mode', text: true },
  { path: 'orchestrator.realtimeModel', name: 'Cloud voice model', text: true },
  { path: 'orchestrator.realtimeVoice', name: 'Cloud voice', text: true },
  { path: 'orchestrator.presentation', name: 'Orchestrator works by default in', text: true, words: { drive: 'drive mode', background: 'the background' } },
  { path: 'orchestrator.driveSpeed', name: 'Drive speed', text: true },
];
const SETTING_TEXTS: ReadonlyMap<string, SettingText> = new Map(SETTINGS.map((t) => [t.path, t]));

/** `apiKey` → "api key", `after-7-days` → "after 7 days". */
const words = (segment: string) => segment.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').toLowerCase();

/** The listed setting `path` is, or is inside of (the longest), with the project it is for and what is left of the path. */
function settingAt(path: string): { def?: SettingText; projectId?: string; rest: string[] } {
  const parts = path.split('.');
  for (let n = parts.length; n > 0; n--) {
    const own = parts.slice(0, n);
    const exact = SETTING_TEXTS.get(own.join('.'));
    if (exact) return { def: exact, rest: parts.slice(n) };
    // A project's own setting sits at `<path>.<project id>`, three or more segments deep.
    for (let at = 3; at < n; at++) {
      const def = SETTING_TEXTS.get(own.map((p, i) => (i === at ? '*' : p)).join('.'));
      if (def) return { def, projectId: own[at]!, rest: parts.slice(n) };
    }
  }
  return { rest: parts };
}

/** The new value in a few words; undefined when it must not, or cannot, be shown. */
function valueText(def: SettingText | undefined, inside: boolean, value: unknown): string | undefined {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  // Numbers and text of a setting this file does not know may be anything.
  if (!def || inside) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (def.until) return value > 0 ? `on until ${new Date(value).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'off';
    if (def.percent) return `${Math.round(value * 100)}%`;
    return `${value >= 10_000 ? value.toLocaleString('en-US') : value}${def.unit ? ` ${def.unit}` : ''}`;
  }
  const choice = (v: string) => {
    const known = [def.words, LINE_CHOICE_WORDS, CLI_NAMES].find((w) => w && Object.hasOwn(w, v)) as Readonly<Record<string, string>> | undefined;
    return known ? known[v]! : plainText(v, CONFIRM_NAME_MAX);
  };
  if (typeof value === 'string') return def.text ? choice(value) || 'empty' : undefined;
  if (Array.isArray(value)) {
    if (value.length === 0) return 'none';
    if (def.text && value.every((v) => typeof v === 'string')) return plainText(value.map(choice).join(', '), CONFIRM_NAME_MAX);
    return value.length === 1 ? '1 entry' : `${value.length} entries`;
  }
  return undefined;
}

/**
 * The countdown's line for a settings patch: `Change Max running to 5`, `Turn off Speak replies`, `Reset Max running to
 * its default` (a `null`), or `Change 3 settings: Max running: 5, …`. A list longer than `max` says how many more there
 * are. `projectName` names the project of a setting kept per project. Undefined for a patch that names no setting.
 */
export function settingsChangeLine(patch: unknown, max: number, projectName: (id: string) => string | undefined = () => undefined): string | undefined {
  const changes = settingsPatchLeaves(patch).map(({ path, value }) => {
    const { def, projectId, rest } = settingAt(path);
    const inside = rest.length > 0 && !def?.entries;
    const tail = plainText(def?.entries ? rest.join('.') : rest.map(words).join(' '), CONFIRM_NAME_MAX);
    // `agents: null` resets a whole section.
    const own = def ? `${def.name}${tail ? ` ${tail}` : ''}` : `${capital(tail)}${rest.length === 1 ? ' settings' : ''}`;
    const name = projectId === undefined ? own : `${own} ${projectName(projectId) ? `in ${projectName(projectId)}` : 'for a project'}`;
    return { name, reset: value === null, value: value === null ? 'default' : valueText(def, inside, value), flag: typeof value === 'boolean' ? value : undefined };
  });
  const [first] = changes;
  if (!first) return undefined;
  if (changes.length === 1) {
    if (first.reset) return `Reset ${first.name} to default`;
    if (first.flag !== undefined) return `Turn ${first.flag ? 'on' : 'off'} ${first.name}`;
    return `Change ${first.name}${first.value === undefined ? '' : ` to ${first.value}`}`;
  }
  const items = changes.map((c) => (c.value === undefined ? c.name : `${c.name}: ${c.value}`));
  const line = (shown: number) => `Change ${items.length} settings: ${items.slice(0, shown).join(', ')}${shown < items.length ? ` and ${items.length - shown} more` : ''}`;
  let shown = items.length;
  while (shown > 1 && line(shown).length > max) shown--;
  return line(shown);
}
