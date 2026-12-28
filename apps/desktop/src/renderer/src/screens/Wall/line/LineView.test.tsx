// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_QUERY } from '@oide/ui';
import type { AgentSummary, LandingMode, LineRun, LocalLandingStatus, OideBridge, PermissionRequest } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { keymap } from '../../../lib/keymap';
import { LINE_MARKS, MARK_PHRASE, lineMarkOf, lineOrder, placeOf, type LineStep } from '../../../lib/line';
import { projects, settings } from '../../../lib/mock/fixtures';
import { lineAgents, lineLanded, lineRuns } from '../../../lib/mock/wall';
import { trackContextMenuOpened, trackWallLimitOpened, trackWallView } from '../../../lib/telemetry';
import { isNeedsYou, useAgents } from '../../../stores/agents';
import { useLanding } from '../../../stores/landing';
import { useNewProject } from '../../../stores/newProject';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useScope } from '../../../stores/scope';
import { useSettings } from '../../../stores/settings';
import WallScreen from '../index';
import { statusDetail } from '../logic';
import { useWall } from '../wallState';
import { useLineHistory } from './useLineHistory';

/**
 * The clock of this file: a local noon, so all the sample's landed work (up to 3 hours old) falls on today. Only `Date` is
 * fake, so `waitFor` still runs. Hoisted, because the sample takes its times when it is imported.
 */
const NOON = vi.hoisted(() => {
  const noon = new Date(2026, 11, 27, 12).getTime();
  vi.setSystemTime(noon);
  return noon;
});

vi.mock('../../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../../lib/telemetry')>()), trackContextMenuOpened: vi.fn(), trackWallView: vi.fn(), trackWallLimitOpened: vi.fn() }));

// A row asks for its place each time it renders, and nothing else on the line does.
vi.mock('../../../lib/line', async (orig) => {
  const line = await orig<typeof import('../../../lib/line')>();
  return { ...line, placeOf: vi.fn(line.placeOf) };
});

/** What main answers about the past; undefined: the read fails. */
let past: { landed?: AgentSummary[]; runs?: LineRun[] } = {};
/** What main answers to `checks.forProject`; undefined: nothing. */
let checks: unknown;
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'agents.listArchived' && past.landed) return { items: past.landed, total: past.landed.length };
  if (command === 'autopilot.runs' && past.runs) return { runs: past.runs };
  if (command === 'checks.forProject' && checks) return checks;
  if (command === 'checks.accept') return { ok: true };
  if (command === 'agents.answerPermission') return { ok: true };
  if (command === 'scope.set') return (input as { scope: string }).scope;
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const sample = lineAgents();
const byTitle = (title: string): AgentSummary => useAgents.getState().order.map((id) => useAgents.getState().byId[id]!).find((a) => a.title === title)!;

function seed(agents: AgentSummary[] = sample) {
  useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, structuredClone(a)])), order: agents.map((a) => a.id), events: {}, loaded: true, loadError: null, loading: false });
}
const update = (title: string, patch: Partial<AgentSummary>) => act(() => useAgents.getState().applySummary({ ...byTitle(title), ...patch }));

const column = (name: string) => screen.getByRole('region', { name });
const rowsIn = (name: string) => within(column(name)).queryAllByRole('listitem').map((li) => within(li).getByRole('button'));
const titles = (name: string) => rowsIn(name).map((r) => r.textContent);
/** The number of a step on the river, above its column. */
const count = (name: string) => screen.getByTestId(`count-${column(name).dataset.step}`).textContent;
const row = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title}: `) });
const focusedTitle = () => document.activeElement?.textContent;
const tip = (el: HTMLElement) => document.getElementById(el.getAttribute('aria-describedby')!)!;
const press = (key: string) => act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key }));
const search = (text: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search agents' }), { target: { value: text } });
const answers = () => invoke.mock.calls.filter(([c]) => c === 'agents.answerPermission').map(([, i]) => i);

let detach: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(NOON);
  past = {};
  checks = undefined;
  seed();
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useLanding.setState({ status: { paused: false, projects: [] } });
  useScope.setState({ scope: 'all' });
  useWall.setState({ view: 'line', lastLive: 'line', filter: 'all', query: '', searchFocusPending: false, focusedId: null, highlighted: {}, pointed: null, pinned: null, compactFor: null, seen: {}, reading: null });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});

describe('The line: columns', () => {
  const HEADING: Record<Exclude<LineStep, 'landed'>, string> = { queued: 'Queued', working: 'Working', checking: 'Checking', ready: 'Finished' };

  it('the mock wall has about 30 agents with every mark', () => {
    expect(sample.length).toBeGreaterThanOrEqual(28);
    expect(new Set(sample.map((a) => lineMarkOf(a)?.mark))).toEqual(new Set(LINE_MARKS.filter((m) => m !== 'landed')));
  });

  it('puts every agent in the column of its step, and the count says how many', () => {
    render(<WallScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'The line' })).toBeTruthy();
    for (const [step, name] of Object.entries(HEADING)) {
      const expected = sample.filter((a) => lineMarkOf(a)?.step === step);
      expect(new Set(titles(name)), name).toEqual(new Set(expected.map((a) => a.title)));
      expect(count(name), name).toBe(String(expected.length));
    }
    expect(titles('Working').slice(0, 6)).toEqual(['Publish the emulator image', 'Address autocomplete', 'Partition the events table', 'Order summary panel', 'Coupon field', 'Idempotency keys']);
  });

  it('an agent that moves on changes column and counts, and its row keeps the focus', () => {
    render(<WallScreen />);
    act(() => row('Retry a stalled upload').focus());
    const checking = rowsIn('Checking').length;
    update('Retry a stalled upload', { status: 'ready-for-review', verification: { state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'off', startedAt: 1 } });
    expect(titles('Working')).not.toContain('Retry a stalled upload');
    expect(titles('Checking')).toContain('Retry a stalled upload');
    expect(count('Checking')).toBe(String(checking + 1));
    expect(focusedTitle()).toBe('Retry a stalled upload');
  });

  it('draws the Projects sidebar, but no Artifacts aside and no filter chips, and ignores the chip picked in Tiles', () => {
    useWall.setState({ filter: 'review' });
    render(<WallScreen />);
    expect(screen.getAllByRole('complementary').map((a) => a.getAttribute('aria-label'))).toEqual(['Projects']);
    expect(screen.getByRole('group', { name: 'Filter' }).className).toContain('hidden');
    expect(titles('Queued')).toHaveLength(4);
  });
});

describe('The line: what queued agents wait for', () => {
  const queueHelp = () => within(column('Queued')).getByTestId('line-help').textContent;
  const agent = (id: string, status: AgentSummary['status'], patch: Partial<AgentSummary> = {}): AgentSummary => ({ ...structuredClone(sample[0]!), id, title: id, projectId: 'oide', status, pendingPermission: undefined, workIn: undefined, kind: undefined, purpose: undefined, ...patch });
  const limit = (maxRunning: number) => act(() => useSettings.getState().apply({ ...settings, agents: { ...settings.agents, maxRunning } }));

  it('says how many run in every project and what the limit is, and leaves out agents that take no slot', () => {
    seed([
      agent('Waiting', 'queued'),
      agent('Here', 'running'),
      agent('Elsewhere', 'starting', { projectId: 'docs-site' }),
      agent('Asks', 'needs-permission', { projectId: 'docs-site' }),
      agent('Done', 'ready-for-review'),
      agent('Artifact', 'running', { workIn: 'artifact-folder', artifactId: 'art-1' }),
      agent('Orchestrator', 'running', { workIn: 'artifact-folder', kind: 'orchestrator' }),
    ]);
    useScope.setState({ scope: 'oide' });
    limit(3);
    render(<WallScreen />);
    expect(titles('Queued')).toEqual(['Waiting']);
    expect(titles('Working')).toEqual(['Here']);
    expect(queueHelp()).toBe('3 of 3 agents running. The next one starts when one finishes. Change the limit');
  });

  it('follows the limit and the agents without a reload', () => {
    seed([agent('Waiting', 'queued'), agent('A', 'running'), agent('B', 'running')]);
    limit(2);
    render(<WallScreen />);
    expect(queueHelp()).toMatch(/^2 of 2 agents running\. The next one starts when one finishes\./);
    limit(1);
    expect(queueHelp()).toMatch(/^2 of 1 agents running\. The next one starts when 2 finish\./);
    limit(4);
    expect(queueHelp()).toMatch(/^2 of 4 agents running\. The next one starts soon\./);
    update('A', { status: 'ready-for-review' });
    expect(queueHelp()).toMatch(/^1 of 4 agents running\./);
  });

  it('Change the limit opens Settings › Agents at Max running', () => {
    render(<WallScreen />);
    fireEvent.click(within(column('Queued')).getByRole('button', { name: 'Change the limit' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'max-running' } });
    expect(trackWallLimitOpened).toHaveBeenCalledExactlyOnceWith('line');
  });

  it('with nothing queued it only says what the column is', () => {
    seed(sample.filter((a) => a.status !== 'queued'));
    render(<WallScreen />);
    expect(queueHelp()).toBe('Waits for a free slot');
    expect(within(column('Queued')).queryByRole('button')).toBeNull();
  });
});

describe('The line: bar', () => {
  it('Line, Tiles, Archived: the switch changes the view and Line is the default', () => {
    expect(useWall.getInitialState()).toMatchObject({ view: 'line', lastLive: 'line' });
    render(<WallScreen />);
    const views = within(screen.getByRole('radiogroup', { name: 'Show agents' })).getAllByRole('radio');
    expect(views.map((v) => v.textContent)).toEqual(['Line', 'Tiles', expect.stringMatching(/^Archived/)]);
    fireEvent.click(views[1]!);
    expect(document.querySelectorAll('article[data-agent-id]')).toHaveLength(sample.length);
    expect(screen.getByRole('complementary', { name: 'Projects' })).toBeTruthy();
    expect(trackWallView).toHaveBeenCalledExactlyOnceWith('tiles');
  });

  it('leaving Archived goes back to the live view it was opened from', () => {
    useWall.getState().setView('archived');
    useWall.getState().showLive();
    expect(useWall.getState().view).toBe('line');
  });

  it('search narrows the rows and the counts, and says so when nothing matches', () => {
    render(<WallScreen />);
    search('tests');
    expect(titles('Queued')).toEqual(['Checkout end-to-end tests']);
    expect(count('Queued')).toBe('1');
    expect(titles('Working')).toEqual([]);
    expect(count('Working')).toBe('0');
    search('zzz');
    expect(screen.getByRole('status').textContent).toContain('No agents match “zzz”');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(titles('Queued')).toHaveLength(4);
  });

  it('the project picker scopes the line through the shared scope', async () => {
    render(<WallScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Project: All projects' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'billing-api' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('scope.set', { scope: 'billing-api' }));
    const mine = sample.filter((a) => a.projectId === 'billing-api');
    const shown = ['Queued', 'Working', 'Checking', 'Finished'].flatMap(titles);
    expect(new Set(shown)).toEqual(new Set(mine.map((a) => a.title)));
    fireEvent.click(screen.getByRole('button', { name: 'Project: billing-api' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'All projects' }));
    expect(useScope.getState().scope).toBe('all');
  });

  it('Spawn agent opens Spawn on the project in scope', () => {
    useScope.setState({ scope: 'oide' });
    render(<WallScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Spawn agent' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'spawn', params: { projectId: 'oide' } });
  });
});

describe('The line: Projects sidebar', () => {
  const sidebar = () => within(screen.getByRole('complementary', { name: 'Projects' }));
  const project = (name: string) => within(sidebar().getByRole('group', { name })).getByTitle(`Show only ${name}`);
  const shown = () => ['Queued', 'Working', 'Checking', 'Finished'].flatMap(titles);
  const pressed = (el: HTMLElement) => el.getAttribute('aria-pressed') === 'true';

  it('+ opens the New project dialog, and the added project appears without leaving the line', () => {
    useNewProject.setState({ open: false });
    render(<WallScreen />);
    fireEvent.click(sidebar().getByRole('button', { name: 'New project' }));
    expect(useNewProject.getState()).toMatchObject({ open: true, tab: 'open' });
    act(() => useProjects.setState({ list: [...projects, { ...projects[0]!, id: 'new-app', name: 'new-app' }] }));
    expect(project('new-app')).toBeTruthy();
    expect(useWall.getState().view).toBe('line');
  });

  it('a project narrows the river, the columns, what landed and the cards; again, or All projects, shows everything', async () => {
    past.landed = lineLanded();
    render(<WallScreen />);
    await act(async () => {});
    const cards = () => within(screen.getByRole('region', { name: 'What clears the most' })).getAllByRole('listitem').length;
    const all = { rows: shown(), landed: titles('Landed today'), cards: cards() };
    const { id, name } = projects.find((p) => p.name === 'billing-api')!;
    fireEvent.click(project(name));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('scope.set', { scope: id }));
    const mine = sample.filter((a) => a.projectId === id && lineMarkOf(a));
    expect(new Set(shown())).toEqual(new Set(mine.map((a) => a.title)));
    expect(count('Working')).toBe(String(mine.filter((a) => lineMarkOf(a)?.step === 'working').length));
    expect(titles('Landed today')).toEqual(lineLanded().filter((a) => a.projectId === id).map((a) => a.title));
    expect(cards()).toBeLessThan(all.cards);
    fireEvent.click(project(name));
    expect({ rows: shown(), landed: titles('Landed today'), cards: cards() }).toEqual(all);
    fireEvent.click(project(name));
    fireEvent.click(sidebar().getByRole('button', { name: /^All projects/ }));
    expect({ rows: shown(), landed: titles('Landed today'), cards: cards() }).toEqual(all);
  });

  it('the selected project matches the picker in the bar both ways, and stays over the views', async () => {
    render(<WallScreen />);
    fireEvent.click(project('billing-api'));
    expect(pressed(project('billing-api'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Project: billing-api' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'oide' }));
    await act(async () => {});
    expect([pressed(project('billing-api')), pressed(project('oide'))]).toEqual([false, true]);
    const aside = screen.getByRole('complementary', { name: 'Projects' });
    for (const view of [/^Tiles/, /^Archived/, /^Line/]) {
      fireEvent.click(screen.getByRole('radio', { name: view }));
      await act(async () => {});
      // The same element: it is not drawn anew, so its scroll position and focus stay.
      expect(screen.getByRole('complementary', { name: 'Projects' })).toBe(aside);
      expect(pressed(project('oide'))).toBe(true);
    }
    expect(screen.getByRole('button', { name: 'Project: oide' })).toBeTruthy();
  });

  it('an agent selects and focuses its row and scrolls it into view', () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = function (this: Element) { scrolled(this); };
    render(<WallScreen />);
    fireEvent.click(sidebar().getByRole('button', { name: 'Apple Pay button' }));
    expect(document.activeElement).toBe(row('Apple Pay button'));
    expect(row('Apple Pay button').dataset.focused).toBe('true');
    expect(scrolled).toHaveBeenCalledExactlyOnceWith(row('Apple Pay button'));
    expect(useRouter.getState().route.screen).toBe('wall');
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('an agent that a search or another project hides is shown, then selected', async () => {
    render(<WallScreen />);
    const other = projects.find((p) => p.id !== byTitle('Apple Pay button').projectId)!;
    fireEvent.click(project(other.name));
    search('zzz');
    fireEvent.click(sidebar().getByRole('button', { name: 'Apple Pay button' }));
    await waitFor(() => expect(document.activeElement).toBe(row('Apple Pay button')));
    expect(useScope.getState().scope).toBe('all');
  });

  it("a reviewer, which has no row, selects its builder's", () => {
    const builder = byTitle('Apple Pay button');
    seed([...sample, { ...structuredClone(builder), id: 'reviewer', title: 'Review: Apple Pay', reviewOf: builder.id }]);
    render(<WallScreen />);
    fireEvent.click(sidebar().getByRole('button', { name: 'Review: Apple Pay' }));
    expect(document.activeElement).toBe(row('Apple Pay button'));
  });
});

describe('The line: legend', () => {
  const marksIn = (el: Element) => new Set([...el.querySelectorAll<HTMLElement>('[data-mark]')].map((m) => m.dataset.mark));
  const legend = () => screen.getByRole('list', { name: 'Legend' });
  const onRows = () => new Set([...document.querySelectorAll('section[data-step]')].flatMap((c) => [...marksIn(c)]));

  it('lists exactly the marks of the rows, landed ones too, each with its phrase, and follows search, scope and status', async () => {
    past.landed = lineLanded();
    render(<WallScreen />);
    await act(async () => {});
    expect(onRows()).toEqual(new Set(LINE_MARKS));
    expect(within(legend()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(LINE_MARKS.map((m) => MARK_PHRASE[m]));

    search('tray');
    expect([...onRows()]).toEqual(['landed']);
    expect(marksIn(legend())).toEqual(onRows());

    search('');
    act(() => useScope.setState({ scope: 'billing-api' }));
    expect(onRows().size).toBeLessThan(LINE_MARKS.length);
    expect(marksIn(legend())).toEqual(onRows());

    act(() => useScope.setState({ scope: 'all' }));
    seed([byTitle('Apple Pay button')]);
    act(() => useLineHistory.setState({ landed: [] }));
    expect([...marksIn(legend())]).toEqual(['running']);
    update('Apple Pay button', { status: 'has-question' });
    expect([...marksIn(legend())]).toEqual(['question']);
  });

  it('draws checks and review with different shapes in the same colour', () => {
    render(<WallScreen />);
    const look = (mark: string) => legend().querySelector(`[data-mark=${mark}] > span`)!.className;
    expect(look('checks')).not.toMatch(/\bbg-/);
    expect(look('review')).toContain('bg-[linear-gradient(');
    for (const mark of ['checks', 'review']) expect(look(mark)).toContain('border-ok');
  });
});

describe('The line: what landed and how long steps take', () => {
  const MIN = 60_000;
  const help = (name: string) => within(column(name)).queryByTestId('line-help')?.textContent;
  const sentence = () => screen.queryByTestId('line-sentence')?.textContent;
  /** The runs of what landed, and one that waits to merge for `minutes`. */
  const waiting = (minutes: number): LineRun[] => {
    const at = Date.now() - minutes * MIN;
    const id = sample.find((a) => a.title === 'Local-only status fix')!.id;
    const runs = lineRuns().filter((r) => r.outcome === 'merged' || r.agentId === id);
    return runs.map((r) => (r.outcome === 'open' ? { ...r, steps: [{ node: 'landing', kind: 'flow', at }] } : r));
  };
  const renderLine = async () => {
    render(<WallScreen />);
    await act(async () => {});
  };

  it('lists what landed as grey rows under a count; a click opens the session in Focus', async () => {
    past.landed = lineLanded().slice(0, 2);
    await renderLine();
    expect(titles('Landed today')).toEqual(['Fix the tray icon on Linux', 'Shorter tile titles']);
    expect(count('Landed today')).toBe('2');
    // Two landings say nothing about a pace.
    expect(help('Landed today')).toBeUndefined();
    act(() => row('Order summary panel').focus());
    const landed = screen.getByRole('button', { name: 'Shorter tile titles: Merged' });
    act(() => landed.focus());
    // Y must not answer the row that was selected before.
    press('y');
    expect(answers()).toEqual([]);
    fireEvent.click(landed);
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'landed-1' } });
  });

  it('search and scope narrow what landed too', async () => {
    past.landed = lineLanded();
    await renderLine();
    search('tray');
    expect(titles('Landed today')).toEqual(['Fix the tray icon on Linux']);
    expect(screen.queryByText(/No agents match/)).toBeNull();
  });

  it('keeps the line when everything has landed', async () => {
    seed([]);
    past = { landed: lineLanded(), runs: [] };
    await renderLine();
    expect(screen.queryByText('No agents yet')).toBeNull();
    expect(titles('Landed today')).toHaveLength(12);
    expect(sentence()).toBe('Nothing finished is waiting for you.');
  });

  it('says how long each step usually takes, and "now" when finished work waits longer', async () => {
    past.runs = waiting(19);
    await renderLine();
    expect(['Working', 'Checking', 'Finished'].map(help)).toEqual(['Usually 48m each', 'Usually 7m each', 'Usually 6m, now 19m']);
    expect(sentence()).toBe('Slowest step: merging. Finished work has waited up to 19m for you.');
    // A search does not change what waits.
    search('zzz');
    expect(sentence()).toContain('19m');
  });

  it('names no slowest step while the wait is a usual one', async () => {
    past.runs = waiting(4);
    await renderLine();
    expect(help('Finished')).toBe('Usually 6m');
    expect(sentence()).toBe('Finished work has waited up to 4m for you.');
  });

  it('nothing finished', async () => {
    seed(sample.filter((a) => lineMarkOf(a)?.step !== 'ready'));
    past.runs = waiting(19);
    await renderLine();
    expect(help('Finished')).toBe('Usually 6m');
    expect(sentence()).toBe('Nothing finished is waiting, but 9 agents need you.');
  });

  it.each<[string, typeof past]>([
    ['no runs yet', { landed: [], runs: [] }],
    ['a failed read', {}],
  ])('%s: the line works, with no "Usually" and no waiting time', async (_, answer) => {
    past = answer;
    await renderLine();
    expect(['Working', 'Checking', 'Finished'].map(help)).toEqual(['What needs you comes first', 'In checks or review', 'Not merged yet']);
    expect(screen.queryByText(/Usually/)).toBeNull();
    expect(sentence()).toBeUndefined();
    expect(titles('Queued')).toHaveLength(4);
    // Without an answer the column cannot claim that nothing landed.
    expect(count('Landed today')).toBe(answer.landed ? '0' : '');
  });
});

describe('The line: work oIDE lands on its own', () => {
  const MIN = 60_000;
  const VERIFIED = 'Local-only status fix';
  const PERSON = 'Protect the release folder';
  const OPEN = { number: 1, url: 'https://example.com/1', state: 'open' as const };
  const ids = (...names: string[]) => names.map((t) => sample.find((a) => a.title === t)!.id);
  const landing = (mode: LandingMode) => useSettings.setState({ settings: { ...settings, agents: { ...settings.agents, landing: { ...settings.agents.landing, mode: { oide: mode } } } } });
  const queue = (project: Partial<LocalLandingStatus['projects'][number]>) =>
    act(() => useLanding.setState({ status: { paused: false, projects: [{ projectId: 'oide', push: true, queued: ids(VERIFIED), ...project }] } }));
  const cards = () => within(screen.getByTestId('answer-strip')).getAllByRole('listitem').map((c) => c.textContent);
  const sentence = () => screen.queryByTestId('line-sentence')?.textContent;
  /** Only finished work, all of one project: Verified waits for 19 minutes, what needs a person for 5. */
  const show = async (mode: LandingMode, ...names: string[]) => {
    landing(mode);
    // As pull requests: open, with nothing in its way.
    const pr = mode === 'pull_request' ? { pr: OPEN } : {};
    seed(sample.filter((a) => names.includes(a.title)).map((a) => ({ ...a, projectId: 'oide', ...pr })));
    past.runs = names.map((t) => ({ ...lineRuns()[0]!, agentId: ids(t)[0]!, outcome: 'open', steps: [{ node: 'landing', kind: 'flow', at: Date.now() - (t === VERIFIED ? 19 : 5) * MIN }] }));
    render(<WallScreen />);
    await act(async () => {});
  };

  it.each(['merge_main', 'pull_request'] as const)('%s: Verified work waits for nobody, and its row says so', async (mode) => {
    await show(mode, VERIFIED);
    expect(cards()).toEqual(['Nothing waits for you. The line runs on its own.']);
    expect(sentence()).toBe('Nothing finished is waiting for you.');
    expect(titles('Finished')).toEqual([VERIFIED]);
    expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: Verified, lands on its own`);
    act(() => row(VERIFIED).focus());
    expect(tip(row(VERIFIED)).textContent).toContain('Verified, lands on its own');
  });

  it.each(['merge_main', 'pull_request'] as const)('%s: work that needs a person still waits for you', async (mode) => {
    await show(mode, VERIFIED, PERSON);
    expect(cards()).toEqual([`1 is ready for review${PERSON}: waiting for a person.Review`]);
    expect(sentence()).toContain('up to 5m for you.');
    expect(row(PERSON).getAttribute('aria-label')).toBe(`${PERSON}: Needs a person`);
  });

  it('pull_request: a pull request that is stuck, or was never opened, waits for you', async () => {
    await show('pull_request', VERIFIED);
    const waits = (text = 'Verified', why = 'already in an open pull request') => {
      expect(cards()).toEqual([`1 is ready for review${VERIFIED}: ${why}.Review`]);
      expect(sentence()).toContain('up to 19m for you.');
      expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: ${text}`);
    };
    const lands = () => {
      expect(cards()).toEqual(['Nothing waits for you. The line runs on its own.']);
      expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: Verified, lands on its own`);
    };
    lands();
    update(VERIFIED, { pr: { ...OPEN, checks: { state: 'failure', total: 1, completed: 1, failed: 1 } } });
    waits('CI fails');
    update(VERIFIED, { pr: { ...OPEN, mergeable: 'conflicting' } });
    waits('Conflicts with its base');
    // Verified long ago, as after a switch from Manual or when opening it failed.
    update(VERIFIED, { pr: undefined });
    waits('Verified', 'the project lands work by pull request or merge queue');
    update(VERIFIED, { verification: { ...byTitle(VERIFIED).verification!, finishedAt: Date.now() } });
    lands();
  });

  it('pull_request: stops saying so by itself when no pull request was opened', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      await show('pull_request', VERIFIED);
      update(VERIFIED, { pr: undefined, verification: { ...byTitle(VERIFIED).verification!, finishedAt: Date.now() } });
      expect(row(VERIFIED).getAttribute('aria-label')).toContain('lands on its own');
      act(() => void vi.advanceTimersByTime(3 * MIN));
      expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: Verified`);
      expect(cards()).toEqual([`1 is ready for review${VERIFIED}: the project lands work by pull request or merge queue.Review`]);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('manual: all of it waits for you', async () => {
    await show('manual', VERIFIED, PERSON);
    expect(cards()).toEqual([`2 are ready for review${VERIFIED}: oIDE could not check for conflicts.\n${PERSON}: waiting for a person.Review`]);
    expect(sentence()).toContain('up to 19m for you.');
    expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: Verified`);
  });

  it('merge_main: what the queue holds, or passed over, waits for you until it goes on', async () => {
    await show('merge_main', VERIFIED);
    for (const stuck of [{ holding: 'push_refused' as const }, { queued: [] }]) {
      queue(stuck);
      expect(cards()).toEqual([`1 is ready for review${VERIFIED}: the project lands work by pull request or merge queue.Review`]);
      expect(sentence()).toContain('up to 19m for you.');
      expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: Verified`);
      queue({});
      expect(cards()).toEqual(['Nothing waits for you. The line runs on its own.']);
      expect(row(VERIFIED).getAttribute('aria-label')).toBe(`${VERIFIED}: Verified, lands on its own`);
    }
  });
});

describe('The line: rows', () => {
  it('a row is a button named by its title and status, and a click opens Focus', () => {
    render(<WallScreen />);
    const r = screen.getByRole('button', { name: 'Coupon field: Has a question' });
    expect(r.tagName).toBe('BUTTON');
    fireEvent.click(r);
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: byTitle('Coupon field').id } });
  });

  it('the tooltip shows on hover and on keyboard focus: title, status with its time, what it does now', () => {
    render(<WallScreen />);
    const asking = row('Partition the events table');
    expect(tip(asking).className).toContain('hidden');
    act(() => asking.focus());
    expect(tip(asking).className).not.toContain('hidden');
    expect(tip(asking).textContent).toBe('Partition the events table Needs permission · 13m Wants to run: pnpm db:migrate --env test Click to open in Focus');
    const running = row('Apple Pay button');
    fireEvent.pointerEnter(running);
    expect(tip(running).className).not.toContain('hidden');
    expect(tip(running).textContent).toBe('Apple Pay button Running · 6m Editing WalletButton.tsx Click to open in Focus');
  });

  it('a running row shows the time of its tile: since this run began, and none when that is not known', () => {
    const MIN = 60_000;
    const now = Date.now();
    const base = { ...byTitle('Apple Pay button'), createdAt: now - 24 * 60 * MIN };
    const resumed = { ...base, id: 'resumed', title: 'Resumed', runningSince: now - MIN };
    const older = { ...base, id: 'older', title: 'Older', runningSince: undefined };
    const fixing = { ...byTitle('Pause landing on red main'), id: 'fixing', title: 'Sent back', runningSince: now - 3 * MIN };
    seed([resumed, older, fixing]);
    render(<WallScreen />);
    const time = (title: string) => (act(() => row(title).focus()), /· (\d+\w+) /.exec(tip(row(title)).textContent!)?.[1]);
    expect(time('Resumed')).toBe('1m');
    expect(time('Older')).toBeUndefined();
    expect(tip(row('Older')).textContent).toContain('Older Running Editing');
    expect(time('Sent back')).toBe('3m');
    for (const a of [resumed, older, fixing]) expect(statusDetail(a, now)).toBe(time(a.title));
  });

  it.each([
    ['failed', 'Working', 'failed', 'Gate failed', true],
    ['fixing', 'Working', 'failing', 'Fixing checks', false],
    ['checks-missing', 'Checking', 'unchecked', 'Checks did not run: merge main', true],
    ['checking', 'Checking', 'checks', 'Checking', false],
  ] as const)('gate %s: its row in %s has the mark %s, and says why it waits only when it waits for you', (state, name, mark, text, waits) => {
    const reason = 'Tests still fail after 3 rounds.';
    const base = byTitle('Keep drafts on restart');
    // The newest agent, so by age alone it would come last.
    seed([...sample, { ...structuredClone(base), id: 'gated', title: 'Gated', createdAt: Date.now(), verification: { ...base.verification!, state, reason, fixing: state === 'fixing' ? 'checks' : undefined } }]);
    render(<WallScreen />);
    const r = row('Gated');
    expect(r.querySelector('[data-mark]')?.getAttribute('data-mark')).toBe(mark);
    expect(r.getAttribute('aria-label')).toBe(`Gated: ${text}${waits ? `. ${reason}` : ''}`);
    act(() => r.focus());
    expect(tip(r).textContent!.includes(`${reason} Next step: Review `)).toBe(waits);
    const chip = document.querySelector(`[data-chip=${mark}]`)!;
    expect(chip.getAttribute('aria-label')!.endsWith('you')).toBe(waits);
    // Work oIDE is still on, of the same column: before it, or after.
    const order = titles(name);
    expect(order.indexOf('Gated') < order.indexOf(name === 'Working' ? 'Apple Pay button' : 'Keep drafts on restart')).toBe(name === 'Working' || waits);
    if (name === 'Working') expect(order.indexOf('Gated') < order.indexOf('Pause landing on red main')).toBe(waits);
  });

  it.each([
    ['Round prices in the cart', 'ci', 'CI fails', /^1 CI fails$/],
    ['Rename the sync service', 'conflicts', 'Conflicts with main', /^1 has conflicts$/],
    ['Cache the search index', 'fixing', 'Fixing CI', /^1 being fixed$/],
    ['Protect the release folder', 'person', 'Needs a person', /^1 needs your review$/],
    ['Fix 38 broken links', 'unverified', 'Ready for review, not checked', /^1 not checked$/],
    ['Local-only status fix', 'ready', 'Verified', undefined],
  ] as const)('Finished: %s has the mark %s and says "%s", also in its tooltip', (title, mark, text, chip) => {
    render(<WallScreen />);
    expect(titles('Finished')).toContain(title);
    const r = row(title);
    expect(r.querySelector('[data-mark]')?.getAttribute('data-mark')).toBe(mark);
    expect(r.getAttribute('aria-label')).toBe(`${title}: ${text}`);
    act(() => r.focus());
    expect(tip(r).textContent).toContain(text);
    const river = within(screen.getByTestId('river'));
    if (chip) expect(river.getByRole('button', { name: chip }).dataset.chip).toBe(mark);
    else expect(document.querySelector('[data-chip=ready]')).toBeNull();
  });

  it("a right-click opens the tile's menu", () => {
    render(<WallScreen />);
    fireEvent.contextMenu(row('Apple Pay button'));
    const menu = screen.getByRole('menu', { name: 'Actions for Apple Pay button' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(expect.arrayContaining(['Open in Focus', 'Pause', 'Stop', 'Compact…', 'Copy branch name']));
    expect(trackContextMenuOpened).toHaveBeenCalledExactlyOnceWith('wall_line', 'pointer');
  });

  it('newly spawned agents keep the Line open, light up and take the focus', async () => {
    render(<WallScreen />);
    act(() => useWall.getState().highlight([byTitle('Tag and publish').id]));
    expect(useWall.getState().view).toBe('line');
    expect(row('Tag and publish').dataset.highlighted).toBe('true');
    await waitFor(() => expect(focusedTitle()).toBe('Tag and publish'));
  });

  describe('a new agent that leaves the queue', () => {
    const TITLE = 'Tag and publish';
    /** The titles of the rows scrolled to. */
    const scrolledTo: Array<string | null> = [];
    const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    async function spawned(touch: boolean) {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: touch && q === '(pointer: coarse)', addEventListener: () => undefined, removeEventListener: () => undefined }));
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolledTo.push(this.getAttribute('aria-label')!.split(':')[0]!);
      };
      render(<WallScreen />);
      update(TITLE, { status: 'queued' });
      act(() => useWall.getState().highlight([byTitle(TITLE).id, byTitle('Coupon field').id]));
      await frame();
      expect(scrolledTo.splice(0)).toEqual([TITLE]);
    }
    beforeEach(() => void scrolledTo.splice(0));
    afterEach(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    it('by touch, its row in the next column is scrolled to, and other changes scroll nothing', async () => {
      await spawned(true);
      update(TITLE, { status: 'starting' });
      await frame();
      expect(titles('Working').some((t) => t?.startsWith(TITLE))).toBe(true);
      expect(scrolledTo.splice(0)).toEqual([TITLE]);
      update(TITLE, { status: 'running', activity: ['Read package.json'] });
      update('Coupon field', { status: 'ready-for-review' });
      await frame();
      expect(scrolledTo).toEqual([]);
    });

    it('once the person touches the page, it stays where they are', async () => {
      await spawned(true);
      fireEvent.pointerDown(document.body);
      update(TITLE, { status: 'starting' });
      await frame();
      expect(scrolledTo).toEqual([]);
    });

    it('with a mouse the page does not follow it', async () => {
      await spawned(false);
      update(TITLE, { status: 'starting' });
      await frame();
      expect(scrolledTo).toEqual([]);
    });
  });
});

describe('The line: what a change renders', () => {
  /** About 60 agents, in every state. */
  const sixty = [...sample, ...sample.map((a) => ({ ...a, id: `${a.id}-2`, title: `${a.title} again`, createdAt: a.createdAt + 1 }))].slice(0, 60);
  /** The agents whose rows rendered since the last call. */
  const rendered = () => {
    const ids = vi.mocked(placeOf).mock.calls.map(([a]) => a.title);
    vi.mocked(placeOf).mockClear();
    return [...new Set(ids)];
  };

  it('a change to one of 60 agents renders its row and no other', async () => {
    seed(sixty);
    render(<WallScreen />);
    await act(async () => {});
    expect(rendered()).toHaveLength(60);
    update('Apple Pay button', { activity: ['Edit WalletButton.tsx'] });
    expect(rendered()).toEqual(['Apple Pay button']);
    // It asks: the counts, the river, the cards and its place in the column change with it.
    update('Apple Pay button', { status: 'needs-permission', pendingPermission: { ...byTitle('Order summary panel').pendingPermission!, requestId: 'new' } });
    expect(rendered()).toEqual(['Apple Pay button']);
    // It moves to another column.
    update('Apple Pay button', { status: 'ready-for-review', pendingPermission: undefined });
    expect(rendered()).toEqual(['Apple Pay button']);
  });

  it('a transcript line, and moving the selection, render no other rows', async () => {
    seed(sixty);
    render(<WallScreen />);
    await act(async () => {});
    rendered();
    act(() => useAgents.getState().applyBatch([{ agentId: byTitle('Apple Pay button').id, seq: 1, ts: 1, type: 'text', text: 'Hi' } as never]));
    expect(rendered()).toEqual([]);
    act(() => row('Apple Pay button').focus());
    expect(rendered()).toEqual(['Apple Pay button']);
  });
});

describe('The line: keys', () => {
  it('J and K walk the columns left to right and wrap', () => {
    render(<WallScreen />);
    const order = lineOrder(sample).map((a) => a.title);
    const walked = order.map(() => (press('j'), focusedTitle()));
    expect(walked).toEqual(order);
    press('j');
    expect(focusedTitle()).toBe(order[0]);
    press('k');
    expect(focusedTitle()).toBe(order.at(-1));
  });

  it('N goes to the next agent that needs you, past the ones that do not', async () => {
    render(<WallScreen />);
    const needs = lineOrder(sample).filter(isNeedsYou).map((a) => a.title);
    expect(needs.length).toBeGreaterThan(4);
    for (const title of [...needs, needs[0]]) {
      press('n');
      await waitFor(() => expect(focusedTitle()).toBe(title));
    }
  });

  it('/ goes to the search box, Enter there to the first match, Esc clears the selection', () => {
    render(<WallScreen />);
    press('/');
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search agents' }));
    search('Order');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(focusedTitle()).toBe('Order summary panel');
    press('Escape');
    expect(useWall.getState().focusedId).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("Y and D answer the focused row's own request with its exact id", () => {
    render(<WallScreen />);
    press('y');
    expect(answers()).toEqual([]);
    act(() => row('Coupon field').focus());
    press('y');
    expect(answers()).toEqual([]);
    act(() => row('Order summary panel').focus());
    press('y');
    act(() => row('Address autocomplete').focus());
    press('d');
    expect(answers()).toMatchObject([
      { agentId: byTitle('Order summary panel').id, answer: { requestId: 'perm-Order summary panel', behavior: 'allow' } },
      { agentId: byTitle('Address autocomplete').id, answer: { requestId: 'perm-Address autocomplete', behavior: 'deny' } },
    ]);
  });

  it.each(['mcp__oide__agents_start', 'ExitPlanMode', 'AskUserQuestion'])('Y does not answer %s, which must be read in full; D still does', (toolName) => {
    const request: PermissionRequest = { ...byTitle('Order summary panel').pendingPermission!, toolName, input: {} };
    update('Order summary panel', { pendingPermission: request });
    render(<WallScreen />);
    act(() => row('Order summary panel').focus());
    press('y');
    expect(answers()).toEqual([]);
    press('d');
    expect(answers()).toHaveLength(1);
  });

  it('Y does not answer a focused row that a search has hidden', () => {
    render(<WallScreen />);
    act(() => row('Order summary panel').focus());
    search('Coupon');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    press('y');
    expect(answers()).toEqual([]);
  });
});

describe('The line: Y on a request the tooltip cuts off', () => {
  const TITLE = 'Order summary panel';
  const LONG = `${'pnpm test && '.repeat(40)}rm -rf ./tmp`;
  const ask = (requestId: string, command = LONG) => update(TITLE, { pendingPermission: { ...byTitle(TITLE).pendingPermission!, requestId, input: { command } } });
  const dialog = () => screen.queryByRole('dialog', { name: TITLE });
  const whole = () => within(dialog()!).getByRole('region', { name: 'All of what it asks for' });
  const answered = (requestId: string, behavior: string) => [{ agentId: byTitle(TITLE).id, answer: { requestId, behavior } }];

  beforeEach(() => {
    // jsdom has no layout: text longer than about four lines of a tooltip overflows.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return (this.textContent?.length ?? 0) > 160 ? 300 : 0;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('the first Y shows all of it in a dialog, a held Y does nothing more, and the next Y allows', async () => {
    render(<WallScreen />);
    ask('perm-long');
    act(() => row(TITLE).focus());
    press('y');
    expect(whole().textContent).toBe(LONG);
    await waitFor(() => expect(document.activeElement).toBe(whole()));
    act(() => void fireEvent.keyDown(document.activeElement!, { key: 'y', repeat: true }));
    expect(answers()).toEqual([]);
    await act(async () => press('y'));
    expect(answers()).toMatchObject(answered('perm-long', 'allow'));
    expect(dialog()).toBeNull();
    expect(focusedTitle()).toBe(TITLE);
  });

  it('D denies at once, and Deny is in the dialog too', async () => {
    render(<WallScreen />);
    ask('perm-long');
    act(() => row(TITLE).focus());
    await act(async () => press('d'));
    expect(answers()).toMatchObject(answered('perm-long', 'deny'));
    invoke.mockClear();
    press('y');
    await act(async () => void fireEvent.click(within(dialog()!).getByRole('button', { name: /^Deny/ })));
    expect(answers()).toMatchObject(answered('perm-long', 'deny'));
  });

  it('a new request closes the dialog and starts unseen', () => {
    render(<WallScreen />);
    ask('perm-long');
    act(() => row(TITLE).focus());
    press('y');
    ask('perm-next', `${LONG} --force`);
    expect(dialog()).toBeNull();
    act(() => row(TITLE).focus());
    press('y');
    expect(whole().textContent).toBe(`${LONG} --force`);
    expect(answers()).toEqual([]);
  });

  it('a short request whose tooltip is closed is shown first too', () => {
    render(<WallScreen />);
    act(() => row(TITLE).focus());
    // Any scroll closes the tooltip; the row stays selected.
    act(() => void fireEvent.scroll(window));
    press('y');
    expect(answers()).toEqual([]);
    expect(dialog()).toBeTruthy();
  });
});

describe('The line: notices and empty states', () => {
  it('shows both banners, and a banner’s agent button goes to its row', async () => {
    seed(lineAgents(true));
    // The Tiles chip that hides the banners there does not hide them here.
    useWall.setState({ filter: 'running' });
    render(<WallScreen />);
    const alarm = screen.getByTestId('line-alarm');
    expect(screen.getByTestId('checks-list-held')).toBeTruthy();
    fireEvent.click(within(alarm).getByRole('button', { name: 'Error states' }));
    await waitFor(() => expect(document.activeElement).toBe(row('Error states')));
  });

  it('shows the load error with Retry, never an empty line', () => {
    seed([]);
    useAgents.setState({ loadError: 'The bridge is gone' });
    render(<WallScreen />);
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load your agents from oIDE.");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('No agents yet')).toBeNull();
  });

  it('no agents, and no projects', () => {
    seed([]);
    const { unmount } = render(<WallScreen />);
    expect(screen.getByText('No agents yet')).toBeTruthy();
    unmount();
    useProjects.setState({ list: [], loaded: true });
    render(<WallScreen />);
    expect(screen.getByText('Start a project')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Spawn agent' })).toBeNull();
    expect(within(screen.getByRole('complementary', { name: 'Projects' })).getByRole('button', { name: 'New project' })).toBeTruthy();
  });
});

describe('The line by touch and on a phone', () => {
  /** A device for which only this media query holds, as `matchMedia` tells it. */
  const device = (query: string) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.split(', ').includes(query), addEventListener: () => undefined, removeEventListener: () => undefined }));
  const title = (name: string) => new RegExp(`^${name}: `);
  const text = (name: string) => row(name).textContent;
  afterEach(() => vi.unstubAllGlobals());

  it.each([['(pointer: coarse)'], ['(width < 480px)']])('%s: the row says what it waits for and since when, without its tooltip', (query) => {
    device(query);
    render(<WallScreen />);
    expect(text('Partition the events table')).toBe('Partition the events tableNeeds permission · 13mWants to run: pnpm db:migrate --env test');
    expect(text('Coupon field')).toBe('Coupon fieldHas a questionShow it open or folded?');
    expect(text('Idempotency keys')).toContain('The process exited');
    expect(text('Rewrite the slow report')).toContain('Waits for the plan limit · resets ');
    expect(text('Update the pool settings')).toContain('The checks still fail after 3 rounds: Tests.');
    expect(text('Focus ring on lanes')).toContain("The project's checks did not run, so this work is not Verified.");
    // Work that goes on: its status and time, not its latest activity.
    expect(text('Apple Pay button')).toBe('Apple Pay buttonRunning · 6m');
  });

  it('a landed row says when it merged', async () => {
    device('(pointer: coarse)');
    // Merged just now: the sample's times can be yesterday's early in the day.
    past = { landed: lineLanded().slice(0, 2).map((a) => ({ ...a, archived: { ...a.archived!, at: Date.now() } })) };
    render(<WallScreen />);
    const landed = await within(column('Landed today')).findAllByRole('button');
    expect(landed).toHaveLength(2);
    for (const r of landed) expect(r.textContent).toMatch(/Merged · .+ ago$/);
  });

  it('the visible "…" opens the entries of the right-click menu and does not open the agent', () => {
    device('(pointer: coarse)');
    render(<WallScreen />);
    const entries = () => within(screen.getByRole('menu', { name: 'Actions for Apple Pay button' })).getAllByRole('menuitem').map((i) => i.textContent);
    fireEvent.contextMenu(row('Apple Pay button'));
    const rightClick = entries();
    press('Escape');
    const more = within(column('Working')).getByRole('button', { name: 'Actions for Apple Pay button' });
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(entries()).toEqual(rightClick);
    expect(rightClick).toContain('Stop');
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(trackContextMenuOpened).toHaveBeenLastCalledWith('wall_line', 'touch');
  });

  describe('checks nobody accepted', () => {
    const calls = () => invoke.mock.calls.filter(([c]) => c === 'checks.accept');
    const show = (command: string) => {
      device(PHONE_QUERY);
      seed(lineAgents(true));
      checks = { checks: [{ id: 'tests', name: 'Tests', command, timeoutSec: 900 }], hash: 'h1', accepted: false, trusted: true, acceptedBefore: false };
      render(<WallScreen />);
      return within(screen.getByTestId('checks-list-held'));
    };

    it('on a phone the banner has no commands, and Accept asks main, which lists them', async () => {
      const banner = show('pnpm test');
      fireEvent.click(await banner.findByRole('button', { name: 'Accept' }));
      expect(banner.queryByText('pnpm test')).toBeNull();
      await waitFor(() => expect(calls()).toEqual([['checks.accept', { projectId: expect.any(String), hash: 'h1' }]]));
    });

    it('a command main would cut in its question is shown in full first', async () => {
      const long = `node -e "${'x'.repeat(400)}"`;
      const banner = show(long);
      fireEvent.click(await banner.findByRole('button', { name: 'Read commands' }));
      expect(banner.getByText(long)).toBeTruthy();
      expect(calls()).toEqual([]);
      fireEvent.click(banner.getByRole('button', { name: 'Accept' }));
      await waitFor(() => expect(calls()).toHaveLength(1));
    });
  });

  it('with a mouse in a wider window a row is its title alone, and has no "…"', () => {
    device(PHONE_QUERY);
    render(<WallScreen />);
    expect(text('Partition the events table')).toBe('Partition the events table');
    expect(within(column('Working')).queryByRole('button', { name: /^Actions for/ })).toBeNull();
    expect(within(column('Working')).getAllByRole('button', { name: title('Coupon field') })).toHaveLength(1);
  });
});
