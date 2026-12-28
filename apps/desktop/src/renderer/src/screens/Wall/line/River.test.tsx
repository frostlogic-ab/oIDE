// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_QUERY } from '@oide/ui';
import { validateTelemetryEvent, type AgentSummary, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { keymap } from '../../../lib/keymap';
import { lineMarkOf, lineParts, type LineMark } from '../../../lib/line';
import { projects, settings } from '../../../lib/mock/fixtures';
import { lineAgents, lineLanded } from '../../../lib/mock/wall';
import { trackLineChipPinned } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useScope } from '../../../stores/scope';
import { useSettings } from '../../../stores/settings';
import WallScreen from '../index';
import { useWall } from '../wallState';

/**
 * The clock of this file: a local noon, so all the sample's landed work (up to 3 hours old) falls on today. Only `Date` is
 * fake, so `waitFor` still runs. Hoisted, because the sample takes its times when it is imported.
 */
const NOON = vi.hoisted(() => {
  const noon = new Date(2026, 11, 27, 12).getTime();
  vi.setSystemTime(noon);
  return noon;
});

vi.mock('../../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../../lib/telemetry')>()), trackLineChipPinned: vi.fn() }));

/** What merged today; undefined: the read fails. */
let landed: AgentSummary[] | undefined;
const invoke = vi.fn(async (command: string): Promise<unknown> => {
  if (command === 'agents.listArchived' && landed) return { items: landed, total: landed.length };
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const sample = lineAgents();
const titlesOf = (mark: LineMark) => new Set(sample.filter((a) => lineMarkOf(a)?.mark === mark).map((a) => a.title));
const seed = (agents: AgentSummary[]) =>
  useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, structuredClone(a)])), order: agents.map((a) => a.id), events: {}, loaded: true, loadError: null, loading: false });
/** Every agent with this mark goes back to work. */
const moveOn = (mark: LineMark) =>
  act(() => {
    for (const a of Object.values(useAgents.getState().byId)) if (lineMarkOf(a)?.mark === mark) useAgents.getState().applySummary({ ...a, status: 'running', pendingPermission: undefined });
  });

const renderLine = async () => {
  render(<WallScreen />);
  await act(async () => {});
};
const river = () => screen.getByTestId('river');
const picture = () => within(river()).getByRole('img');
const chips = () => within(river()).queryAllByRole('button');
const chip = (name: RegExp) => within(river()).getByRole('button', { name });
const light = (value: 'lit' | 'dimmed') => new Set([...document.querySelectorAll(`[data-light=${value}]`)].map((r) => r.textContent));
const rows = () => [...document.querySelectorAll('section[data-step] li button')];
const escape = () => act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }));

let detach: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(NOON);
  landed = lineLanded();
  seed(sample);
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useScope.setState({ scope: 'all' });
  useWall.setState({ view: 'line', lastLive: 'line', filter: 'all', query: '', searchFocusPending: false, focusedId: null, highlighted: {}, pointed: null, pinned: null, compactFor: null });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});

describe('River: the picture', () => {
  it('its name reads every count, and the same counts sit on it', async () => {
    await renderLine();
    const n = (step: string) => sample.filter((a) => lineMarkOf(a)?.step === step).length;
    expect(picture().getAttribute('aria-label')).toBe(
      `Agents in each step: Queued ${n('queued')}, Working ${n('working')}, Checking ${n('checking')}, Finished ${n('ready')}, Landed today ${lineLanded().length}`,
    );
    for (const step of ['queued', 'working', 'checking', 'ready'] as const) expect(within(river()).getByTestId(`count-${step}`).textContent).toBe(String(n(step)));
  });

  it('claims nothing about what landed until that is known', async () => {
    landed = undefined;
    await renderLine();
    expect(picture().getAttribute('aria-label')).not.toContain('Landed');
    expect(within(river()).getByTestId('count-landed').textContent).toBe('');
  });

  it('only eases its shape when motion is welcome', async () => {
    await renderLine();
    const paths = [...picture().querySelectorAll(':scope > path')];
    expect(paths).toHaveLength(4);
    for (const p of paths) expect([...p.classList].filter((c) => c.includes('transition'))).toEqual(['motion-safe:transition-[d]']);
  });
});

describe('River: status chips', () => {
  it('one per status that has agents; a count of 0 has no chip', async () => {
    seed(sample.filter((a) => !['stopped', 'review'].includes(lineMarkOf(a)?.mark ?? '')));
    await renderLine();
    expect(chips().map((c) => c.dataset.chip)).toEqual(['running', 'failing', 'failed', 'vault', 'permission', 'question', 'limit', 'ended', 'unchecked', 'checks', 'ci', 'conflicts', 'fixing', 'person', 'unverified']);
    for (const c of chips()) expect(c.getAttribute('aria-label')).toMatch(/^[1-9]/);
  });

  it('hover lights up its agents and dims every other row, landed ones too', async () => {
    await renderLine();
    expect(light('lit').size + light('dimmed').size).toBe(0);
    fireEvent.pointerEnter(chip(/need permission/));
    expect(light('lit')).toEqual(titlesOf('permission'));
    expect(document.querySelectorAll('[data-light=dimmed]')).toHaveLength(rows().length - titlesOf('permission').size);
    expect(light('dimmed')).toContain('Fix the tray icon on Linux');
    fireEvent.pointerLeave(chip(/need permission/));
    expect(light('lit').size + light('dimmed').size).toBe(0);
  });

  it('keyboard focus lights up the same rows, until it leaves', async () => {
    await renderLine();
    act(() => chip(/in review/).focus());
    expect(light('lit')).toEqual(titlesOf('review'));
    act(() => chip(/in review/).blur());
    expect(light('lit').size).toBe(0);
  });

  it('a click pins it and a second click unpins it; pointing at another chip wins meanwhile', async () => {
    await renderLine();
    const failing = chip(/failing checks/);
    expect(failing.getAttribute('aria-pressed')).toBe('false');
    fireEvent.pointerEnter(failing);
    fireEvent.click(failing);
    fireEvent.pointerLeave(failing);
    expect(failing.getAttribute('aria-pressed')).toBe('true');
    expect(light('lit')).toEqual(titlesOf('failing'));
    fireEvent.pointerEnter(chip(/question/));
    expect(light('lit')).toEqual(titlesOf('question'));
    fireEvent.pointerLeave(chip(/question/));
    expect(light('lit')).toEqual(titlesOf('failing'));
    fireEvent.click(failing);
    expect(failing.getAttribute('aria-pressed')).toBe('false');
    expect(light('lit').size).toBe(0);
    expect(trackLineChipPinned).toHaveBeenCalledExactlyOnceWith('failing');
  });

  it('Esc unpins first, and only then clears the selected row', async () => {
    await renderLine();
    fireEvent.click(chip(/failing checks/));
    const row = screen.getByRole('button', { name: /^Coupon field: / });
    act(() => row.focus());
    escape();
    expect(chip(/failing checks/).getAttribute('aria-pressed')).toBe('false');
    expect(light('dimmed').size).toBe(0);
    expect(document.activeElement).toBe(row);
    escape();
    expect(useWall.getState().focusedId).toBeNull();
  });

  it('the pin goes away with its last agent, and does not come back', async () => {
    await renderLine();
    fireEvent.click(chip(/question/));
    expect(light('lit')).toEqual(titlesOf('question'));
    moveOn('question');
    expect(within(river()).queryByRole('button', { name: /question/ })).toBeNull();
    expect(useWall.getState().pinned).toBeNull();
    expect(light('dimmed').size).toBe(0);
  });

  it('a chip that goes away under the pointer leaves no row dimmed', async () => {
    await renderLine();
    fireEvent.pointerEnter(chip(/stopped/));
    expect(light('dimmed').size).toBeGreaterThan(0);
    moveOn('stopped');
    expect(light('dimmed').size).toBe(0);
  });

  it('a dimmed row still takes the focus and a click', async () => {
    await renderLine();
    fireEvent.click(chip(/failing checks/));
    const row = screen.getByRole<HTMLButtonElement>('button', { name: /^Coupon field: / });
    expect(row.dataset.light).toBe('dimmed');
    act(() => row.focus());
    expect(document.activeElement).toBe(row);
    expect(row.className).not.toContain('pointer-events-none');
    fireEvent.click(row);
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus' });
  });

  it('a group of agents lights up by id too (the answer cards)', async () => {
    await renderLine();
    const [a, b] = sample;
    const group = [a!.id, b!.id];
    act(() => useWall.getState().point(group));
    expect(light('lit')).toEqual(new Set([a!.title, b!.title]));
    act(() => useWall.getState().unpoint(group));
    expect(light('lit').size).toBe(0);
  });

  it('every chip is a value of the telemetry event, and nothing else is', () => {
    const marks = (['working', 'checking', 'ready'] as const).flatMap((step) => lineParts(step).map((p) => p.mark));
    for (const mark of marks) expect(validateTelemetryEvent('wall_line_chip_pinned', { chip: mark }, 'renderer')).toEqual({ name: 'wall_line_chip_pinned', props: { chip: mark } });
    expect(validateTelemetryEvent('wall_line_chip_pinned', { chip: 'Coupon field' }, 'renderer')).toBeNull();
  });
});

describe('River: the chips by touch and on a phone', () => {
  /** A device for which only this media query holds, as `matchMedia` tells it. */
  const device = (query: string) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.split(', ').includes(query), addEventListener: () => undefined, removeEventListener: () => undefined }));
  const row = () => screen.getByTestId('river-chips');
  afterEach(() => vi.unstubAllGlobals());

  it.each([['(pointer: coarse)'], ['(width < 480px)']])('%s: every status has its chip in a row under the river, in full words, running and checking too', async (query) => {
    device(query);
    await renderLine();
    expect(chips()).toHaveLength(0);
    const shown = within(row()).getAllByRole('button');
    const expected = (['working', 'checking', 'ready'] as const).flatMap((step) => lineParts(step).filter((p) => titlesOf(p.mark).size > 0).map((p) => ({ mark: p.mark, name: `${titlesOf(p.mark).size} ${p.label(titlesOf(p.mark).size)}` })));
    expect(shown.map((c) => ({ mark: c.dataset.chip, name: c.getAttribute('aria-label') }))).toEqual(expected);
    for (const c of shown) {
      expect(c.textContent!.replace(/^\d+/, '$& ')).toBe(c.getAttribute('aria-label'));
      expect(c.className).not.toMatch(/(^|[:\s])hidden/);
    }
    expect(expected.map((e) => e.mark)).toEqual(expect.arrayContaining(['running', 'checks', 'review']));
  });

  it('a tap pins it there, and the next one unpins it', async () => {
    device('(pointer: coarse)');
    await renderLine();
    const running = within(row()).getByRole('button', { name: /running/ });
    fireEvent.click(running);
    expect(running.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('[data-light=lit]')).toHaveLength(titlesOf('running').size);
    fireEvent.click(running);
    expect(document.querySelectorAll('[data-light=lit]')).toHaveLength(0);
  });

  it('there is no such row with a mouse in a wider window, nor without a chip', async () => {
    device(PHONE_QUERY);
    await renderLine();
    expect(screen.queryByTestId('river-chips')).toBeNull();
    expect(chips().length).toBeGreaterThan(0);
    cleanup();
    device('(pointer: coarse)');
    seed(sample.filter((a) => lineMarkOf(a)?.mark === 'queued'));
    await renderLine();
    expect(screen.queryByTestId('river-chips')).toBeNull();
  });
});
