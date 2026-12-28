import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSpec, CliInfo, Project } from '@oide/protocol';
import { defaultSettings, openStore, type Store } from '@oide/store';
import { AgentsService } from './agents.js';
import { CliService, LATEST_MODELS_KEY } from './cli.js';

/** The model the CLI really runs for a family on Latest: learned from `init`, kept in `ui_state`, sent with `CliInfo`. */

type Init = Extract<AgentEvent, { type: 'init' }>;

function setup(db: Store = openStore(':memory:'), version = '2.1.354') {
  const settings = defaultSettings();
  const settingsService = { get: () => settings, onChange: () => () => {}, forProject: async () => settings } as never;
  const emit = vi.fn();
  const installed = { version };
  const detect = vi.fn(async (): Promise<CliInfo> => ({ found: true, path: '/claude', version: installed.version, inTestedRange: true, signedIn: 'unknown', features: {} }));
  const cli = new CliService({ settings: settingsService, kv: db.ui.kv, emit, detect });
  const project = { id: 'p1', path: '/code/demo', name: 'demo', trusted: true } as Project;
  const svc = new AgentsService({
    ctx: {
      log: { debug() {}, info() {}, warn() {}, error() {} },
      emit: () => true,
      userDataDir: '/app-data',
      agentEvents: { push() {} },
      roots: { add: () => {}, remove: () => {}, list: () => [] },
      getWindow: () => undefined,
    } as never,
    store: db,
    settings: settingsService,
    modelKeys: {} as never,
    worktrees: {} as never,
    mcp: {} as never,
    projects: { get: () => project, require: () => project } as never,
    cli,
    platform: {} as never,
  });
  let spec: Partial<AgentSpec> = {};
  vi.spyOn(svc.supervisor, 'spec').mockImplementation(() => spec as AgentSpec);
  /** One `init` of an agent whose lead model is `lead`, through the service's own event handling. */
  const init = (lead: string, e: Partial<Init> = {}, over: Partial<AgentSpec> = {}) => {
    spec = { projectId: 'p1', title: 't', goal: 'g', strategy: { kind: 'single', lead: { model: lead } }, ...over } as Partial<AgentSpec>;
    const event: Init = { agentId: 'a1', seq: 1, ts: 1_000, type: 'init', sessionId: 's', model: 'claude-opus-5-6', cwd: '/', tools: [], mcpServers: [], permissionMode: 'auto', cliVersion: '2.1.354', ...e };
    (svc as unknown as { onEvent(e: AgentEvent): void }).onEvent(event);
  };
  const changed = () => emit.mock.calls.filter(([name]) => name === 'cli.changed').length;
  return { db, cli, emit, init, changed, installed };
}

const OPUS = { id: 'claude-opus-5-6', cliVersion: '2.1.354', at: 1_000 };

describe('CliInfo.latestModels', () => {
  it('an init of an agent started with a bare alias is kept for its family and sent', () => {
    const t = setup();
    expect(t.cli.current().latestModels).toEqual({});
    t.init('opus');
    expect(t.cli.current().latestModels).toEqual({ opus: OPUS });
    expect(t.emit).toHaveBeenLastCalledWith('cli.changed', expect.objectContaining({ latestModels: { opus: OPUS } }));
    t.init('sonnet', { model: 'claude-sonnet-5-5', ts: 2_000 });
    expect(t.cli.current().latestModels).toEqual({ opus: OPUS, sonnet: { id: 'claude-sonnet-5-5', cliVersion: '2.1.354', at: 2_000 } });
  });

  it('keeps an id oIDE does not know, and an extra account’s report (all accounts share one CLI)', () => {
    const t = setup();
    t.init('opus', { model: 'claude-opus-9-9' }, { accountId: 'work' });
    expect(t.cli.current().latestModels?.opus?.id).toBe('claude-opus-9-9');
  });

  it('a repeated init emits nothing; another id or CLI version does', () => {
    const t = setup();
    t.init('opus');
    const set = vi.spyOn(t.db.ui.kv, 'set');
    const n = t.changed();
    t.init('opus', { ts: 5_000 });
    t.init('opus', { ts: 6_000 });
    expect(t.changed()).toBe(n);
    expect(set).not.toHaveBeenCalled();
    t.init('opus', { cliVersion: '2.1.360' });
    expect(t.changed()).toBe(n + 1);
    t.init('opus', { cliVersion: '2.1.360', model: 'claude-opus-9-9' });
    expect(t.changed()).toBe(n + 2);
  });

  it('pinned ids, custom models, Codex, Antigravity and Plan mode never change the stored map', () => {
    const t = setup();
    t.init('opus');
    const other = { model: 'claude-opus-5-5', cliVersion: '2.1.325' };
    t.init('claude-opus-5-5', other);
    t.init('opus[1m]', other);
    t.init('opus', other, { customModel: { id: 'mine' } });
    t.init('opus', other, { provider: 'codex' });
    t.init('opus', other, { provider: 'antigravity' });
    t.init('opus', { ...other, permissionMode: 'plan' });
    expect(t.cli.current().latestModels).toEqual({ opus: OPUS });
    expect(t.db.ui.kv.get(LATEST_MODELS_KEY)).toEqual({ opus: OPUS });
  });

  it('a model of another family says nothing about the alias (the agent was just moved to it)', () => {
    const t = setup();
    t.init('opus', { model: 'claude-sonnet-5-6' });
    expect(t.cli.current().latestModels).toEqual({});
  });

  it('survives a re-detection and a restart', async () => {
    const t = setup();
    t.init('opus');
    t.installed.version = '2.1.360';
    expect(await t.cli.detect()).toMatchObject({ version: '2.1.360', latestModels: { opus: OPUS } });
    const again = setup(t.db);
    expect(again.cli.current().latestModels).toEqual({ opus: OPUS });
    expect((await again.cli.ensure()).latestModels).toEqual({ opus: OPUS });
  });

  it('a stored map that does not parse starts empty', () => {
    const db = openStore(':memory:');
    db.ui.kv.set(LATEST_MODELS_KEY, { opus: { id: 7 } });
    expect(setup(db).cli.current().latestModels).toEqual({});
  });
});
