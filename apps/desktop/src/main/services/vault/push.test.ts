import { connect, type AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, PUSH_MESSAGES, type VaultWait } from '@oide/protocol';
import { MemorySecretStore, openStore, type Store } from '@oide/store';
import { PushService } from '../../../server/push.js';
import { browser } from '../../../server/push-test-browser.js';
import { REQUESTS_TOGETHER_MS, VaultPush } from './push.js';

/** Alerts on a phone, through the real sender: what is read here is what the phone would decrypt. */

const NOW = 1_800_000_000_000;
const LOCKED = 'The vault is locked';
const ASKS = 'An agent asks for access';

let store: Store;
let service: Server;
let phone: ReturnType<typeof browser>;
/** Every message, whole. */
let raw: string[];
let snoozedUntil: number;
let timers: Array<() => void>;
let sender: PushService;
let device: string;

beforeEach(async () => {
  store = openStore(':memory:');
  phone = browser();
  [raw, snoozedUntil, timers] = [[], 0, []];
  service = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      raw.push(phone.read(Buffer.concat(chunks)));
      res.writeHead(201).end();
    });
  });
  await new Promise<void>((ok) => service.listen(0, '127.0.0.1', ok));
  sender = new PushService({
    devices: store.pushDevices,
    secrets: new MemorySecretStore(),
    kv: store.ui.kv,
    notifications: () => ({ snoozedUntil }),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW,
    lookup: async () => [{ address: '142.250.74.10', family: 4 }],
    connect: () => connect((service.address() as AddressInfo).port, '127.0.0.1'),
  });
  device = (await sender.subscribe('Phone', phone.subscription)).id;
});
afterEach(async () => {
  store.close();
  service.closeAllConnections();
  await new Promise((ok) => service.close(ok));
});

/** One run of oIDE. */
function run() {
  const warn = vi.fn();
  const over = new Set<string>();
  const alerts = new VaultPush({
    push: sender,
    isOpen: (id) => !over.has(id),
    log: { warn },
    after: (ms, fn) => {
      expect(ms).toBe(REQUESTS_TOGETHER_MS);
      timers.push(fn);
      return () => void (timers = timers.filter((t) => t !== fn));
    },
  });
  /** What the phone got so far: a title and its text, or what was taken away. */
  const got = async () => {
    await (alerts as unknown as { queue: Promise<void> }).queue;
    expect(warn).not.toHaveBeenCalled();
    return raw.map((r) => {
      const m = JSON.parse(r) as { title?: string; body?: string; clear?: string };
      return m.clear ? `clear ${m.clear}` : `${m.title}: ${m.body}`;
    });
  };
  /** The person answers it, as `VaultAccess` tells it. */
  const answer = (id: string) => (over.add(id), alerts.closed(id));
  return { alerts, got, answer, over };
}
const minute = () => timers.splice(0).forEach((fn) => fn());

const agent = (id: string, vaultWait: VaultWait, patch: Partial<AgentSummary> = {}): AgentSummary =>
  AgentSummary.parse({ id, projectId: 'p1', title: `Agent ${id}`, status: 'needs-permission', mode: 'default', model: 'opus', createdAt: 1, updatedAt: 1, vaultWait, ...patch });
const waits = (id: string, since = 1) => agent(id, { since, locked: true });
const asks = (id: string, requestId = `r-${id}`, since = 1) => agent(id, { since, locked: false, requestId });

const RESTARTED = `${LOCKED}: ${PUSH_MESSAGES['vault-locked'].body}`;
const ONE_ASKS = `${ASKS}: ${PUSH_MESSAGES['vault-request'].body}`;

/** A run whose Vault the person has unlocked, with nothing on the phone. */
async function unlocked() {
  const r = run();
  r.alerts.start(true, []);
  r.alerts.changed(false);
  await r.got();
  raw.length = 0;
  return r;
}

describe('the Vault is locked', () => {
  it('after a restart: one alert, one more with the first agent that waits, and none for the next agents', async () => {
    const { alerts, got } = run();
    alerts.start(true, []);
    expect(await got()).toEqual([RESTARTED]);
    alerts.waits([waits('a')]);
    alerts.waits([waits('a'), waits('b')]);
    expect(await got()).toEqual([RESTARTED, `${LOCKED}: 1 agent waits until you unlock it.`]);
  });

  it('after a restart with agents that still wait: one alert, with their number', async () => {
    const { alerts, got } = run();
    alerts.start(true, ['a', 'b', 'c'].map((id) => waits(id)));
    alerts.waits(['a', 'b', 'c', 'd'].map((id) => waits(id)));
    expect(await got()).toEqual([`${LOCKED}: 3 agents wait until you unlock it.`]);
  });

  it('unlocked elsewhere: the alert goes, and a later lock by hand tells only of an agent that waits', async () => {
    const { alerts, got } = run();
    alerts.start(true, []);
    alerts.changed(false);
    alerts.changed(true);
    expect(await got()).toEqual([RESTARTED, 'clear vault-locked']);
    alerts.waits([waits('a')]);
    alerts.changed(false);
    // It still says what it waited for: that is old.
    alerts.waits([waits('a')]);
    expect(await got()).toEqual([RESTARTED, 'clear vault-locked', `${LOCKED}: 1 agent waits until you unlock it.`, 'clear vault-locked']);
  });
});

describe('an agent asks for access', () => {
  it('one request: one alert, and none again for the same one', async () => {
    const { alerts, got } = await unlocked();
    alerts.waits([asks('a')]);
    minute();
    alerts.waits([asks('a')]);
    // Its call ended without an answer.
    alerts.waits([agent('a', { since: 1, locked: false, requestId: 'r-a', noAnswer: true }, { status: 'turn-ended' })]);
    expect(timers).toEqual([]);
    expect(await got()).toEqual([ONE_ASKS]);
  });

  it('five within a minute are one alert, and the next one after it is another', async () => {
    const { alerts, got } = await unlocked();
    const all = ['a', 'b', 'c', 'd', 'e'].map((id) => asks(id));
    all.forEach((_, i) => alerts.waits(all.slice(0, i + 1)));
    expect(timers).toHaveLength(1);
    expect(await got()).toEqual([]);
    minute();
    const five = `5 agents ask for access: ${PUSH_MESSAGES['vault-request'].several.body}`;
    expect(await got()).toEqual([five]);
    alerts.waits([...all, asks('f')]);
    minute();
    expect(await got()).toEqual([five, ONE_ASKS]);
  });

  it('answered elsewhere: within the minute there is no alert, later it goes with the last answer', async () => {
    const { alerts, got, answer } = await unlocked();
    alerts.waits([asks('a')]);
    answer('r-a');
    alerts.waits([]);
    minute();
    expect(await got()).toEqual([]);

    alerts.waits([asks('b'), asks('c')]);
    minute();
    answer('r-b');
    alerts.waits([asks('c')]);
    expect(await got()).toHaveLength(1);
    answer('r-c');
    // oIDE cannot tell the agent yet.
    alerts.waits([agent('c', { since: 1, locked: false, requestId: 'r-c', noAnswer: true, notWoken: 'budget' })]);
    alerts.waits([]);
    expect((await got()).slice(1)).toEqual(['clear vault-request']);
  });

  it('two requests of one agent, whose summary names one at a time: each is told once, and the alert goes with the last answer', async () => {
    const { alerts, got, answer } = await unlocked();
    const names = (requestId: string, more: Partial<VaultWait> = {}) => alerts.waits([agent('a', { since: 1, locked: false, requestId, ...more })]);
    names('r1');
    minute();
    // Its call ended without an answer, and the next one waits.
    names('r1', { noAnswer: true });
    names('r2');
    minute();
    expect(await got()).toEqual([ONE_ASKS, ONE_ASKS]);
    answer('r2');
    names('r1', { noAnswer: true });
    minute();
    expect(await got()).toEqual([ONE_ASKS, ONE_ASKS]);
    answer('r1');
    expect(await got()).toEqual([ONE_ASKS, ONE_ASKS, 'clear vault-request']);
  });

  it('a request that is over without a word goes with the next news', async () => {
    const { alerts, got, over } = await unlocked();
    alerts.waits([asks('a')]);
    minute();
    over.add('r-a');
    alerts.waits([]);
    expect(await got()).toEqual([ONE_ASKS, 'clear vault-request']);
  });

  it('locked within the minute: only the locked Vault is told', async () => {
    const { alerts, got } = await unlocked();
    alerts.waits([asks('a')]);
    alerts.changed(true);
    alerts.waits([agent('a', { since: 1, locked: true, requestId: 'r-a' })]);
    minute();
    expect(await got()).toEqual([`${LOCKED}: 1 agent waits until you unlock it.`]);
  });

  it('answered after a restart: the alert of the last run goes too', async () => {
    const { alerts, got, answer, over } = run();
    // It is read from the Vault at the unlock.
    over.add('r-a');
    const locked = [agent('a', { since: 1, locked: true, requestId: 'r-a', noAnswer: true })];
    alerts.start(true, locked);
    alerts.waits(locked);
    over.delete('r-a');
    alerts.changed(false);
    alerts.waits([asks('a')]);
    minute();
    answer('r-a');
    expect((await got()).slice(1)).toEqual(['clear vault-locked', 'clear vault-request']);
  });
});

describe('nothing is sent', () => {
  /** Everything there is to tell, in one run. */
  async function everything() {
    const { alerts, got, answer } = run();
    alerts.start(true, []);
    alerts.waits([waits('a')]);
    alerts.changed(false);
    alerts.waits([asks('a')]);
    minute();
    answer('r-a');
    return got();
  }

  it('to a device whose switch is off', async () => {
    expect(await everything()).toHaveLength(5);
    raw.length = 0;
    sender.setVaultAlerts(device, false);
    expect(await everything()).toEqual([]);
  });

  it('during Do not disturb, nor after it', async () => {
    snoozedUntil = NOW + 60_000;
    const { alerts, got } = run();
    alerts.start(true, [waits('a')]);
    await got();
    snoozedUntil = 0;
    alerts.waits([waits('a'), waits('b')]);
    expect(await got()).toEqual([]);
  });

  it('without a vault', async () => {
    const { alerts, got } = run();
    alerts.start(false, []);
    alerts.waits([]);
    // Someone makes one: it is open.
    alerts.changed(false);
    minute();
    expect(await got()).toEqual([]);
  });
});

it('no message holds an entry, an agent, a project, a reason or a command', async () => {
  const marked = (id: string, vaultWait: VaultWait) =>
    ({
      ...agent(id, vaultWait, {
        title: 'MARKER-agent',
        projectId: 'MARKER-project',
        lastMessage: 'MARKER-reason',
        error: 'MARKER-command',
        branch: 'MARKER-project',
      }),
      // What a later summary could come to hold.
      entry: 'MARKER-entry',
      reason: 'MARKER-reason',
      command: 'MARKER-command',
    }) as AgentSummary;
  const { alerts, got, answer } = run();
  alerts.start(true, []);
  alerts.waits([marked('MARKER-agent-1', { since: 1, locked: true })]);
  alerts.changed(false);
  alerts.waits([marked('MARKER-agent-1', { since: 1, locked: false, requestId: 'MARKER-entry-1' })]);
  minute();
  answer('MARKER-entry-1');
  alerts.waits(['2', '3'].map((n) => marked(`MARKER-agent-${n}`, { since: 1, locked: false, requestId: `MARKER-entry-${n}` })));
  minute();
  expect(await got()).toEqual([RESTARTED, `${LOCKED}: 1 agent waits until you unlock it.`, 'clear vault-locked', ONE_ASKS, 'clear vault-request', expect.stringMatching(/^2 agents ask for access: /)]);
  expect(raw.join()).not.toContain('MARKER');
  // Nothing but these fields, each from the fixed list.
  for (const r of raw) expect(['body,open,tag,title', 'clear']).toContain(Object.keys(JSON.parse(r) as object).sort().join());
});
