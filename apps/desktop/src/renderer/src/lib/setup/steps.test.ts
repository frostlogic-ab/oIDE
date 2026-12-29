import { describe, expect, it } from 'vitest';
import { AccountsSettings, CliInfo, DEFAULT_ORCHESTRATOR_SETTINGS, SetupState, type AccountUsage, type SetupStep, type VoiceSetupStatus } from '@oide/protocol';
import { doneCount, firstOpenPage, goesOn, stepDone, stepMark, stepsDone, voicePercent, type SetupFacts } from './steps';

const state = (s: Partial<SetupState> = {}) => SetupState.parse({ origin: 'fresh', tabShown: true, ...s });
const cli = (info: Partial<CliInfo> | null = null) => ({ info: info && CliInfo.parse({ found: true, ...info }), detected: true });
const missing = cli({ found: false });

const voice = (have: { stt?: boolean; tts?: boolean; download?: [number, number]; available?: boolean } = {}): VoiceSetupStatus => ({
  available: have.available ?? true,
  offer: false,
  stt: { model: 'whisper-base', label: 'Base', bytes: 1, installed: have.stt ?? false },
  tts: { model: 'kokoro-v1', label: 'Kokoro', bytes: 1, installed: have.tts ?? false },
  bytes: 0,
  ...(have.download ? { download: { received: have.download[0], total: have.download[1], part: 'stt' as const } } : {}),
  ready: false,
});
const orchestrator = (o: Partial<NonNullable<SetupFacts['orchestrator']>> = {}) => ({ ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o });
const usage = (accountId: string, signedIn: AccountUsage['signedIn']) => ({ accountId, label: accountId, signedIn, windows: [], tokensToday: 0 }) as AccountUsage;

/** Everything answered, and nothing set up. */
const facts = (f: Partial<SetupFacts> = {}): SetupFacts => ({
  setup: state(),
  clis: { claude: missing, codex: missing, antigravity: missing },
  accounts: undefined,
  accountUsage: [],
  orchestrator: orchestrator({ enabled: false }),
  realtimeKeys: { 'openai-realtime': false, 'gemini-live': false },
  voice: voice(),
  vault: { state: 'none' } as SetupFacts['vault'],
  projects: 0,
  ...f,
});
const clis = (c: Partial<SetupFacts['clis']>) => ({ clis: { claude: missing, codex: missing, antigravity: missing, ...c } });

describe('when a step of setup is done', () => {
  it('nothing is, on a new profile', () => {
    const done = stepsDone(facts());
    expect(Object.values(done)).toEqual([false, false, false, false, false, false]);
    expect(firstOpenPage(done)).toBe('how');
  });

  it('How you work: work is answered and a subscription is chosen', () => {
    const how = (answers: SetupState['answers']) => stepDone('how', facts({ setup: state({ answers }) }));
    expect(how({ work: 'auto', subs: ['claude'] })).toBe(true);
    expect(how({ work: 'auto', subs: [] })).toBe(false);
    expect(how({ work: 'auto' })).toBe(false);
    expect(how({ subs: ['claude'] })).toBe(false);
  });

  describe('Agents', () => {
    const agents = (f: Partial<SetupFacts>) => stepDone('agents', facts(f));
    const visited = { setup: state({ visited: ['agents'] }) };

    it('a CLI whose sign-in nobody confirmed counts once the step was visited', () => {
      expect(agents(clis({ claude: cli({ signedIn: 'unknown' }) }))).toBe(false);
      expect(agents({ ...clis({ claude: cli({ signedIn: 'unknown' }) }), ...visited })).toBe(true);
    });

    it('a sign-in an agent proved counts without a visit, on any CLI', () => {
      expect(agents(clis({ claude: cli({ signedIn: 'yes' }) }))).toBe(true);
      expect(agents(clis({ codex: cli({ provider: 'codex', signedIn: 'yes' }) }))).toBe(true);
      expect(agents({ ...clis({ claude: cli({ signedIn: 'unknown' }) }), accountUsage: [usage('default', 'yes')] })).toBe(true);
    });

    it('a visit is not enough when no CLI is found, or the only one is signed out', () => {
      expect(agents(visited)).toBe(false);
      expect(agents({ ...clis({ claude: cli({ signedIn: 'no' }) }), ...visited })).toBe(false);
      expect(agents({ ...clis({ antigravity: cli({ provider: 'antigravity', signedIn: 'no' }) }), ...visited })).toBe(false);
    });

    it("another Claude Code account's sign-in counts when the CLI's own is signed out", () => {
      const accounts = AccountsSettings.parse({ list: [{ id: 'acc-work0001', label: 'Work' }] });
      const own = clis({ claude: cli({ signedIn: 'no' }) });
      expect(agents({ ...own, accounts, accountUsage: [usage('acc-work0001', 'yes')] })).toBe(true);
      expect(agents({ ...own, accounts, accountUsage: [usage('acc-work0001', 'no')] })).toBe(false);
      // An account that was removed proves nothing.
      expect(agents({ ...own, accountUsage: [usage('acc-work0001', 'yes')] })).toBe(false);
    });
  });

  describe('Voice', () => {
    const says = (f: Partial<SetupFacts>) => stepDone('voice', facts(f));
    const both = voice({ stt: true, tts: true });

    it('local voice: both models are here and the orchestrator is on', () => {
      expect(says({ orchestrator: orchestrator(), voice: both })).toBe(true);
      expect(says({ orchestrator: orchestrator({ enabled: false }), voice: both })).toBe(false);
      expect(says({ orchestrator: orchestrator(), voice: voice({ stt: true }) })).toBe(false);
      expect(says({ orchestrator: orchestrator(), voice: voice({ stt: true, tts: true, available: false }) })).toBe(false);
    });

    it('cloud voice: the mode in use has a key', () => {
      const openai = { orchestrator: orchestrator({ voiceMode: 'openai-realtime' }) };
      expect(says({ ...openai, realtimeKeys: { 'openai-realtime': true, 'gemini-live': false } })).toBe(true);
      expect(says({ ...openai, realtimeKeys: { 'openai-realtime': false, 'gemini-live': true } })).toBe(false);
      expect(says({ orchestrator: orchestrator(), realtimeKeys: { 'openai-realtime': true, 'gemini-live': true } })).toBe(false);
    });

    it('typing: they chose it and the orchestrator is on', () => {
      expect(says({ orchestrator: orchestrator(), setup: state({ voice: 'type' }) })).toBe(true);
      expect(says({ orchestrator: orchestrator({ enabled: false }), setup: state({ voice: 'type' }) })).toBe(false);
    });
  });

  it('Suggested settings: visited', () => {
    expect(stepDone('suggested', facts({ setup: state({ visited: ['suggested'] }) }))).toBe(true);
    expect(stepDone('suggested', facts({ setup: state({ visited: ['how'] }) }))).toBe(false);
  });

  it('a Vault and a project made outside setup count, without a visit', () => {
    const f = facts({ vault: { state: 'locked' } as SetupFacts['vault'], projects: 1 });
    expect(f.setup?.visited).toEqual([]);
    expect(stepDone('vault', f)).toBe(true);
    expect(stepDone('project', f)).toBe(true);
    expect(doneCount(stepsDone(f))).toBe(2);
  });

  it('a step nobody can judge yet is neither done nor skipped', () => {
    const unknown = facts({
      setup: null,
      clis: { claude: { info: null, detected: false }, codex: missing, antigravity: missing },
      orchestrator: null,
      voice: null,
      vault: null,
      projects: null,
    });
    expect(Object.values(stepsDone(unknown))).toEqual(Array(6).fill(undefined));
    const visited = state({ visited: ['vault'] });
    expect(stepMark('vault', 'how', stepsDone({ ...unknown, setup: visited }), visited)).toBe('open');
  });
});

describe('what the setup screen shows of it', () => {
  it('opens at the first step that is not done, else at Ready', () => {
    const all = facts({
      setup: state({ answers: { work: 'one', subs: ['claude'] }, visited: ['suggested'] }),
      ...clis({ claude: cli({ signedIn: 'yes' }) }),
      orchestrator: orchestrator(),
      voice: voice({ stt: true, tts: true }),
      vault: { state: 'unlocked', unlockedSince: 1 } as SetupFacts['vault'],
      projects: 2,
    });
    expect(firstOpenPage(stepsDone(all))).toBe('finish');
    expect(firstOpenPage(stepsDone({ ...all, voice: voice() }))).toBe('voice');
  });

  it('marks the current step, done steps and skipped ones', () => {
    const setup = state({ visited: ['how', 'agents'] });
    const done = stepsDone(facts({ setup, projects: 1 }));
    const mark = (page: SetupStep | 'finish') => stepMark(page, 'agents', done, setup);
    expect(['how', 'agents', 'voice', 'project', 'finish'].map((p) => mark(p as SetupStep))).toEqual(['skipped', 'current', 'open', 'done', 'open']);
  });

  it('goes on without skipping when the step asks for nothing more', () => {
    expect(goesOn('how', facts())).toBe(false);
    expect(goesOn('suggested', facts())).toBe(true);
    expect(goesOn('agents', facts())).toBe(false);
    expect(goesOn('agents', facts(clis({ claude: cli({ signedIn: 'unknown' }) })))).toBe(true);
    expect(goesOn('voice', facts())).toBe(false);
    expect(goesOn('voice', facts({ voice: voice({ download: [1, 3] }) }))).toBe(true);
  });

  it('gives the voice download in whole percent', () => {
    expect(voicePercent(voice({ download: [1, 3] }))).toBe(33);
    expect(voicePercent(voice({ download: [0, 0] }))).toBe(0);
    expect(voicePercent(voice())).toBeUndefined();
    expect(voicePercent(null)).toBeUndefined();
  });
});
