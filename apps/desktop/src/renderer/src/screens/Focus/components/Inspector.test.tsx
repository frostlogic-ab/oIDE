// @vitest-environment jsdom
/** The inspector's Details tab: the plan, the changes, where the work came from, and the artifacts in use. */
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, CliInfo, type FileDiff, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { artifacts, projects, settings } from '../../../lib/mock/fixtures';
import { useCodex } from '../../../stores/codex';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { Inspector, type InspectorTab } from './Inspector';

const board = { ...artifacts[0]!, id: 'art-backlog', kind: 'board' as const, title: 'Product Backlog' };
let boards: unknown;
let files: Array<Partial<FileDiff>>;
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  switch (command) {
    case 'artifacts.list':
      if ((input as { kind?: string }).kind !== 'board') return [];
      if (boards instanceof Error) throw boards;
      return boards;
    case 'git.diff':
      return files;
    case 'extensions.installed':
    case 'extensions.enabledFor':
      return [];
    default:
      return { ok: true };
  }
});

const summary = (over: Record<string, unknown> = {}): AgentSummary =>
  AgentSummary.parse({
    id: 'a1',
    projectId: 'oide',
    title: 'Show a retry count',
    status: 'running',
    mode: 'auto',
    model: 'claude-opus-5-6',
    branch: 'oide/retry-count',
    worktreePath: '/w/retry-count',
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });

const CARD = { boardId: 'art-backlog', cardId: 'c_7', cardTitle: 'Show a retry count' };

function Host({ agent }: { agent: AgentSummary }) {
  const [tab, setTab] = useState<InspectorTab>('plan');
  return <Inspector agent={agent} events={[]} subEvents={new Map()} tab={tab} onTab={setTab} now={0} stopRequested={new Set()} onOpenSubagent={() => {}} onStopSubagent={() => {}} />;
}

/** Renders the Details tab and waits until its lists have answered. */
async function open(over: Record<string, unknown> = {}) {
  render(<Host agent={summary(over)} />);
  await screen.findByText(/has not used any artifacts/);
}
const section = (name: string) => screen.getByRole('region', { name });
/** The Details rows as "label: value", in order. */
const rows = () => within(section('Details')).getAllByRole('term').map((dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`);

beforeEach(() => {
  boards = [board];
  files = [];
  invoke.mockClear();
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useCodex.setState({ info: null });
  useRouter.setState({ route: { screen: 'focus', params: { agentId: 'a1' } }, back: [], forward: [] });
});
afterEach(cleanup);

describe('Inspector › Details', () => {
  it('is the first tab, with its sections in order and the other tabs kept', async () => {
    await open();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Details', 'Subagents', 'Changes', 'Artifacts', 'Terminal']);
    expect(screen.getByRole('tab', { name: 'Details' }).id).toBe('focus-insp-tab-plan');
    expect(within(screen.getByRole('tabpanel')).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Plan', 'Changes', 'Details', 'Artifacts in use']);
  });

  it('an agent from a card: the Board row names the board and opens the card', async () => {
    await open({ autopilot: CARD, contextUsed: 70_000, contextWindow: 200_000 });
    const link = await screen.findByRole('button', { name: 'Product Backlog' });
    const project = projects.find((p) => p.id === 'oide')!.name;
    expect(rows()).toEqual(['Board: Product Backlog', `Project: ${project}`, 'Branch: oide/retry-count', 'Runs on: Claude Code · Opus', 'Context: 35% full']);
    fireEvent.click(link);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-backlog', open: true, cardId: 'c_7' } });
  });

  it('a board whose title cannot be read still opens the card; a deleted board is no link', async () => {
    boards = new Error('offline');
    await open({ autopilot: CARD });
    fireEvent.click(screen.getByRole('button', { name: 'Open the card' }));
    expect(useRouter.getState().route.params).toMatchObject({ artifactId: 'art-backlog', cardId: 'c_7' });
    cleanup();
    boards = [];
    await open({ autopilot: CARD });
    await waitFor(() => expect(rows()[0]).toBe('Board: Deleted'));
    expect(within(section('Details')).queryByRole('button')).toBeNull();
  });

  it('the Board link names the card it opens, and says only "Open the card" when its title is not known', async () => {
    await open({ autopilot: CARD });
    expect((await screen.findByRole('button', { name: 'Product Backlog' })).title).toBe('Open the card "Show a retry count"');
    cleanup();
    await open({ autopilot: { boardId: CARD.boardId, cardId: CARD.cardId } });
    expect((await screen.findByRole('button', { name: 'Product Backlog' })).title).toBe('Open the card');
  });

  it('an agent without a card has no Board row, and asks for no boards', async () => {
    await open();
    expect(rows().map((r) => r.split(':')[0])).toEqual(['Project', 'Branch', 'Runs on']);
    expect(invoke.mock.calls.some(([c, i]) => c === 'artifacts.list' && (i as { kind?: string }).kind === 'board')).toBe(false);
  });

  it('names the other CLIs and their models', async () => {
    useCodex.setState({ info: CliInfo.parse({ provider: 'codex', found: true, models: [{ id: 'gpt-x', label: 'GPT X' }] }) });
    await open({ provider: 'codex', model: 'gpt-x' });
    expect(rows()).toContain('Runs on: Codex · GPT X');
    cleanup();
    await open({ provider: 'antigravity', model: 'default' });
    expect(rows()).toContain('Runs on: Antigravity · default model');
  });

  it('leaves Context out until the CLI reported it', async () => {
    await open({ contextUsed: 0 });
    expect(screen.queryByText('Context')).toBeNull();
    expect(section('Details').textContent).not.toContain('%');
  });

  it('shows the to-do list with done and current marks', async () => {
    await open({
      todos: [
        { content: 'Read the code', status: 'completed' },
        { content: 'Make the change', status: 'in_progress', activeForm: 'Making the change' },
        { content: 'Run the tests', status: 'pending' },
      ],
    });
    const items = within(screen.getByRole('list', { name: 'Plan' })).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['Read the code(done)', 'Make the change(in progress)', 'Run the tests(to do)']);
    expect(items.map((li) => li.getAttribute('aria-current'))).toEqual([null, 'step', null]);
    expect(items.map((li) => li.querySelector('svg') !== null)).toEqual([true, false, false]);
    expect(screen.queryByText('No plan yet.')).toBeNull();
  });

  it('shows the plan from plan mode, open to comments, without a to-do list', async () => {
    await open({ planText: '## Steps\n\nCount the retries.' });
    expect(within(section('Plan')).getByText('Count the retries.')).toBeTruthy();
    expect(within(section('Plan')).getByText('Select text in the plan to comment on it.')).toBeTruthy();
    expect(screen.queryByText('No plan yet.')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Plan' })).toBeNull();
  });

  it('no plan: one quiet line and no made-up steps', async () => {
    await open();
    expect(section('Plan').textContent).toBe('PlanNo plan yet.');
    expect(within(section('Plan')).queryAllByRole('listitem')).toEqual([]);
  });

  it('sums up the changes, lists the files, and Open Changes opens the Changes tab', async () => {
    files = [{ path: 'src/retry.ts', status: 'modified', additions: 76, deletions: 20 }];
    await open({ diff: { files: 4, additions: 76, deletions: 20 } });
    expect(within(section('Changes')).getByText('4 files').parentElement!.textContent).toBe('4 files +76 −20');
    expect(await within(section('Changes')).findByRole('button', { name: /src\/retry\.ts/ })).toBeTruthy();
    fireEvent.click(within(section('Changes')).getByRole('button', { name: 'Open Changes' }));
    expect(screen.getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').id).toBe('focus-insp-panel-changes');
  });

  it('says "1 file" for one', async () => {
    await open({ diff: { files: 1, additions: 2, deletions: 0 } });
    expect(screen.getByText('1 file')).toBeTruthy();
  });

  it.each([undefined, { files: 0, additions: 0, deletions: 0 }])('no changes: one line, no numbers and no button (%o)', async (diff) => {
    await open({ diff });
    expect(await within(section('Changes')).findByText('No changes in this worktree yet.')).toBeTruthy();
    expect(within(section('Changes')).queryByRole('button')).toBeNull();
    expect(section('Changes').textContent).not.toContain('+0');
  });

  it('fills a phone, with buttons and file rows for a finger', async () => {
    files = [{ path: 'src/retry.ts', status: 'modified', additions: 2, deletions: 1 }];
    await open({ diff: { files: 1, additions: 2, deletions: 1 } });
    expect(screen.getByRole('complementary', { name: 'Inspector' }).className).toContain('phone:w-full!');
    const all = await screen.findByRole('button', { name: 'Open Changes' });
    expect(all.className).toContain('touch:h-11');
    fireEvent.click(all);
    expect((await screen.findByTitle('Open src/retry.ts in Review')).className).toContain('touch:min-h-11');
  });
});
