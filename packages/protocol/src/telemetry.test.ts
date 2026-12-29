import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  appVersionValue,
  BuiltinExtensionId,
  BUILTIN_SLASH_COMMANDS,
  cliVersionBucket,
  contextBucket,
  countBucket,
  durationBucket,
  memoryBucket,
  modelFamilyOf,
  OFFICIAL_UMAMI_HOST,
  OFFICIAL_UMAMI_WEBSITE_ID,
  screenBucket,
  screenPath,
  Settings,
  settingKeysOf,
  slashCommandOf,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_EVENTS,
  TELEMETRY_PATHS,
  TelemetryTrackInput,
  telemetryTarget,
  tokenBucket,
  toolCategoryOf,
  validateTelemetryEvent,
} from './index.js';
import { TELEMETRY_EVENT_SECTIONS } from './telemetry/catalogue.js';

describe('telemetry catalogue', () => {
  it('declares every event name in exactly one section file', () => {
    // TELEMETRY_EVENTS spreads the sections: a name declared twice would silently overwrite the first.
    const seen = new Map<string, number>();
    TELEMETRY_EVENT_SECTIONS.forEach((section, i) => {
      for (const name of Object.keys(section)) {
        expect(seen.has(name), `${name} is declared in sections ${seen.get(name)} and ${i}`).toBe(false);
        seen.set(name, i);
      }
    });
    const total = TELEMETRY_EVENT_SECTIONS.reduce((n, section) => n + Object.keys(section).length, 0);
    expect(total).toBe(TELEMETRY_EVENT_NAMES.length);
  });

  it('drops unknown event names', () => {
    expect(validateTelemetryEvent('not_an_event', {})).toBeNull();
    expect(validateTelemetryEvent('__proto__', {})).toBeNull();
    expect(validateTelemetryEvent(42, {})).toBeNull();
  });

  it('strips properties the event does not declare', () => {
    const v = validateTelemetryEvent('agent_merged', {
      result: 'merged',
      branch: 'feature/secret',
      path: 'C:\\x',
    });
    expect(v).toEqual({ name: 'agent_merged', props: { result: 'merged' } });
  });

  it('drops the event when a declared property has a value outside its schema (no free text)', () => {
    expect(validateTelemetryEvent('agent_merged', { result: 'my-branch' })).toBeNull();
    expect(validateTelemetryEvent('setting_changed', { key: 'models.custom' })).toBeNull();
    expect(
      validateTelemetryEvent('command_palette_used', { command: 'my-extension.secret' }, 'renderer'),
    ).toBeNull();
    expect(
      validateTelemetryEvent('extension_installed', { extension: '../../etc/passwd', source: 'marketplace' }),
    ).toBeNull();
    expect(
      validateTelemetryEvent('cli_unknown_event', { event_type: 'system/C:\\Users\\x', count: 1 }),
    ).toBeNull();
  });

  it('builtin_extension_status carries the built-in id, state and scope only, for built-in extensions only, from main only', () => {
    const ok = { extension: '@oide/ext-spannercg', state: 'error', scope: 'project' };
    expect(validateTelemetryEvent('builtin_extension_status', { ...ok, text: 'Could not index C:\\code\\secret', detail: 'ENOSPC', projectId: 'p1', progress: 0.4 })).toEqual({ name: 'builtin_extension_status', props: ok });
    for (const state of ['working', 'ok', 'attention']) expect(validateTelemetryEvent('builtin_extension_status', { ...ok, state, scope: 'global' })).not.toBeNull();
    for (const extension of ['my-local-thing', 'oide-playwright-runner', '@oide/ext-acme-internal']) expect(validateTelemetryEvent('builtin_extension_status', { ...ok, extension })).toBeNull();
    expect(validateTelemetryEvent('builtin_extension_status', { ...ok, state: 'Indexing failed' })).toBeNull();
    expect(validateTelemetryEvent('builtin_extension_status', { ...ok, scope: 'p1' })).toBeNull();
    expect(validateTelemetryEvent('builtin_extension_status', ok, 'renderer')).toBeNull();
    // The ids are the extensions in extensions/.
    const dir = new URL('../../../extensions/', import.meta.url);
    const shipped = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'node_modules')
      .map((e) => (JSON.parse(readFileSync(new URL(`${e.name}/package.json`, dir), 'utf8')) as { name: string }).name);
    expect([...BuiltinExtensionId.options].sort()).toEqual(shipped.sort());
  });

  it('artifact retrieval events take enums and buckets only, from main only (ADR 0014)', () => {
    expect(validateTelemetryEvent('artifact_retrieval_started', { trigger: 'import', kind: 'design', source: 'claude', url: 'https://claude.ai/artifact/x' })).toEqual({
      name: 'artifact_retrieval_started',
      props: { trigger: 'import', kind: 'design', source: 'claude' },
    });
    // ADR 0047: a Figma frame is a source; never the link itself.
    expect(validateTelemetryEvent('artifact_retrieval_started', { trigger: 'retry', kind: 'design', source: 'figma' })).not.toBeNull();
    expect(validateTelemetryEvent('artifact_retrieval_started', { trigger: 'import', kind: 'design', source: 'https://www.figma.com/design/abc' })).toBeNull();
    expect(validateTelemetryEvent('artifact_retrieval_finished', { trigger: 'update', outcome: 'agent_stopped', kind: 'doc', files: '2-5' })).not.toBeNull();
    expect(validateTelemetryEvent('artifact_retrieval_finished', { trigger: 'update', outcome: 'No tool can read it', kind: 'doc', files: '2-5' })).toBeNull();
    expect(validateTelemetryEvent('artifact_retrieval_finished', { trigger: 'update', outcome: 'ready', kind: 'doc', files: 12 })).toBeNull();
    expect(validateTelemetryEvent('artifact_retrieval_started', { trigger: 'import', kind: 'design', source: 'claude' }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('artifact_imported', { source: 'folder', kind: 'design', linked: false, format: 'html', files: '21-100' })).not.toBeNull();
    expect(TELEMETRY_EVENT_NAMES).not.toContain('artifact_fetch_with_agent_started');
  });

  it('board_plan_started says where Plan with an agent was opened (header or the Agent panel), how many screenshots came and how many conversations it started alongside, from main only', () => {
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'agent_panel', images: '1', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'default', goal: 'Add SSO' })).toEqual({
      name: 'board_plan_started',
      props: { context: '0', source: 'agent_panel', images: '1', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'default' },
    });
    // The planner's model: the project's default, or the family picked in the dialog; never a model id.
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'haiku' })).not.toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'claude-haiku-5-5' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '2-5', source: 'header', images: '0', alongside: '2-5', design_changes: '0', design_since: 'none', covered: 'none', model: 'default' })).not.toBeNull();
    // A design's Plan the build… (screen-artifacts.md › Plan the build), planned again: how many files changed since.
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '6-20', design_since: 'none', covered: 'none', model: 'default' })).not.toBeNull();
    // Changes since: the default kept (and which rule gave it) or what the person picked instead; never anything else.
    for (const design_since of ['last_planned', 'cards', 'first_build', 'picked_version', 'picked_whole'])
      expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '1', design_since, covered: 'none', model: 'default' })).not.toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '1', design_since: 'v3', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '1', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: 7, design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'chat', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', images: 3, alongside: '0', design_changes: '0', design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', images: '0', alongside: 2, design_changes: '0', design_since: 'none', covered: 'none' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '0', source: 'header', images: '0', alongside: '1', design_changes: '0', design_since: 'none', covered: 'none' }, 'renderer')).toBeNull();
    // Planned again while already on cards: plan only what's not covered, or all of it.
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'missing', model: 'default' })).not.toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'some' })).toBeNull();
    expect(validateTelemetryEvent('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '0', design_since: 'none' })).toBeNull();
  });

  it('gate_batch takes its outcome and buckets only, from main only: never a title, a path or check output', () => {
    const ok = { outcome: 'culprit_found', size: '2-5', runs: '2-5', check_ms: '5-15m', held_ms: '10s-1m' };
    expect(validateTelemetryEvent('gate_batch', { ...ok, project: 'C:\\code\\secret', title: 'Add search', output: 'FAIL src/a.test.ts' })).toEqual({ name: 'gate_batch', props: ok });
    for (const outcome of ['passed', 'culprit_found', 'base_failing', 'together_only', 'fell_back', 'cancelled']) expect(validateTelemetryEvent('gate_batch', { ...ok, outcome })).not.toBeNull();
    // The old outcomes and the per-part events are gone: one event per batch.
    for (const outcome of ['failed', 'main_fails', 'unknown', 'stopped', 'too_few', 'Add search failed']) expect(validateTelemetryEvent('gate_batch', { ...ok, outcome })).toBeNull();
    expect(validateTelemetryEvent('gate_batch', { ...ok, part: 'part' })).toEqual({ name: 'gate_batch', props: ok });
    // Counts and times are buckets, never raw numbers or text.
    expect(validateTelemetryEvent('gate_batch', { ...ok, size: 3 })).toBeNull();
    expect(validateTelemetryEvent('gate_batch', { ...ok, runs: 'pnpm test' })).toBeNull();
    expect(validateTelemetryEvent('gate_batch', { ...ok, held_ms: 90_000 })).toBeNull();
    const { held_ms: _h, ...noHeld } = ok;
    expect(validateTelemetryEvent('gate_batch', noHeld)).toBeNull();
    expect(validateTelemetryEvent('gate_batch', ok, 'renderer')).toBeNull();
    for (const [prop, schema] of Object.entries(TELEMETRY_EVENTS.gate_batch.props.shape)) {
      expect((schema as { safeParse(v: unknown): { success: boolean } }).safeParse('Add search / C:\\Users\\x').success, `gate_batch.${prop}`).toBe(false);
    }
  });

  it('artifact_agent_started says how many live conversations of the artifact it started alongside', () => {
    expect(validateTelemetryEvent('artifact_agent_started', { kind: 'board', mode: 'auto', alongside: '1' })).toEqual({ name: 'artifact_agent_started', props: { kind: 'board', mode: 'auto', alongside: '1' } });
    expect(validateTelemetryEvent('artifact_agent_started', { kind: 'board', mode: 'auto' })).toBeNull();
  });

  it('lets the renderer report only renderer events', () => {
    expect(validateTelemetryEvent('agent_merged', { result: 'merged' }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('command_palette_used', { command: 'oide.spawn' }, 'renderer')).toEqual({
      name: 'command_palette_used',
      props: { command: 'oide.spawn' },
    });
  });

  it('declares a product question and only enum-like or numeric properties for every event', () => {
    expect(TELEMETRY_EVENT_NAMES.length).toBeGreaterThan(10);
    for (const name of TELEMETRY_EVENT_NAMES) {
      const d = TELEMETRY_EVENTS[name];
      expect(d.question.length, name).toBeGreaterThan(20);
      expect(name).toMatch(/^[a-z][a-z_]{2,49}$/);
      for (const [prop, schema] of Object.entries(d.props.shape)) {
        // A free-form string would accept arbitrary text: every string must be an enum or a regex.
        const free = (schema as { safeParse(v: unknown): { success: boolean } }).safeParse(
          'Some free text with spaces / and a path C:\\Users\\x',
        );
        expect(free.success, `${name}.${prop} accepts free text`).toBe(false);
      }
    }
  });

  it('IPC input refuses unknown kinds and bounds sizes', () => {
    expect(TelemetryTrackInput.safeParse({ type: 'pageview', screen: 'wall' }).success).toBe(true);
    expect(TelemetryTrackInput.safeParse({ type: 'pageview', screen: 'focus/abc' }).success).toBe(false);
    expect(TelemetryTrackInput.safeParse({ type: 'identify', data: {} }).success).toBe(false);
    expect(
      TelemetryTrackInput.safeParse({ type: 'error', source: 'window', name: 'E', message: 'x'.repeat(3000) })
        .success,
    ).toBe(false);
  });

  it('autopilot_line_setting_changed: the inspector part and the setting, enums only, from the renderer; never the value', () => {
    const def = TELEMETRY_EVENTS.autopilot_line_setting_changed;
    expect(def.from).toBe('renderer');
    expect(Object.keys(def.props.shape).sort()).toEqual(['node', 'setting']);
    for (const prop of Object.values(def.props.shape)) expect(prop.def.type).toBe('enum');
    expect(validateTelemetryEvent('autopilot_line_setting_changed', { node: 'send_back', setting: 'max_rounds' }, 'renderer')).toEqual({
      name: 'autopilot_line_setting_changed',
      props: { node: 'send_back', setting: 'max_rounds' },
    });
    // A value never leaves: unknown keys are dropped, and a value in place of a name is refused.
    expect(validateTelemetryEvent('autopilot_line_setting_changed', { node: 'dispatch', setting: 'usage_ceiling', value: 0.7 }, 'renderer')).toEqual({
      name: 'autopilot_line_setting_changed',
      props: { node: 'dispatch', setting: 'usage_ceiling' },
    });
    expect(validateTelemetryEvent('autopilot_line_setting_changed', { node: 'dispatch', setting: '70' }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('autopilot_line_setting_changed', { node: 'verified', setting: 'reviewer' }, 'renderer')).toBeNull();
    // A project's own settings, from its stages (screen-autopilot.md › A project's settings).
    expect(validateTelemetryEvent('autopilot_line_setting_changed', { node: 'needs_you', setting: 'human_paths' }, 'renderer')).toEqual({
      name: 'autopilot_line_setting_changed',
      props: { node: 'needs_you', setting: 'human_paths' },
    });
  });

  it('artifact_video_take_played: a take bucket and where, from the renderer; never the note, the path or the goal', () => {
    expect(TELEMETRY_EVENTS.artifact_video_take_played.from).toBe('renderer');
    expect(Object.keys(TELEMETRY_EVENTS.artifact_video_take_played.props.shape).sort()).toEqual(['take', 'where']);
    expect(validateTelemetryEvent('artifact_video_take_played', { take: countBucket(2), where: 'focus' }, 'renderer')).toEqual({
      name: 'artifact_video_take_played',
      props: { take: '2-5', where: 'focus' },
    });
    // Unknown keys are dropped: a note, a path or a goal never leaves.
    expect(
      validateTelemetryEvent('artifact_video_take_played', { take: '1', where: 'wall', note: 'First cut', path: '/videos/take-1', goal: 'Show it' }, 'renderer'),
    ).toEqual({ name: 'artifact_video_take_played', props: { take: '1', where: 'wall' } });
    expect(validateTelemetryEvent('artifact_video_take_played', { take: 2, where: 'focus' }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('artifact_video_take_played', { take: '1', where: 'review' }, 'renderer')).toBeNull();
  });

  it('autopilot_run_opened: the run’s outcome and its send-backs as a bucket, from the renderer; never its title, card or id', () => {
    const e = TELEMETRY_EVENTS.autopilot_run_opened;
    expect(e.from).toBe('renderer');
    expect(Object.keys(e.props.shape).sort()).toEqual(['outcome', 'rounds']);
    expect(validateTelemetryEvent('autopilot_run_opened', { outcome: 'merged', rounds: countBucket(2), title: 'Fix login', agentId: 'a1', cardId: 'c1' }, 'renderer')).toEqual({
      name: 'autopilot_run_opened',
      props: { outcome: 'merged', rounds: '2-5' },
    });
    expect(validateTelemetryEvent('autopilot_run_opened', { outcome: 'merged', rounds: 2 }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('autopilot_run_opened', { outcome: 'shipped', rounds: '1' }, 'renderer')).toBeNull();
  });

  it('artifact_video_comments_sent: a count bucket, whether frames went and whether any named a scene, from the renderer; never the text, the times, the scenes or the note', () => {
    expect(TELEMETRY_EVENTS.artifact_video_comments_sent.from).toBe('renderer');
    expect(Object.keys(TELEMETRY_EVENTS.artifact_video_comments_sent.props.shape).sort()).toEqual(['comments', 'withFrames', 'withScenes']);
    expect(validateTelemetryEvent('artifact_video_comments_sent', { comments: countBucket(3), withFrames: true, withScenes: true }, 'renderer')).toEqual({
      name: 'artifact_video_comments_sent',
      props: { comments: '2-5', withFrames: true, withScenes: true },
    });
    // Unknown keys are dropped: a comment, its time, its scene, the note or the take never leaves.
    expect(
      validateTelemetryEvent(
        'artifact_video_comments_sent',
        { comments: '1', withFrames: false, withScenes: false, body: 'The logo is clipped', atSec: 6, time: '0:06', note: 'Shorter', take: 2, sceneId: 'sign-in' },
        'renderer',
      ),
    ).toEqual({ name: 'artifact_video_comments_sent', props: { comments: '1', withFrames: false, withScenes: false } });
    expect(validateTelemetryEvent('artifact_video_comments_sent', { comments: 3, withFrames: true, withScenes: false }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('artifact_video_comments_sent', { comments: '1', withFrames: 'yes', withScenes: false }, 'renderer')).toBeNull();
    expect(validateTelemetryEvent('artifact_video_comments_sent', { comments: '1', withFrames: true, withScenes: 'sign-in' }, 'renderer')).toBeNull();
  });
});

describe('orchestrator turns', () => {
  it('orchestrator_turn may carry its context as a bucket, never the token count', () => {
    const ok = { source: 'voice', tools: '1', context: '150k-250k' };
    expect(validateTelemetryEvent('orchestrator_turn', { ...ok, text: 'secret' }, 'main')).toEqual({ name: 'orchestrator_turn', props: ok });
    expect(validateTelemetryEvent('orchestrator_turn', { source: 'voice', tools: '1' }, 'main')).not.toBeNull();
    for (const context of [274_600, '100k-1M', 'secret']) expect(validateTelemetryEvent('orchestrator_turn', { ...ok, context }, 'main')).toBeNull();
  });

  it('orchestrator_notice_turn says quiet or told, from main only, never the reply', () => {
    for (const ended of ['quiet', 'told']) {
      const ok = { ended, tools: '0', context: '250k+' };
      expect(validateTelemetryEvent('orchestrator_notice_turn', { ...ok, reply: 'The design is ready' }, 'main')).toEqual({ name: 'orchestrator_notice_turn', props: ok });
      expect(validateTelemetryEvent('orchestrator_notice_turn', ok, 'renderer')).toBeNull();
    }
    expect(validateTelemetryEvent('orchestrator_notice_turn', { ended: 'NOTHING_TO_SAY', tools: '0' }, 'main')).toBeNull();
    expect(validateTelemetryEvent('orchestrator_notice_turn', { ended: 'quiet' }, 'main')).toBeNull();
  });
});

describe('telemetry helpers', () => {
  it('buckets counts, durations, tokens and memory', () => {
    expect([0, 1, 3, 10, 50, 500].map(countBucket)).toEqual(['0', '1', '2-5', '6-20', '21-100', '100+']);
    expect([5_000, 30_000, 120_000, 600_000, 1_800_000, 7_200_000].map(durationBucket)).toEqual([
      '<10s',
      '10s-1m',
      '1-5m',
      '5-15m',
      '15-60m',
      '1h+',
    ]);
    expect([10, 50_000, 500_000, 5_000_000, 50_000_000].map(tokenBucket)).toEqual([
      '<10k',
      '10k-100k',
      '100k-1M',
      '1M-10M',
      '10M+',
    ]);
    expect([0, 49_999, 50_000, 100_000, 149_999, 150_000, 249_999, 250_000, 900_000, Number.NaN].map(contextBucket)).toEqual([
      '<50k',
      '<50k',
      '50k-100k',
      '100k-150k',
      '100k-150k',
      '150k-250k',
      '150k-250k',
      '250k+',
      '250k+',
      '<50k',
    ]);
    expect(memoryBucket(300 * 1024 * 1024)).toBe('256-512MB');
    expect(screenBucket(1920, 1080)).toBe('1900x1000');
    expect(cliVersionBucket('2.1.325')).toBe('2.1');
    expect(cliVersionBucket('garbage')).toBe('unknown');
  });

  it('orchestrator_agent_changed takes what changed, never the model', () => {
    const props = { change: 'cli', provider: 'codex', new_session: true, ok: false };
    expect(validateTelemetryEvent('orchestrator_agent_changed', props)?.props).toEqual(props);
    expect(validateTelemetryEvent('orchestrator_agent_changed', { ...props, change: 'haiku' })).toBeNull();
    expect(validateTelemetryEvent('orchestrator_agent_changed', { ...props, model: 'haiku' })?.props ?? {}).not.toHaveProperty('model');
  });

  it('orchestrator_session_renewed takes the reason, a context bucket and the outcome, never a number or the note', () => {
    const props = { reason: 'large', before: contextBucket(274_600), ok: true };
    expect(validateTelemetryEvent('orchestrator_session_renewed', props)?.props).toEqual({ reason: 'large', before: '250k+', ok: true });
    expect(validateTelemetryEvent('orchestrator_session_renewed', { ...props, reason: 'cold', ok: false })).not.toBeNull();
    expect(validateTelemetryEvent('orchestrator_session_renewed', { ...props, reason: 'topic' })).not.toBeNull();
    expect(validateTelemetryEvent('orchestrator_session_renewed', { ...props, before: 274_600 })).toBeNull();
    expect(validateTelemetryEvent('orchestrator_session_renewed', { ...props, reason: 'the login page' })).toBeNull();
    // Main sends it: a window cannot.
    expect(validateTelemetryEvent('orchestrator_session_renewed', props, 'renderer')).toBeNull();
  });

  it('sends the running app version on app_started, or unknown, never free text', () => {
    expect(appVersionValue('0.5.1')).toBe('0.5.1');
    expect(appVersionValue('0.6.0-beta.2')).toBe('0.6.0-beta.2');
    expect(appVersionValue('my build /Users/me')).toBe('unknown');
    expect(appVersionValue(undefined)).toBe('unknown');
    const props = { cold_start_ms: 1200, cli_found: true, cli_version: '2.1', cli_path_set: false, shell_path: 'added', shell_path_saved: false, projects: '1', agents: '2-5' };
    expect(validateTelemetryEvent('app_started', { ...props, app_version: '0.5.1' })?.props).toMatchObject({
      app_version: '0.5.1',
      shell_path: 'added',
    });
    expect(validateTelemetryEvent('app_started', { ...props, app_version: 'unknown' })).not.toBeNull();
    expect(validateTelemetryEvent('app_started', { ...props, app_version: 'C:/Users/me' })).toBeNull();
    // Start-up phase timings are bounded ms (reliability.md › Startup phases).
    expect(validateTelemetryEvent('app_started', { ...props, app_version: '0.5.1', services_ms: 1800, window_ms: 650 })?.props).toMatchObject({ services_ms: 1800, window_ms: 650 });
    expect(validateTelemetryEvent('app_started', { ...props, app_version: '0.5.1', services_ms: -1 })).toBeNull();
    // How the shell PATH went is an enum: never the PATH itself.
    expect(validateTelemetryEvent('app_started', { ...props, app_version: '0.5.1', shell_path: '/Users/me/.local/bin' })).toBeNull();
  });

  it('maps models to a family and tools to a category, never a raw name', () => {
    expect(modelFamilyOf('claude-opus-5-5[1m]')).toBe('opus');
    expect(modelFamilyOf('acme-llm-70b')).toBe('other');
    expect(modelFamilyOf('opus', true)).toBe('custom');
    expect(toolCategoryOf('mcp__acme_internal__deploy')).toBe('mcp');
    expect(toolCategoryOf('Bash')).toBe('Bash');
    expect(toolCategoryOf('AskUserQuestion')).toBe('Question');
    expect(toolCategoryOf('MultiEdit')).toBe('Edit');
    expect(toolCategoryOf('SomethingNew')).toBe('other');
  });

  it('reports built-in slash commands by name and everything else as other', () => {
    expect(slashCommandOf('/compact')).toBe('compact');
    expect(slashCommandOf('/review please look at src/x.ts')).toBe('review');
    expect(slashCommandOf('/my-team-skill')).toBe('other');
    expect(slashCommandOf('/mcp__srv__prompt')).toBe('other');
    expect(BUILTIN_SLASH_COMMANDS).toContain('context');
  });

  it('finds only allow-listed setting keys in a patch', () => {
    expect(
      settingKeysOf({
        agents: { maxRunning: 4, notifications: { error: false } },
        models: { custom: [{ id: 'x' }] },
      }).sort(),
    ).toEqual(['agents.maxRunning', 'agents.notifications']);
    expect(settingKeysOf({ privacy: { usageAnalytics: true } })).toEqual([]);
    expect(settingKeysOf({ keybindings: { 'nav.back': ['Alt+Left'] } })).toEqual(['keybindings']);
  });

  it('names Settings › Artifacts › Versions kept per artifact, never its value or the preview hosts', () => {
    expect(settingKeysOf({ artifacts: { keepVersions: 10 } })).toEqual(['artifacts.keepVersions']);
    expect(settingKeysOf({ artifacts: { keepVersions: 'all' } })).toEqual(['artifacts.keepVersions']);
    expect(settingKeysOf({ artifacts: { allowedHosts: ['fonts.example.com'] } })).toEqual([]);
  });

  it('walks three levels deep to find agents.verification.checks', () => {
    expect(settingKeysOf({ agents: { verification: { checks: false } } })).toEqual(['agents.verification.checks']);
    expect(settingKeysOf({ agents: { verification: { checks: true }, maxRunning: 2 } }).sort()).toEqual(['agents.maxRunning', 'agents.verification.checks']);
    expect(settingKeysOf({ agents: { verification: {} } })).toEqual([]);
    expect(settingKeysOf({ agents: { verification: { other: 1 } } })).toEqual([]);
    expect(settingKeysOf({ agents: { verification: { checks: { x: 1 } } } })).toEqual(['agents.verification.checks']);
    // Nothing deeper than the allow-list ever leaks a key.
    expect(settingKeysOf({ a: { b: { c: { d: 1 } } } })).toEqual([]);
    expect(settingKeysOf({ agents: { verification: [{ checks: false }] } })).toEqual([]);
  });

  it('accepts checks_run with enum and bucket props only, from main', () => {
    const ok = { trigger: 'submit', outcome: 'timed_out', checks: '2-5', flaky: '1', file_reruns: '1' };
    expect(validateTelemetryEvent('checks_run', ok)).toEqual({ name: 'checks_run', props: ok });
    expect(validateTelemetryEvent('checks_run', { ...ok, outcome: 'timed-out' })).toBeNull();
    expect(validateTelemetryEvent('checks_run', { ...ok, trigger: 'pnpm test' })).toBeNull();
    expect(validateTelemetryEvent('checks_run', { ...ok, checks: 3 })).toBeNull();
    expect(validateTelemetryEvent('checks_run', { ...ok, flaky: 1 })).toBeNull();
    expect(validateTelemetryEvent('checks_run', { ...ok, file_reruns: 1 })).toBeNull();
    expect(validateTelemetryEvent('checks_run', ok, 'renderer')).toBeNull();
    // Overloaded machine: a failure that looks like the machine, and how long the run waited for room.
    const env = { ...ok, outcome: 'environment', waited_ms: 42_000 };
    expect(validateTelemetryEvent('checks_run', env)).toEqual({ name: 'checks_run', props: env });
    expect(validateTelemetryEvent('checks_run', { ...ok, waited_ms: -1 })).toBeNull();
    expect(validateTelemetryEvent('checks_run', { ...ok, waited_ms: 1.5 })).toBeNull();
    // A fix round that reran only the failed checks: how many it carried.
    expect(validateTelemetryEvent('checks_run', { ...ok, carried: '2-5' })).toEqual({ name: 'checks_run', props: { ...ok, carried: '2-5' } });
    expect(validateTelemetryEvent('checks_run', { ...ok, carried: 2 })).toBeNull();
  });

  it('builds synthetic screen paths only', () => {
    expect(screenPath('settings', 'privacy')).toBe('/settings/privacy');
    expect(screenPath('settings', 'first-run')).toBe('/settings/first-run');
    expect(screenPath('settings', '../../etc')).toBe('/settings/cli');
    expect(screenPath('focus')).toBe('/focus');
    expect(TELEMETRY_PATHS).toContain('/source-control');
    expect(TELEMETRY_PATHS).toContain('/autopilot');
    for (const p of TELEMETRY_PATHS) expect(p).toMatch(/^\/[a-z-]+(?:\/[a-z-]+)?$/);
  });
});

describe('telemetry endpoint (distribution)', () => {
  it('accepts the official https origin and website id', () => {
    const t = telemetryTarget(OFFICIAL_UMAMI_HOST, OFFICIAL_UMAMI_WEBSITE_ID);
    expect(t).toEqual({
      origin: 'https://data.frostlogic.se',
      websiteId: '8e219a5f-f8d7-4ae8-885f-14501223d568',
      sendUrl: 'https://data.frostlogic.se/api/send',
      batchUrl: 'https://data.frostlogic.se/api/batch',
    });
  });

  it('compiles telemetry out for empty or unsafe values', () => {
    expect(telemetryTarget('', OFFICIAL_UMAMI_WEBSITE_ID)).toBeNull();
    expect(telemetryTarget(OFFICIAL_UMAMI_HOST, '')).toBeNull();
    expect(telemetryTarget('http://data.example.com', OFFICIAL_UMAMI_WEBSITE_ID)).toBeNull();
    expect(telemetryTarget('https://u:p@data.example.com', OFFICIAL_UMAMI_WEBSITE_ID)).toBeNull();
    expect(telemetryTarget('https://data.example.com/path', OFFICIAL_UMAMI_WEBSITE_ID)).toBeNull();
    expect(telemetryTarget('https://data.example.com', 'not-a-uuid')).toBeNull();
    expect(telemetryTarget('https://stats.fork.example/', OFFICIAL_UMAMI_WEBSITE_ID)?.batchUrl).toBe(
      'https://stats.fork.example/api/batch',
    );
  });
});

describe('privacy settings migration', () => {
  const old = {
    claude: {},
    models: {},
    agents: { notifications: {} },
    techniques: [],
    permissions: {},
    // 0.1.x: a usage-statistics switch existed while there was no telemetry code at all.
    ui: { accent: '#7AA2F7', telemetry: true, crashReports: true },
  };

  it('parses a 0.1.x settings file and keeps both new switches off', () => {
    const s = Settings.parse(old);
    expect(s.privacy).toEqual({
      usageAnalytics: false,
      errorReports: false,
      consentAnswered: false,
      consentPromptsShown: 0,
    });
    // The old local crash-report switch keeps its meaning (local files), it is not upload consent.
    expect(s.ui.crashReports).toBe(true);
    expect(s.ui.telemetry).toBe(true);
  });

  it('rejects invalid privacy values', () => {
    expect(Settings.safeParse({ ...old, privacy: { usageAnalytics: 'yes' } }).success).toBe(false);
    expect(Settings.safeParse({ ...old, privacy: { consentPromptsShown: -1 } }).success).toBe(false);
  });
});
