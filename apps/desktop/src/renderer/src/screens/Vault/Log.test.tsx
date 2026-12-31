// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VaultLogEvent, VaultLogQuery, type AgentSummary, type OideBridge, type VaultAccessInfo, type VaultEntrySummary, type VaultLogProblem, type VaultLogRow, type VaultLogTarget } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useVault } from '../../stores/vault';
import VaultScreen from './index';
import { problemTimes, toItems, whoText, decisionText, resultText, type LogAsk } from './log';
import { keepPlace } from './keepPlace';
import { LOG_PAGE } from './useLog';

/** Both logs against a stand-in for main that answers as `VaultAccess.readLog` does (wiki vault.md › The audit log). */

const KEY: VaultEntrySummary = { id: 'e-key', kind: 'ssh-key', name: 'GitHub deploy key', note: '', hosts: ['github.com'], commands: [], createdAt: 1, updatedAt: 1 };
const PUBLISH = { id: 'agt-1', name: 'Publish version 1.14.1' };
const RETRY = { id: 'agt-2', name: 'Retry failed webhooks' };
const OIDE = { id: 'p-1', name: 'oide' };
const BILLING = { id: 'p-2', name: 'billing-api' };
const entry = { id: KEY.id, name: KEY.name };
const old = { id: 'e-old', name: 'Old npm token' };
const at = (h: number, m: number, daysAgo = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, h, m).getTime();
};

let rows: VaultLogRow[];
let access: VaultAccessInfo[];
let existing: string[];
let problems: VaultLogProblem[];
let asked: VaultLogQuery[];
let sent: Array<[string, unknown]>;
let refused: string | undefined;
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const emit = (event: string, payload: unknown = {}) => act(async () => listeners.get(event)?.forEach((fn) => fn(payload)));

/** Adds a row, the newest so far, as the store checks it. */
const log = (time: number, event: unknown) => void rows.push({ seq: rows.length + 1, at: time, event: VaultLogEvent.parse(event) });
const ask = (time: number, over: object = {}) => log(time, { kind: 'access', agent: PUBLISH, project: OIDE, startedBy: { kind: 'person' }, entry, reason: 'Push the release branch.', target: { host: 'github.com' }, ...over });
const once = { decision: 'once', decidedBy: 'person' };

function readLog(input: unknown) {
  const q = VaultLogQuery.parse(input);
  asked.push(q);
  const names = (of: 'agent' | 'project') => [...new Map(rows.flatMap(({ event: e }) => (e.kind === 'access' && e[of] ? [[e[of].id, e[of]] as const] : []))).values()].reverse();
  const match = rows
    .filter(({ seq, event: e }) => (q.before === undefined || seq < q.before) && (!q.entryId || ('entry' in e && e.entry?.id === q.entryId)) && (!q.agentId || (e.kind === 'access' && e.agent?.id === q.agentId)) && (!q.projectId || (e.kind === 'access' && e.project?.id === q.projectId)))
    .reverse();
  const page = match.slice(0, q.limit);
  const inPage = new Set(page.flatMap(({ event: e }) => (e.kind === 'access' && e.agent ? [e.agent.id] : [])));
  return { rows: page, ...(match.length > q.limit ? { next: page.at(-1)!.seq } : {}), existing: existing.filter((id) => inPage.has(id)), agents: names('agent'), projects: names('project') };
}

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (refused === command) throw new Error('[unavailable] The oIDE server cannot be reached');
  if (command === 'vault.listRequests') return [];
  if (command === 'vault.listEntries') return { entries: [KEY], damaged: ['e-damaged'] };
  if (command === 'vault.listAccess') return { access, damaged: [] };
  if (command === 'vault.listUses') return [];
  if (command === 'vault.listSystem') return { entries: [], damaged: [], movable: [] };
  if (command === 'vault.readLog') return readLog(input);
  if (command === 'vault.checkLog') return { problems };
  sent.push([command, input]);
  if (command === 'vault.revokeAccess') {
    access = [];
    return { closed: 1 };
  }
  return {};
}

beforeEach(() => {
  [rows, access, problems, asked, sent] = [[], [], [], [], []];
  existing = [PUBLISH.id, RETRY.id];
  refused = undefined;
  listeners.clear();
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (payload: unknown) => void) => {
      const all = listeners.get(event) ?? new Set();
      listeners.set(event, all.add(fn));
      return () => all.delete(fn);
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 1 }, lockedByHand: false, dialog: null });
});
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

const tab = (name: string, scope: HTMLElement) => fireEvent.click(within(scope).getByRole('tab', { name }));
async function openWhole() {
  render(<VaultScreen />);
  await screen.findByRole('button', { name: /GitHub deploy key/ });
  tab('Log', screen.getByRole('tablist', { name: 'Vault' }));
  const panel = screen.getByRole('tabpanel', { name: 'Log' });
  await waitFor(() => expect(within(panel).queryByRole('status', { name: 'Loading' })).toBeNull());
  return panel;
}
async function openEntry() {
  render(<VaultScreen />);
  fireEvent.click(await screen.findByRole('button', { name: /GitHub deploy key/ }));
  const panel = await screen.findByRole('complementary', { name: KEY.name });
  tab('Log', panel);
  await waitFor(() => expect(within(panel).queryByRole('status', { name: 'Loading' })).toBeNull());
  return panel;
}
const texts = (scope: HTMLElement) => within(scope).queryAllByRole('listitem').map((li) => li.textContent);
const rowOf = (scope: HTMLElement, name: RegExp) => within(scope).getByRole('button', { name });
/** The facts of an open row, by their name. */
const facts = (scope: HTMLElement) => Object.fromEntries([...scope.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent]));

describe('the rows of the whole Vault', () => {
  it('one for each decision, with time, agent, project, entry, reason, target, who decided and the result', async () => {
    const steps: Array<[object, string]> = [
      [{ ...once, result: { ok: true, code: 200 }, target: { host: 'api.stripe.com', method: 'POST', path: '/v1/events' } }, 'POST api.stripe.com/v1/eventsOnceby you · Answered 200'],
      [{ decision: 'session', decidedBy: 'person', result: { ok: true, signed: true } }, 'github.comThis sessionby you · Signed'],
      [{ decision: 'always', decidedBy: 'grant', result: { ok: false, code: 1 }, target: { command: 'npm publish' } }, 'npm publishAlwaysfrom the access you gave · Failed: exit code 1'],
      [{ decision: 'denied', decidedBy: 'person' }, 'github.comDeniedby you'],
      [{ decision: 'no-answer', stillOpen: true }, 'github.comNo answerafter 10 minutes, still open'],
      [{ decision: 'no-answer' }, 'github.comNo answerand the request is closed'],
      [{}, 'github.comNo answeryet, still open'],
    ];
    steps.forEach(([over], i) => ask(at(0, i), over));
    log(at(0, 9), { kind: 'access', project: BILLING, entry, decision: 'revoked', decidedBy: 'person' });
    const panel = await openWhole();
    expect(texts(panel)).toEqual([
      '00:09Youbilling-apiGitHub deploy key Revokedby you',
      ...steps.map(([, end], i) => `00:0${i}Publish version 1.14.1oideGitHub deploy key “Push the release branch.”${end}`).reverse(),
    ]);
  });

  it('the rows of one ask are one: asked, no answer, allowed, used', async () => {
    const access = { id: 'g', at: at(0, 30), to: { kind: 'project', ...OIDE } };
    ask(at(23, 50, 1), { ask: 'r' });
    ask(at(0, 1), { ask: 'r', decision: 'no-answer', stillOpen: true });
    ask(at(0, 30), { ask: 'r', decision: 'always', decidedBy: 'person', unattended: false, access });
    ask(at(0, 31), { ask: 'r', decision: 'always', decidedBy: 'grant', access });
    ask(at(0, 32), { ask: 'r', decision: 'always', decidedBy: 'grant', access, result: { ok: true, signed: true } });
    const panel = await openWhole();
    expect(texts(panel)).toEqual(['00:32Publish version 1.14.1oideGitHub deploy key “Push the release branch.”github.comAlwaysby you · Signed']);
    fireEvent.click(rowOf(panel, /Publish/));
    expect(facts(panel)).toMatchObject({ Asked: 'Yesterday at 23:50', Decision: 'Always for all agents of oide, by you at 00:30', Result: 'Signed by oIDE. The key was not shown.' });
  });

  it('own actions are simple rows, an entry that is gone says so, and days have headings', async () => {
    const own = (action: string, more = {}) => ({ kind: 'person', action, ...more });
    log(at(12, 0, 1), own('create'));
    log(at(12, 1, 1), own('add', { entry: old }));
    log(at(12, 2, 1), own('edit', { entry: old, changed: ['name', 'note', 'hosts-added'] }));
    log(at(12, 3, 1), own('replace', { entry: old }));
    log(at(12, 4, 1), own('remove', { entry: old }));
    log(at(0, 0), { kind: 'oide', action: 'restarted' });
    log(at(0, 1), own('unlock'));
    log(at(0, 2), own('show', { entry }));
    log(at(0, 3), own('copy', { entry: { id: 'e-damaged' } }));
    log(at(0, 4), { kind: 'oide', action: 'host-keys-saved', entry, host: 'github.com', fingerprints: ['SHA256:x'] });
    const panel = await openWhole();
    expect(within(panel).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Today', 'Yesterday']);
    expect(texts(panel)).toEqual([
      '00:04oIDE saved the host key of github.comGitHub deploy key ',
      '00:03You copied the valueAn entry ',
      '00:02You showed the valueGitHub deploy key ',
      '00:01You unlocked the vault',
      '00:00Locked, because oIDE restarted',
      '12:04You removed the entryOld npm token (removed)',
      '12:03You replaced the valueOld npm token (removed)',
      '12:02You changed the name, changed the note and added an addressOld npm token (removed)',
      '12:01You added the entryOld npm token (removed)',
      '12:00You created the vault',
    ]);
    expect(within(panel).queryAllByRole('button')).toEqual([]);
  });

  it('access given in advance says for whom', async () => {
    const give = (over: object) => log(at(0, 1), { kind: 'access', project: OIDE, entry, decidedBy: 'person', ...over });
    give({ agent: PUBLISH, decision: 'session' });
    give({ decision: 'always', unattended: false });
    give({ decision: 'always', unattended: true });
    expect(texts(await openWhole()).map((t) => t!.split('deploy key ')[1])).toEqual([
      'Alwaysby you, for all its agents, also those of Autopilot and schedules',
      'Alwaysby you, for all its agents',
      'This sessionby you, for Publish version 1.14.1',
    ]);
  });

  it('filters by agent and project, whom the log names', async () => {
    ask(at(0, 1), once);
    ask(at(0, 2), { ...once, agent: RETRY, project: BILLING });
    log(at(0, 3), { kind: 'person', action: 'lock' });
    const panel = await openWhole();
    const pick = (label: string, value: string) => fireEvent.change(within(panel).getByLabelText(label), { target: { value } });
    expect([...within(panel).getByLabelText('Agent').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['All agents', RETRY.name, PUBLISH.name]);
    expect(texts(panel)).toHaveLength(3);
    pick('Agent', PUBLISH.id);
    await waitFor(() => expect(texts(panel)).toEqual([expect.stringContaining(PUBLISH.name)]));
    pick('Project', BILLING.id);
    expect(await within(panel).findByText('Nothing matches these filters')).toBeTruthy();
    pick('Agent', '');
    await waitFor(() => expect(texts(panel)).toEqual([expect.stringContaining(RETRY.name)]));
    expect(asked.at(-1)).toMatchObject({ projectId: BILLING.id });
    expect(asked.at(-1)!.agentId).toBeUndefined();
  });
});

describe('an open row', () => {
  const given: VaultAccessInfo = { id: 'g', at: at(12, 0, 1), entry: KEY.id, how: 'always', holder: { kind: 'project', ...OIDE, unattended: true } };
  const use = () =>
    ask(at(0, 1), {
      work: { kind: 'card', boardId: 'b', id: 'c', name: 'Publish 1.14.1' },
      startedBy: { kind: 'autopilot' },
      target: { command: 'npm publish --access public', secretIn: { way: 'env', variable: 'NPM_TOKEN' } },
      decision: 'always',
      decidedBy: 'grant',
      access: { id: 'g', at: given.at, to: { kind: 'project', ...OIDE } },
      result: { ok: true, code: 0 },
    });

  it('has everything, opens the agent, and takes back access that still exists', async () => {
    access = [given];
    use();
    const panel = await openEntry();
    const toggle = rowOf(panel, /Publish version/);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(facts(panel)).toEqual({
      'Started by': 'Autopilot',
      Card: 'Publish 1.14.1',
      Reason: '“Push the release branch.”',
      Command: 'npm publish --access public',
      'Value goes in': 'the variable NPM_TOKEN',
      Decision: 'Access you gave oide yesterday at 12:00, Always',
      Result: 'Finished with exit code 0.',
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Revoke access for oide' }));
    await waitFor(() => expect(sent).toEqual([['vault.revokeAccess', { id: 'g' }]]));
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    await emit('vault.accessChanged', { entry: KEY.id });
    await waitFor(() => expect(within(panel).queryByRole('button', { name: /^Revoke/ })).toBeNull());
    fireEvent.click(within(panel).getByRole('button', { name: 'Open agent' }));
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: PUBLISH.id } });
  });

  it('Open agent goes to the artifact of a research or planning agent, not to Focus', async () => {
    useAgents.setState({ byId: { [PUBLISH.id]: { id: PUBLISH.id, projectId: OIDE.id, artifactId: 'rec-1', purpose: 'research' } as AgentSummary } });
    try {
      use();
      const panel = await openEntry();
      fireEvent.click(rowOf(panel, /Publish version/));
      fireEvent.click(within(panel).getByRole('button', { name: 'Open agent' }));
      expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'rec-1', open: true } });
    } finally {
      useAgents.setState({ byId: {} });
    }
  });

  it('an agent that is gone cannot be opened', async () => {
    existing = [];
    use();
    const panel = await openEntry();
    fireEvent.click(rowOf(panel, /Publish version/));
    expect(within(panel).queryByRole('button', { name: 'Open agent' })).toBeNull();
  });

  it('shows the hidden characters of the agent’s text, and no markup of it', async () => {
    ask(at(0, 1), { reason: 'Safe \u202Eevil <b>bold</b>\u0007', target: { command: 'echo a\u200Bb' }, agent: { id: 'x', name: 'Nice\u2066' } });
    const panel = await openEntry();
    const [text] = texts(panel);
    for (const part of ['“Safe [U+202E]evil <b>bold</b>[U+0007]”', 'echo a[U+200B]b', 'Nice[U+2066]']) expect(text).toContain(part);
    expect(panel.querySelector('b')).toBeNull();
  });
});

describe('reading on', () => {
  it('of 5,000 rows it loads the first page only, and the second on demand', async () => {
    for (let i = 0; i < 5000; i++) ask(at(0, 0), { agent: { id: `a${i}`, name: `Agent ${i}` } });
    const panel = await openWhole();
    expect(texts(panel)).toHaveLength(LOG_PAGE);
    expect(asked).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: 'Show older' }));
    await waitFor(() => expect(texts(panel)).toHaveLength(2 * LOG_PAGE));
    expect(asked.map((q) => q.before)).toEqual([undefined, 5000 - LOG_PAGE + 1]);
  });

  it('goes on past a page that only completes what is shown', async () => {
    ask(at(0, 0), { agent: RETRY });
    for (let i = 0; i < LOG_PAGE * 2; i++) ask(at(0, 0), { ask: 'one' });
    const panel = await openWhole();
    expect(texts(panel)).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: 'Show older' }));
    await waitFor(() => expect(texts(panel)).toHaveLength(2));
    expect(within(panel).queryByRole('button', { name: 'Show older' })).toBeNull();
  });

  it('new rows come on top while it is open, also more than a page of them, and an open row stays open', async () => {
    ask(at(0, 0), { ask: 'one' });
    const panel = await openEntry();
    fireEvent.click(rowOf(panel, /Publish version/));
    ask(at(0, 1), { ...once, ask: 'one' });
    for (let i = 0; i < LOG_PAGE + 5; i++) ask(at(0, 2), { agent: RETRY });
    await emit('vault.logChanged');
    await waitFor(() => expect(texts(panel)).toHaveLength(LOG_PAGE + 6));
    expect(rowOf(panel, /Publish version/).getAttribute('aria-expanded')).toBe('true');
    expect(facts(panel).Decision).toBe('Once, by you at 00:01');
  });

  it('keeps the focus and the open row when a day’s last row gets a result, also from the day before', async () => {
    ask(at(23, 50, 1), { ask: 'old', agent: RETRY });
    ask(at(0, 0), { ask: 'one' });
    ask(at(0, 1), { ask: 'two', agent: { id: 'agt-3', name: 'Another' } });
    const panel = await openWhole();
    const first = rowOf(panel, /Publish version/);
    for (const name of [/Publish version/, /Retry failed/]) {
      const row = rowOf(panel, name);
      fireEvent.click(row);
      row.focus();
      ask(at(0, 2), { ...once, ...(name.test(RETRY.name) ? { ask: 'old', agent: RETRY } : { ask: 'one' }) });
      await emit('vault.logChanged');
      await waitFor(() => expect(texts(panel)[0]).toMatch(name));
      expect(document.activeElement).toBe(rowOf(panel, name));
      expect(rowOf(panel, name).getAttribute('aria-expanded')).toBe('true');
    }
    // Not made anew, only moved.
    expect(first.isConnected).toBe(true);
    expect(within(panel).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Today']);
  });

  it('an agent that is only on the first of several new pages can be opened', async () => {
    ask(at(0, 0));
    const panel = await openWhole();
    for (let i = 0; i < LOG_PAGE + 5; i++) ask(at(0, 1));
    ask(at(0, 2), { agent: RETRY });
    await emit('vault.logChanged');
    await waitFor(() => expect(texts(panel)).toHaveLength(LOG_PAGE + 7));
    fireEvent.click(rowOf(panel, /Retry failed/));
    expect(within(panel).getByRole('button', { name: 'Open agent' })).toBeTruthy();
  });

  it.each([
    ['scrolled down: the first row in view stays', 100, false, 140],
    ['at the top: the new row comes into view', 0, false, 0],
    ['at the top with an open row: that one stays', 0, true, 40],
  ])('%s', (_what, scrollTop, open, after) => {
    document.body.innerHTML = '<div style="overflow-y: auto"><div id="list"></div></div>';
    const list = document.getElementById('list')!;
    const scroller = list.parentElement!;
    const HEIGHT = 40;
    const box = (top: number, height: number) => ({ top, bottom: top + height }) as DOMRect;
    scroller.getBoundingClientRect = () => box(0, 200);
    const add = (key: string) => {
      const row = document.createElement('div');
      row.dataset.logRow = key;
      row.getBoundingClientRect = () => box([...list.children].indexOf(row) * HEIGHT - scroller.scrollTop, HEIGHT);
      list.prepend(row);
      return row;
    };
    for (let i = 0; i < 20; i++) add(String(i));
    if (open) (list.children[1] as HTMLElement).dataset.open = 'true';
    scroller.scrollTop = scrollTop;
    keepPlace(list, () => void add('new'));
    expect(scroller.scrollTop).toBe(after);
    document.body.innerHTML = '';
  });
});

describe('the check, and what is not there', () => {
  it('says that nothing was changed; an empty log says what will be here', async () => {
    const panel = await openWhole();
    expect(await within(panel).findByText('Checked: no row was changed or is missing.')).toBeTruthy();
    expect(within(panel).getByText('Nothing in the log yet')).toBeTruthy();
  });

  it('says between which times a damaged log does not add up, and still shows it', async () => {
    problems = [{ from: at(11, 5), to: at(13, 20) }];
    ask(at(0, 1), once);
    const panel = await openWhole();
    const warning = await within(panel).findByRole('alert');
    expect(warning.textContent).toBe('The log does not add upAt least one row between 11:05 and 13:20 today was changed or removed outside oIDE.');
    expect(within(panel).queryByText(/^Checked/)).toBeNull();
    expect(texts(panel)).toHaveLength(1);
  });

  it('an entry nobody asked for says so above the person’s own rows; a damaged log warns there too', async () => {
    log(at(0, 1), { kind: 'person', action: 'add', entry });
    problems = [{ from: at(0, 0) }, {}, { to: at(0, 0) }, {}, {}];
    const panel = await openEntry();
    expect(within(panel).getByText('No agent has asked for this entry')).toBeTruthy();
    expect(texts(panel)).toEqual(['00:01You added the entry']);
    expect((await within(panel).findByRole('alert')).textContent).toMatch(/after 00:00 today .*At least one row was changed.*before 00:00 today .*And at 2 more places\.$/);
    expect(asked[0]).toMatchObject({ entryId: KEY.id });
  });

  it('a log that cannot be read says so, and reads again', async () => {
    refused = 'vault.readLog';
    ask(at(0, 1), once);
    const panel = await openWhole();
    expect(within(panel).getByText('The oIDE server cannot be reached')).toBeTruthy();
    refused = undefined;
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(texts(panel)).toHaveLength(1));
  });
});

it('the words for times, results and decisions', () => {
  const now = new Date(2026, 11, 28, 15, 0).getTime();
  const t = (d: number, h: number, m: number, y = 2026) => new Date(y, 11, d, h, m).getTime();
  expect(problemTimes({ from: t(27, 23, 10), to: t(28, 9, 2) }, now)).toBe('between 23:10 yesterday and 09:02 today');
  expect(problemTimes({ from: t(28, 9, 2), to: t(28, 9, 2) }, now)).toBe('at 09:02 today');
  expect(problemTimes({ to: t(9, 9, 2) }, now)).toMatch(/^before 09:02 on .*9/);
  const host: VaultLogTarget = { host: 'a.example' };
  expect(resultText({ ok: false, code: 403 }, host).text).toBe('Failed: 403');
  expect(resultText({ ok: false, stopped: 'revoked' }, host).text).toBe('Stopped: access revoked');
  expect(resultText({ ok: false }, host).text).toBe('Failed');
  const item = (event: object) => toItems([{ seq: 1, at: t(9, 9, 2, 2025), event: VaultLogEvent.parse({ kind: 'access', reason: 'x', ...event }) }])[0] as LogAsk;
  const locked = item({ decision: 'no-answer', stillOpen: true });
  expect([whoText(locked), decisionText(locked, now)]).toEqual(['after 10 minutes, the vault was locked', 'No answer after 10 minutes, because the vault was locked.']);
  expect(decisionText(item({ decision: 'denied', decidedBy: 'person' }), now)).toMatch(/^Denied, by you on .*9.*2025 at 09:02$/);
  // Only the use is loaded yet: a "once" is the person's all the same.
  expect(whoText(item({ decision: 'once', decidedBy: 'grant' }))).toBe('by you');
  // Its date is that of the answer, not of the use.
  const access = { id: 'g', at: t(9, 8, 30, 2025), to: { kind: 'agent', ...PUBLISH } };
  expect(decisionText(item({ decision: 'once', decidedBy: 'grant', access }), now)).toMatch(/^Once, by you on .*9.*2025 at 08:30$/);
  expect(decisionText(item({ decision: 'once', decidedBy: 'grant' }), now)).toBe('Once, by you');
});
