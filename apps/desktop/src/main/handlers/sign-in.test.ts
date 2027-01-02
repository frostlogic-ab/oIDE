import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, CliInfo } from '@oide/protocol';
import { defaultSettings, openStore } from '@oide/store';
import { AccountsService } from '../services/accounts.js';
import { CliService } from '../services/cli.js';
import { registerAccountHandlers, registerCliHandlers } from './projects.js';

/**
 * Spawn does not start an agent while Claude Code is known to be signed out, and only an agent's `init` says that it is
 * signed in: opening the sign-in must clear the old answer, or nothing ever could.
 */
async function setup() {
  const settings = defaultSettings();
  const emit = vi.fn();
  const detect = async (): Promise<CliInfo> => ({ found: true, path: '/claude', version: '2.1.354', inTestedRange: true, signedIn: 'unknown', features: {} });
  const cli = new CliService({ settings: { get: () => settings, onChange: () => () => {} } as never, kv: openStore(':memory:').ui.kv, emit, detect });
  await cli.detect();
  cli.noteSignedIn('no');
  const accounts = { signInStarted: vi.fn(), signInEnv: () => ({}) };
  const create = vi.fn(async () => ({ terminalId: 't1' }));
  const handlers = new Map<string, (input: unknown) => unknown>();
  const router = { register: (name: string, fn: (input: unknown) => unknown) => void handlers.set(name, fn) } as never;
  const services = { cli, accounts, platform: { terminals: { create } } } as never;
  const ctx = { userDataDir: '/data', platform: 'linux' } as never;
  registerCliHandlers(router, services, ctx);
  registerAccountHandlers(router, services, ctx);
  return { cli, emit, accounts, create, call: (name: string, input?: unknown) => handlers.get(name)!(input) };
}

describe('opening the Claude Code sign-in', () => {
  it.each([
    ['cli.openSignIn', undefined],
    ['providers.openSignIn', { provider: 'claude' }],
    ['accounts.openSignIn', { id: 'default' }],
  ])('%s clears an old "not signed in"', async (name, input) => {
    const t = await setup();
    // Detection alone cannot: `claude` does not say whether it is signed in.
    expect((await t.cli.detect()).signedIn).toBe('no');
    expect(await t.call(name, input)).toEqual({ terminalId: 't1' });
    expect(t.cli.current().signedIn).toBe('unknown');
    expect(t.emit).toHaveBeenLastCalledWith('cli.changed', expect.objectContaining({ signedIn: 'unknown' }));
    expect(t.accounts.signInStarted).toHaveBeenCalledWith('default');
    expect(t.create).toHaveBeenCalledWith(expect.objectContaining({ command: "'/claude'" }));
  });

  it("another account's sign-in leaves the CLI's own as it is", async () => {
    const t = await setup();
    await t.call('accounts.openSignIn', { id: 'acc-work01' });
    expect(t.cli.current().signedIn).toBe('no');
  });
});

describe('checking Claude Code again', () => {
  it('a refresh clears an old "not signed in", of the CLI and of the default account', async () => {
    const t = await setup();
    expect(await t.call('providers.detect', { provider: 'claude', refresh: true })).toMatchObject({ found: true, signedIn: 'unknown' });
    expect(t.accounts.signInStarted).toHaveBeenCalledWith('default');
  });

  it.each([
    ['cli.detect', undefined],
    ['providers.detect', { provider: 'claude' }],
  ])('%s without a refresh keeps it', async (name, input) => {
    const t = await setup();
    expect(await t.call(name, input)).toMatchObject({ signedIn: 'no' });
    expect(t.accounts.signInStarted).not.toHaveBeenCalled();
  });
});

describe('after a restart with a stored "not signed in"', () => {
  /** Both services as `createCoreServices` makes them, on a store where the last run left the default account signed out. */
  async function restarted() {
    const store = openStore(':memory:');
    const emit = vi.fn();
    const makeAccounts = () =>
      new AccountsService({ settings: store.settings, kv: store.ui.kv, usage: store.usage, planUsage: store.planUsage, emit, userDataDir: '/data' });
    makeAccounts().observe('default', { type: 'error', code: 'auth', message: 'Please run /login', agentId: 'a1', seq: 0, ts: 0 } as AgentEvent);

    const detect = async (): Promise<CliInfo> => ({ found: true, path: '/claude', version: '2.1.354', inTestedRange: true, signedIn: 'unknown', features: {} });
    const cli = new CliService({ settings: store.settings, kv: store.ui.kv, emit, detect });
    const accounts = makeAccounts();
    await cli.ensure();
    const handlers = new Map<string, (input: unknown) => unknown>();
    const router = { register: (name: string, fn: (input: unknown) => unknown) => void handlers.set(name, fn) } as never;
    const services = { cli, accounts, platform: { terminals: { create: async () => ({ terminalId: 't1' }) } } } as never;
    const ctx = { userDataDir: '/data', platform: 'linux' } as never;
    registerCliHandlers(router, services, ctx);
    registerAccountHandlers(router, services, ctx);
    return {
      call: (name: string, input?: unknown) => handlers.get(name)!(input),
      states: () => ({ cli: cli.current().signedIn, account: accounts.snapshot()[0]?.signedIn }),
      /** What the next start would read. */
      nextStart: () => new CliService({ settings: store.settings, kv: store.ui.kv, emit, detect }).current().signedIn,
    };
  }

  it.each([
    ['Check again', 'providers.detect', { provider: 'claude', refresh: true }],
    ['Sign in on the card', 'cli.openSignIn', undefined],
    ['Sign in from a CLI notice', 'providers.openSignIn', { provider: 'claude' }],
    ['Sign in on the default account', 'accounts.openSignIn', { id: 'default' }],
  ])('%s sets the CLI and the default account to unknown', async (_what, name, input) => {
    const t = await restarted();
    expect(t.states()).toEqual({ cli: 'no', account: 'no' });
    await t.call(name, input);
    expect(t.states()).toEqual({ cli: 'unknown', account: 'unknown' });
    expect(t.nextStart()).toBe('unknown');
  });
});
