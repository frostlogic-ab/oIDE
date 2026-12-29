// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, applyBoardOps, type AutopilotBoardStatus, ArtifactMeta, cardContentHash, cardImagePath, CliInfo, defaultBoard, parseBoard, serializeBoard, Settings, TIP_IDS, type BoardOp, type CommandOutput, type KanbanBoard, type OideBridge, type TipId } from '@oide/protocol';
import { PHONE_QUERY, TOUCH_QUERY, TURNED_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../../lib/bridge';
import { settings as fxSettings } from '../../../lib/mock/fixtures';
import { useSettings } from '../../../stores/settings';
import { resetTips } from '../../../stores/tips';
import { useAgents } from '../../../stores/agents';
import { useUi } from '../../../stores/ui';
import { useAutopilot } from '../../../stores/autopilot';
import { useAccounts } from '../../../stores/accounts';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { SIGN_IN_GROUP, useTerminals } from '../../../stores/terminals';
import { BoardViewer } from './BoardViewer';
import { BoardView } from './BoardView';
import { useArtifactFeedback } from '../feedbackStore';
import { APPROVAL_TIPS, BLOCKED_TIP, NEEDS_YOU_CHIP_TIP, NEXT_CHIP_HELD_TIP, NEXT_CHIP_TIP, TRIAGING_CHIP_TIP } from '../../../lib/badgeTips';
import { autopilotLine, nothingEligibleText } from './AutopilotBar';
import { useReadinessPanel } from './ReadinessPanel';
import SettingsScreen from '../../Settings';
import { useSetupListHidden } from '../../Settings/ProjectSetupList';
import { formatResetTime } from '../../../lib/format';
import { keymap } from '../../../lib/keymap';
import { COLLAPSED_COLUMNS_KEY, readCollapsedColumns, useCollapsedColumns } from './collapsedColumns';

type Detail = CommandOutput<'artifacts.get'>;
/**
 * The fixtures' "now", stamped afresh before each test: stamped once at load, a test that runs more than 30 s
 * into the file (a slow machine, other files in parallel) reads "last change … 1m ago" instead of "just now".
 */
let now = Date.now();

let board: KanbanBoard;
let version: number;
const calls: BoardOp[][] = [];
let refuse: string | null = null;
/** Main's approvals (ADR 0037), as `artifacts.boardApprovals` returns them. */
let approvals: Record<string, { at: number; state: 'approved' | 'changed'; approvedVersion?: number; approvedHash?: string; triage?: { at: number; verdict?: 'ready' | 'needs_person'; note?: string; approvedVersion: number } }>;
/** Earlier versions of the board main keeps (`artifacts.readVersion`): What triage changed reads the approved one. */
let history: Record<number, KanbanBoard>;
const approveCalls: unknown[] = [];
/** Main's flow line for the board (`usage.boardFlow`). */
let boardFlow: { shipped: number; medianLeadMs?: number; leadFrom?: 'approval' | 'start' | 'mixed' };
/** Main's Autopilot state for this board (ADR 0039), as `autopilot.status` returns it. */
let autopilot: { enabled: boolean; next?: string; holding?: string; eligible: number; waiting: number; unapproved: number; running: number; startsToday: number; title?: string; longWait?: AutopilotBoardStatus['longWait']; untriaged?: number; needsPerson?: number; triageAgentId?: string; triageProblem?: 'busy' | 'error' | 'no_verdict' };
const autopilotCalls: unknown[] = [];
/** Main refuses the next Resume. */
let resumeFails = false;
const seenCalls: Array<Record<string, string>> = [];
/** Images sent with `artifacts.boardApply` (kanban-boards.md › Images). */
const imageCalls: unknown[] = [];
/** Main's issue sync of this board (kanban-boards.md › Sources), as `issues.status` returns it; null: not answered. */
let issueStatus: CommandOutput<'issues.status'> | null;
const issueCalls: Array<[string, unknown]> = [];
/** The board project's checks (`checks.forProject`); null: not answered. */
let checksInfo: CommandOutput<'checks.forProject'> | null;
const acceptCalls: unknown[] = [];
/** Why main does not accept the checks (its error); undefined: it does. */
let acceptRefusal: string | undefined;
/** What main says the next apply closed while a linked agent is live (`closed` in the boardApply answer). */
let closedNext: CommandOutput<'artifacts.boardApply'>['closed'] | undefined;
const stopCalls: unknown[] = [];
/** Patches sent with `settings.update`. */
const settingsPatches: unknown[] = [];
/** rtifacts.planBoard calls (Plan with an agent…). */
const planCalls: unknown[] = [];
/** artifacts.triageProposed calls (Start triage under the plan column). */
const triageCalls: unknown[] = [];
/** What main refuses the next triageProposed with (an IPC error message), or null to start it. */
let triageRefusal: string | null = null;
/** artifacts.startResearch calls (Research with an agent…). */
const researchCalls: unknown[] = [];
/** The artifacts main lists (`artifacts.list`): the designs a card may link (kanban-boards.md › Designs). */
let artifactList: ArtifactMeta[];
const designMeta = (id: string, title: string, extra: Partial<ArtifactMeta> = {}) =>
  ArtifactMeta.parse({ id, slug: id, title, kind: 'design', projectId: 'oide', location: 'app-data', version: 2, entry: 'index.html', createdAt: now, updatedAt: now, ...extra });

const meta = () => ArtifactMeta.parse({ id: 'art-b', slug: 'backlog', title: 'Product Backlog', kind: 'board', projectId: 'oide', location: 'repo', version, entry: 'board.json', createdAt: now, updatedAt: now });
const detailNow = (): Detail => ({ meta: meta(), content: serializeBoard(board), uses: [], versions: [{ version, ts: now, author: 'user' }] });

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'artifacts.boardApply') {
    const { ops, seen, images } = input as { ops: BoardOp[]; seen?: Record<string, string>; images?: unknown[] };
    calls.push(ops);
    if (seen) seenCalls.push(seen);
    if (images) imageCalls.push(images);
    if (refuse) throw new Error(`[invalid_input] ${refuse}`);
    const out = applyBoardOps(board, ops, { author: 'user' });
    board = out.board;
    version++;
    const queue = board.roles?.queue;
    const approved = out.moves.filter((m) => m.to === queue).map((m) => m.cardId);
    for (const id of approved) approvals[id] = { at: now, state: 'approved' };
    for (const m of out.moves) if (m.from === queue && !approved.includes(m.cardId)) delete approvals[m.cardId];
    const closed = closedNext;
    closedNext = undefined;
    return { meta: meta(), board, results: out.results, ...(approved.length ? { approved } : {}), ...(closed ? { closed } : {}) };
  }
  if (command === 'artifacts.planBoard') {
    planCalls.push(input);
    return AgentSummary.parse({ id: 'a-plan', projectId: 'oide', title: 'Plan: Add SSO', status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', artifactId: 'art-b', boardPlan: true, createdAt: now, updatedAt: now });
  }
  if (command === 'artifacts.startResearch') {
    researchCalls.push(input);
    const record = ArtifactMeta.parse({ id: 'art-r', slug: 'research', title: 'Research: SSO?', kind: 'doc', projectId: 'oide', location: 'app-data', version: 1, entry: 'doc.md', research: { question: 'SSO?', from: 'art-b' }, createdAt: now, updatedAt: now });
    const agent = AgentSummary.parse({ id: 'a-research', projectId: 'oide', title: 'Research: SSO?', status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', artifactId: 'art-r', purpose: 'research', createdAt: now, updatedAt: now });
    return { meta: record, agent };
  }
  if (command === 'artifacts.triageProposed') {
    triageCalls.push(input);
    if (triageRefusal) throw new Error(triageRefusal);
    return AgentSummary.parse({ id: 'a-tri-p', projectId: 'oide', title: 'Triage: 1 proposed card', status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', artifactId: 'art-b', boardTriage: true, createdAt: now, updatedAt: now });
  }
  if (command === 'settings.forProject') return { defaultMode: 'auto', presetId: 'preset-none', techniques: [] };
  if (command === 'agents.stopForCard') {
    stopCalls.push(input);
    return { ok: true };
  }
  if (command === 'artifacts.boardApprovals') return { cards: { ...approvals } };
  if (command === 'issues.status' || command === 'issues.sync' || command === 'issues.refreshCard') {
    issueCalls.push([command, input]);
    if (!issueStatus) throw new Error(`[not_implemented] ${command}`);
    return issueStatus;
  }
  if (command === 'usage.boardFlow') return boardFlow;
  if (command === 'artifacts.list') return artifactList;
  if (command === 'artifacts.get' && (input as { id: string }).id === 'art-b') return detailNow();
  if (command === 'artifacts.thumbnail') return { type: 'image', url: `data:image/png;base64,${(input as { id: string }).id}`, version: 2 };
  if (command === 'checks.forProject') {
    if (!checksInfo) throw new Error(`[not_implemented] ${command}`);
    return checksInfo;
  }
  if (command === 'checks.accept') {
    acceptCalls.push(input);
    if (acceptRefusal) throw new Error(acceptRefusal);
    if (checksInfo) checksInfo = { ...checksInfo, accepted: true };
    return { ok: true };
  }
  if (command === 'settings.humanPaths') return { builtIn: ['.oide/**', '.claude/**'], global: [], project: ['infra/**'], projectTrusted: true };
  if (command === 'git.mainCi') return { projectId: 'oide', branch: 'main', state: 'green', workflows: [{ name: 'CI', state: 'green' }], holding: false };
  if (command === 'autopilot.status') return { paused: false, boards: [{ boardId: 'art-b', ...autopilot }] };
  if (command === 'autopilot.checkMain') {
    autopilotCalls.push({ checkMain: input });
    autopilot = { ...autopilot, holding: undefined };
    delete (autopilot as { mainFailing?: string }).mainFailing;
    return { status: { paused: false, boards: [{ boardId: 'art-b', ...autopilot }] }, outcome: { state: 'passing', sha: 'abc1234def' } };
  }
  if (command === 'autopilot.pause') {
    autopilotCalls.push({ pause: input });
    if (resumeFails) throw new Error('[internal] The state could not be saved.');
    autopilot = { ...autopilot, holding: undefined };
    return { paused: (input as { paused: boolean }).paused, boards: [{ boardId: 'art-b', ...autopilot }] };
  }
  if (command === 'autopilot.triageAgain') {
    autopilotCalls.push({ triageAgain: input });
    autopilot = { ...autopilot, holding: 'triaging' };
    delete autopilot.triageProblem;
    return { paused: false, boards: [{ boardId: 'art-b', ...autopilot }] };
  }
  if (command === 'artifacts.readVersion') {
    const old = history[(input as { version: number }).version];
    if (!old) throw new Error('[not_found] No such version.');
    return { content: serializeBoard(old) };
  }
  if (command === 'autopilot.setEnabled') {
    autopilotCalls.push(input);
    autopilot = { ...autopilot, enabled: (input as { enabled: boolean }).enabled };
    return { paused: false, boards: [{ boardId: 'art-b', ...autopilot }] };
  }
  if (command === 'artifacts.boardApprove') {
    approveCalls.push(input);
    const { cardId, ready, seen } = input as { cardId: string; ready?: true; seen: string };
    // As main: only the card the person saw (ADR 0037).
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) throw new Error(`[invalid_input] No card with id ${cardId}: it may have been deleted.`);
    if (cardContentHash(card) !== seen) throw new Error('[conflict] The card changed while you were reading it. Read it again, then approve.');
    approvals[cardId] = { at: now, state: 'approved', ...(ready ? { triage: { at: now, verdict: 'ready' as const, approvedVersion: version } } : {}) };
    return { at: now };
  }
  if (command === 'settings.update') {
    const cur = useSettings.getState().settings!;
    const patch = (input as { patch: { ui?: Partial<Settings['ui']>; agents?: { autopilot?: Partial<Settings['agents']['autopilot']> } } }).patch;
    settingsPatches.push(patch);
    return { ...cur, ui: { ...cur.ui, ...patch.ui }, agents: { ...cur.agents, autopilot: { ...cur.agents.autopilot, ...patch.agents?.autopilot } } };
  }
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: (() => () => undefined) as OideBridge['on'], platform: 'win32' };

/** Shows the board as main has it now, as `artifacts.changed` does after an agent's change. */
let showBoardNow: () => void;
function Harness() {
  const [detail, setDetail] = useState<Detail>(detailNow);
  showBoardNow = () => {
    version++;
    act(() => setDetail(detailNow()));
  };
  return <BoardViewer detail={detail} projectName="oide" onClose={() => undefined} onSaved={(m, content) => setDetail((d) => ({ ...d, meta: m, content }))} onRename={() => undefined} onDelete={() => undefined} />;
}

/** The board, or Settings while the route is there. */
function BoardOrSettings() {
  const onSettings = useRouter((s) => s.route.screen === 'settings');
  return onSettings ? <SettingsScreen /> : <Harness />;
}
const from = { boardId: 'art-b' };

beforeEach(() => {
  now = Date.now();
  installFallbackBridge(bridge);
  let n = 0;
  const newId = (p: string) => `${p}_${++n}`;
  board = applyBoardOps(
    defaultBoard(newId),
    [
      { op: 'add_card', title: 'Fix login', column: 'Approved', props: { Priority: 'P1' }, body: 'Users are logged out.' },
      { op: 'add_card', title: 'Dark mode', column: 'Approved' },
    ],
    { author: 'user', newId },
  ).board;
  version = 3;
  calls.length = 0;
  approveCalls.length = 0;
  seenCalls.length = 0;
  imageCalls.length = 0;
  approvals = {};
  history = {};
  boardFlow = { shipped: 0 };
  autopilot = { enabled: false, eligible: 0, waiting: 0, unapproved: 0, running: 0, startsToday: 0 };
  autopilotCalls.length = 0;
  resumeFails = false;
  useAutopilot.setState({ paused: false, boards: {} });
  refuse = null;
  issueStatus = null;
  issueCalls.length = 0;
  checksInfo = null;
  acceptCalls.length = 0;
  acceptRefusal = undefined;
  useReadinessPanel.setState({ boardId: null });
  closedNext = undefined;
  stopCalls.length = 0;
  settingsPatches.length = 0;
  // Main answered: Claude Code signed in, no Codex, no Antigravity (the Accounts station reads one sign-in).
  useCli.setState({ info: CliInfo.parse({ found: true, inTestedRange: true, signedIn: 'yes' }), detected: true, checking: false });
  useCodex.setState({ info: null, detected: true });
  useAgy.setState({ info: null, detected: true });
  useAccounts.setState({ usage: [{ accountId: 'default', label: 'Default', signedIn: 'yes', windows: [], tokensToday: 0 }] });
  planCalls.length = 0;
  triageCalls.length = 0;
  triageRefusal = null;
  researchCalls.length = 0;
  artifactList = [];
  invoke.mockClear();
  useAgents.setState({ byId: {} });
  useSettings.setState({ settings: null });
  useProjects.setState({ list: [], loaded: false });
  resetTips();
  localStorage.removeItem(COLLAPSED_COLUMNS_KEY);
  useCollapsedColumns.setState({ byBoard: {} });
  useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'art-b' } }, back: [], forward: [] });
});
afterEach(cleanup);

const column = (name: RegExp) => screen.getByRole('listitem', { name });


/** A chip's tooltip text: its accessible description (the kit's `Tooltip`). */
const tipOf = (el: Element) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent;

describe('BoardViewer (ADR 0022)', () => {
  it('shows the columns with their counts and the cards with their property chips', () => {
    render(<Harness />);
    expect(screen.getByRole('heading', { name: 'Product Backlog' })).toBeTruthy();
    const approved = column(/^Approved, 2 cards/);
    expect(within(approved).getByRole('button', { name: 'Fix login' })).toBeTruthy();
    expect(within(approved).getByText('P1')).toBeTruthy();
    expect(column(/^Proposed, 0 cards/)).toBeTruthy();
  });

  it('shows one quiet flow line in the header when cards shipped in the last 30 days, and none otherwise', async () => {
    boardFlow = { shipped: 14, medianLeadMs: 5 * 3_600_000, leadFrom: 'approval' };
    const { unmount } = render(<Harness />);
    expect((await screen.findByTestId('board-flow')).textContent).toBe('Last 30 days: 14 shipped · median 5 h from approval to merge');
    expect(invoke).toHaveBeenCalledWith('usage.boardFlow', { id: 'art-b' });
    unmount();
    boardFlow = { shipped: 0 };
    render(<Harness />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage.boardFlow', { id: 'art-b' }));
    expect(screen.queryByTestId('board-flow')).toBeNull();
  });

  it('moves a card to the next column with Alt+ArrowRight, saved as one operation, and keeps focus on it', async () => {
    render(<Harness />);
    const card = screen.getByRole('button', { name: 'Fix login' });
    card.focus();
    fireEvent.keyDown(card, { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(within(column(/^In progress, 1 card/)).getByRole('button', { name: 'Fix login' })).toBeTruthy());
    expect(calls).toEqual([[{ op: 'move_card', cardId: board.cards.find((c) => c.title === 'Fix login')!.id, column: board.columns[2]!.id }]]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Fix login'));
    expect(screen.getByRole('status').textContent).toMatch(/Moved Fix login to In progress/);
  });

  it('reorders within a column with Alt+ArrowUp', async () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Dark mode' }), { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(within(column(/^Approved/)).getAllByRole('button').filter((b) => b.hasAttribute('data-card-open')).map((b) => b.textContent)).toEqual(['Dark mode', 'Fix login']));
  });

  it('adds a card in a column', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'New card in Proposed' }));
    const box = screen.getByLabelText('Title of the new card in Proposed');
    fireEvent.change(box, { target: { value: 'Backups' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(within(column(/^Proposed, 1 card/)).getByRole('button', { name: 'Backups' })).toBeTruthy());
    expect(calls[0]).toEqual([{ op: 'add_card', title: 'Backups', column: board.columns[0]!.id }]);
  });

  it('a refused change puts the board back and says why', async () => {
    refuse = 'No card with id c_9.';
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Fix login' }), { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(within(column(/^Approved, 2 cards/)).getByRole('button', { name: 'Fix login' })).toBeTruthy());
  });

  it('the card panel edits properties, comments, and Start an agent opens Spawn with the ticket and the card', async () => {
    useAgents.setState({ byId: { a1: AgentSummary.parse({ id: 'a1', projectId: 'oide', title: 'Login agent', status: 'running', mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now }) } });
    board = applyBoardOps(board, [{ op: 'link_agent', cardId: board.cards[0]!.id, agentId: 'a1' }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    expect(within(panel).getByRole('link', { name: 'Login agent' })).toBeTruthy();

    fireEvent.change(within(panel).getByRole('combobox', { name: 'Effort' }), { target: { value: board.properties[1]!.options![2]!.id } });
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'update_card', cardId: board.cards[0]!.id, props: { [board.properties[1]!.id]: board.properties[1]!.options![2]!.id } }]));

    fireEvent.change(within(panel).getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Please add a test' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(within(panel).getByText('Please add a test')).toBeTruthy());
    // Saved: the composer is empty again, so nothing typed is left to lose.
    await waitFor(() => expect((within(panel).getByRole('textbox', { name: 'Add a comment' }) as HTMLTextAreaElement).value).toBe(''));
    expect(parseBoard(serializeBoard(board)).cards[0]!.comments[0]).toMatchObject({ author: 'user', text: 'Please add a test' });

    fireEvent.click(within(panel).getByRole('button', { name: 'Start an agent' }));
    const route = useRouter.getState().route;
    expect(route.screen).toBe('spawn');
    const params = route.params as { projectId?: string; goal?: string; card?: { boardId: string; cardId: string }; context?: unknown[] };
    expect(params).toMatchObject({ projectId: 'oide', card: { boardId: 'art-b', cardId: board.cards[0]!.id }, context: [{ kind: 'artifact', id: 'art-b', title: 'Product Backlog' }] });
    expect(params.goal).toMatch(/^# Fix login/);
    expect(params.goal).toContain('Users are logged out.');
  });

  it('Designs: links a design from the search, shows its thumbnail, opens it on click, and unlinks it (kanban-boards.md › Designs)', async () => {
    artifactList = [
      designMeta('d-login', 'Login screen'),
      designMeta('d-flow', 'Signup flow', { kind: 'whiteboard', entry: 'scene.excalidraw' }),
      designMeta('d-other', 'Other project screen', { projectId: 'elsewhere' }),
      designMeta('doc-1', 'Login spec', { kind: 'doc', entry: 'index.md' }),
    ];
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const designs = within(panel).getByRole('region', { name: 'Designs' });
    fireEvent.focus(within(designs).getByRole('searchbox', { name: 'Link a design' }));
    const options = await within(designs).findByRole('list', { name: 'Designs to link' });
    // Only this project's designs and whiteboards: not another project's, not a doc.
    await waitFor(() => expect(within(options).getAllByRole('button').map((b) => b.textContent)).toEqual(['Login screenDesign', 'Signup flowWhiteboard']));
    fireEvent.change(within(designs).getByRole('searchbox', { name: 'Link a design' }), { target: { value: 'login' } });
    fireEvent.click(within(options).getByRole('button', { name: /Login screen/ }));
    const cardId = board.cards[0]!.id;
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'link_artifact', cardId, artifactId: 'd-login' }]));
    // The thumbnail (artifacts.thumbnail) and the title as a link that opens the design.
    const link = await within(designs).findByRole('link', { name: 'Login screen' });
    await waitFor(() => expect(designs.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,d-login'));
    // The board card shows the design icon with the count.
    expect(within(column(/^Approved/)).getByText('1 linked design')).toBeTruthy();
    fireEvent.click(link);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'd-login', open: true } });
    fireEvent.click(within(designs).getByRole('button', { name: 'Unlink Login screen' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'unlink_artifact', cardId, artifactId: 'd-login' }]));
  });

  it('Designs: a deleted design shows as "Design deleted"; Start an agent gives the agent each linked design as a context chip and a brief line', async () => {
    artifactList = [designMeta('d-login', 'Login screen')];
    const cardId = board.cards[0]!.id;
    board = applyBoardOps(board, [{ op: 'update_card', cardId, designs: ['d-login', 'd-gone'] }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const designs = within(panel).getByRole('region', { name: 'Designs' });
    expect(await within(designs).findByText('Design deleted')).toBeTruthy();
    expect(within(designs).getByRole('link', { name: 'Login screen' })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Start an agent' }));
    const params = useRouter.getState().route.params as { goal?: string; context?: unknown[] };
    expect(params.context).toEqual([
      { kind: 'artifact', id: 'art-b', title: 'Product Backlog' },
      { kind: 'artifact', id: 'd-login', title: 'Login screen' },
    ]);
    expect(params.goal).toContain('This card links the design "Login screen" (artifact d-login): read it with artifacts_read and build to match it.');
    expect(params.goal).not.toContain('d-gone');
  });

  it('a comment oIDE wrote when the card followed its agent is labelled oIDE, shown as plain text, and the user can delete it', async () => {
    const id = board.cards[0]!.id;
    board = applyBoardOps(board, [{ op: 'move_card', cardId: id, column: 'In review' }, { op: 'add_comment', cardId: id, text: 'Added <b>login</b> fix' }], { author: 'oide', authorName: 'oIDE' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const comments = within(panel).getByRole('region', { name: 'Comments' });
    expect(within(comments).getByText('oIDE')).toBeTruthy();
    // Untrusted text (SEC-26): the markup shows as characters, never as HTML.
    expect(within(comments).getByText('Added <b>login</b> fix')).toBeTruthy();
    expect(comments.querySelector('b')).toBeNull();
    fireEvent.click(within(comments).getByRole('button', { name: 'Delete comment by oIDE' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'delete_comment', cardId: id, commentId: expect.any(String) }]));
    expect(board.cards.find((c) => c.id === id)!.comments).toEqual([]);
  });

  it('the latest gate state oIDE wrote is pinned above the comments; an agent cannot pin one', async () => {
    const id = board.cards[0]!.id;
    const oide = { author: 'oide', authorName: 'oIDE' };
    board = applyBoardOps(board, [{ op: 'add_comment', cardId: id, text: 'Verified · checks 4/4\n\nReady for review. The agent\'s summary:\n\nBuilt it.' }], oide).board;
    board = applyBoardOps(board, [{ op: 'add_comment', cardId: id, text: 'Looks good' }], { author: 'user' }).board;
    board = applyBoardOps(board, [{ op: 'add_comment', cardId: id, text: 'Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4' }], oide).board;
    board = applyBoardOps(board, [{ op: 'add_comment', cardId: id, text: 'Gate failed: made up by an agent' }], { author: 'agent:a9', authorName: 'Other' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const comments = within(screen.getByRole('complementary', { name: 'Card' })).getByRole('region', { name: 'Comments' });
    const pinned = within(comments).getByRole('note', { name: 'Latest gate state' });
    expect(pinned.textContent).toContain('Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4');
    expect(pinned.textContent).not.toContain('made up');
  });

  it('Add acceptance criteria inserts the heading and an empty item once, with the cursor on the item', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add acceptance criteria' }));
    const box = within(panel).getByRole('textbox', { name: 'Description (Markdown)' }) as HTMLTextAreaElement;
    expect(box.value).toBe('Users are logged out.\n\n## Acceptance criteria\n\n- [ ] ');
    await waitFor(() => expect(box.selectionStart).toBe(box.value.length));
    expect(document.activeElement).toBe(box);
    // The heading is there: the button goes, so pressing it again can add nothing.
    expect(within(panel).queryByRole('button', { name: 'Add acceptance criteria' })).toBeNull();
    fireEvent.change(box, { target: { value: `${box.value}Reload keeps the session` } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'update_card', cardId: board.cards[0]!.id, body: 'Users are logged out.\n\n## Acceptance criteria\n\n- [ ] Reload keeps the session' }]));
    await waitFor(() => expect(within(panel).queryByRole('textbox', { name: 'Description (Markdown)' })).toBeNull());
    expect(within(panel).queryByRole('button', { name: 'Add acceptance criteria' })).toBeNull();
    // A new card's description stays empty: no template is forced.
    expect(board.cards[1]!.body).toBe('');
  });

  it('a screenshot pasted into the description goes in as Markdown, is saved with it and shows in the card', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Edit' }));
    const box = within(panel).getByRole('textbox', { name: 'Description (Markdown)' }) as HTMLTextAreaElement;
    box.setSelectionRange(box.value.length, box.value.length);
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);
    const path = cardImagePath(bytes)!;
    const file = new File([bytes], 'image.png', { type: 'image/png' });
    fireEvent.paste(box, { clipboardData: { files: [file] } });
    await waitFor(() => expect(box.value).toBe(`Users are logged out.
![Screenshot](${path})
`));
    // A thumbnail while editing.
    expect(within(within(panel).getByRole('list', { name: 'Images in the description' })).getByRole('img', { name: 'Screenshot' })).toBeTruthy();
    // A plain text paste is left to the text box, also when a picture of the text comes with it (spreadsheet cells).
    expect(fireEvent.paste(box, { clipboardData: { files: [] } })).toBe(true);
    expect(fireEvent.paste(box, { clipboardData: { files: [file], getData: (t: string) => (t === 'text/plain' ? 'A1	B1' : '') } })).toBe(true);
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    const data = btoa(String.fromCharCode(...bytes));
    await waitFor(() => expect(imageCalls.at(-1)).toEqual([{ path, data }]));
    expect(calls.at(-1)).toEqual([{ op: 'update_card', cardId: board.cards[0]!.id, body: `Users are logged out.
![Screenshot](${path})
` }]);
    await waitFor(() => expect(within(panel).queryByRole('textbox', { name: 'Description (Markdown)' })).toBeNull());
    const img = within(within(panel).getByRole('region', { name: 'Description' })).getByRole('img', { name: 'Screenshot' }) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`data:image/png;base64,${data}`);
    // Click: the image large, in a dialog.
    fireEvent.click(img);
    expect(within(screen.getByRole('dialog', { name: 'Screenshot' })).getByRole('img', { name: 'Screenshot' })).toBeTruthy();
  });

  it('teaches Add acceptance criteria once, on a queued card without criteria, when the reviewer is on', async () => {
    const tipsFor = (reviewer: boolean) =>
      useSettings.setState({
        settings: Settings.parse({
          ...structuredClone(fxSettings),
          agents: { ...fxSettings.agents, verification: { ...fxSettings.agents.verification, reviewer } },
          ui: { ...fxSettings.ui, tipsSeen: TIP_IDS.filter((t) => t !== 'board.add-criteria') },
        }),
      });
    const tip = () => screen.queryByRole('dialog', { name: 'Tell the reviewer what done means' });
    const wait = () => act(() => new Promise((r) => setTimeout(r, 700)));
    const open = (title: string) => {
      fireEvent.click(screen.getByRole('button', { name: title }));
      return screen.getByRole('complementary', { name: 'Card' });
    };
    board = applyBoardOps(
      board,
      [
        { op: 'move_card', cardId: board.cards[1]!.id, column: 'Proposed' },
        { op: 'update_card', cardId: board.cards[0]!.id, body: 'Users are logged out.\n\n## Acceptance criteria\n\n- [ ] Reload keeps the session' },
      ],
      { author: 'user' },
    ).board;

    // Reviewer off: no tip.
    tipsFor(false);
    render(<Harness />);
    open('Dark mode');
    await wait();
    expect(tip()).toBeNull();
    cleanup();

    // Reviewer on: not on a card outside the queue, nor on a queued card that already has criteria.
    tipsFor(true);
    render(<Harness />);
    open('Dark mode');
    await wait();
    expect(tip()).toBeNull();
    const withCriteria = open('Fix login');
    await wait();
    expect(tip()).toBeNull();
    expect(within(withCriteria).queryByRole('button', { name: 'Add acceptance criteria' })).toBeNull();
    cleanup();

    // A queued card without criteria: the tip points at the button, once; using the button closes it.
    board = applyBoardOps(board, [{ op: 'move_card', cardId: board.cards[1]!.id, column: 'Approved' }], { author: 'user' }).board;
    render(<Harness />);
    const panel = open('Dark mode');
    const shown = await screen.findByRole('dialog', { name: 'Tell the reviewer what done means' }, { timeout: 3000 });
    expect(shown.textContent).toContain('Add acceptance criteria as a checklist: the reviewer checks each one.');
    expect(useSettings.getState().settings!.ui.tipsSeen).toContain('board.add-criteria');
    fireEvent.click(within(panel).getByRole('button', { name: 'Add acceptance criteria' }));
    await waitFor(() => expect(tip()).toBeNull());
  });

  it('the card panel shows the reviewer\'s answer for each criterion when a linked agent has a verdict', () => {
    const verdict = { result: 'fail' as const, summary: 'One unmet.', findings: 0, severities: { blocker: 0, major: 0, minor: 0 }, reviewerId: 'r1', provider: 'claude' as const, fingerprint: 'fp', trigger: 'manual' as const, at: now, criteria: [{ text: 'Reload keeps the session', met: true }, { text: 'A test covers it', met: false, note: 'No test.' }] };
    useAgents.setState({ byId: { a1: AgentSummary.parse({ id: 'a1', projectId: 'oide', title: 'Login agent', status: 'ready-for-review', mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now, reviewVerdict: verdict }) } });
    board = applyBoardOps(board, [{ op: 'link_agent', cardId: board.cards[0]!.id, agentId: 'a1' }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const list = within(panel).getByRole('group', { name: '1 of 2 criteria met' });
    expect(list.textContent).toContain('Met: Reload keeps the session');
    expect(list.textContent).toContain('Not met: A test covers it');
    expect(list.textContent).toContain('No test.');
  });

  describe("the agent's state in words (kanban-boards.md › What the agent is doing)", () => {
    const agent = (over: Record<string, unknown>) => AgentSummary.parse({ id: 'a1', projectId: 'oide', title: 'Login agent', status: 'ready-for-review', mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now, ...over });
    const gate = (state: string, over: Record<string, unknown> = {}) => ({ state, round: 1, maxRounds: 3, startedAt: now, ...over });
    /** Links the agents to Fix login, oldest first, and shows the board. */
    const show = (...agents: AgentSummary[]) => {
      useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])) });
      board = applyBoardOps(board, agents.map((a) => ({ op: 'link_agent' as const, cardId: board.cards[0]!.id, agentId: a.id })), { author: 'user' }).board;
      render(<Harness />);
    };
    const tile = () => screen.getByRole('button', { name: 'Fix login' }).closest<HTMLElement>('[data-card-id]')!;
    const openPanel = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
      return within(screen.getByRole('complementary', { name: 'Card' })).getByRole('region', { name: 'Agents' });
    };
    /** Everything a person can read, hover or hear in `el`. */
    const said = (el: HTMLElement) => [el.textContent, ...[...el.querySelectorAll('*')].flatMap((e) => ['title', 'aria-label'].map((n) => e.getAttribute(n)))].filter(Boolean).join(' | ');
    const CODES = /needs-permission|has-question|turn-ended|waiting-on-job|ready-for-review|rate-limited|needs-person|base-failing|checks-missing/;
    const needsPerson = { count: 1, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }], submittedAt: 1 };

    it.each<[string, Record<string, unknown>, string, RegExp | null, boolean]>([
      ['running', { status: 'running' }, 'Working', null, false],
      ['its checks run', { verification: gate('checking') }, 'Checking', /^Checking\. Round 1 of 3\. It runs the project's checks/, false],
      ['the reviewer reads it', { verification: gate('reviewing') }, 'Checking', /^In review\. Round 1 of 3\. A read-only reviewer/, false],
      ['fixing its checks', { status: 'running', verification: gate('fixing', { fixing: 'checks', reason: 'Lint failed' }) }, 'Fixing', /^Fixing checks\. Round 1 of 3\. Lint failed\./, false],
      ['Verified', { verification: gate('verified') }, 'Verified', /^Round 1 of 3\. The checks that ran passed/, true],
      ['ready, without a gate', {}, 'Ready for review', null, true],
      ['failing what main fails too', { verification: gate('base-failing') }, 'Main fails this check too', /fail on main too/, true],
      ['asking for a permission', { status: 'needs-permission' }, 'Needs you', /^Needs permission\.$/, false],
      ['asking a question', { status: 'has-question' }, 'Needs you', /^Has a question\.$/, false],
      ['given up by the gate', { verification: gate('failed', { reason: 'Typecheck failed' }) }, 'Needs you', /^Gate failed\. Round 1 of 3\. Typecheck failed\./, true],
      ['not checked at all', { verification: gate('checks-missing', { missing: 'not-run' }) }, 'Needs you', /^Checks did not run: merge main\./, true],
      ['touching paths that need a person', { verification: gate('needs-person'), needsPerson }, 'Needs you', /^Needs a person\./, true],
      ['touching such paths, without a gate', { needsPerson }, 'Needs you', /^Needs a person\. 1 changed file always needs a person's review\. Paths: \.oide\/checks\.json\./, true],
      ['waiting for its checks list to be accepted', { verification: gate('checking'), checksRun: { state: 'queued', waiting: 'accept', trigger: 'submit', checks: [], startedAt: 1 } }, 'Needs you', /^Checks list changed: accept it\.$/, true],
    ])('an agent %s', (_name, over, label, tip, review) => {
      show(agent(over));
      const state = within(tile()).getByText(label);
      if (tip) expect(tipOf(state)).toMatch(tip);
      else expect(state.getAttribute('aria-describedby')).toBeNull();
      expect(within(tile()).getByTitle(`Login agent: ${label}`).textContent).toBe('Login agent');
      expect(said(tile())).not.toMatch(CODES);

      const agents = openPanel();
      expect(within(agents).getByText(label)).toBeTruthy();
      expect(said(agents)).not.toMatch(CODES);
      expect(within(agents).queryByRole('button', { name: 'Open review of Login agent' }) !== null).toBe(review);
    });

    it('a card with several agents says the state of the newest one', () => {
      show(agent({ id: 'a1', title: 'First try', status: 'has-question' }), agent({ id: 'a2', title: 'Second try', verification: gate('verified') }));
      expect(within(tile()).getByText('Verified')).toBeTruthy();
      expect(within(tile()).queryByText('Needs you')).toBeNull();
      expect(within(tile()).getByTitle('First try: Needs you')).toBeTruthy();
    });

    it('a card without an agent says nothing about one', () => {
      show(agent({ status: 'running' }));
      const other = screen.getByRole('button', { name: 'Dark mode' }).closest<HTMLElement>('[data-card-id]')!;
      expect(other.textContent).not.toMatch(/Working|agent/);
    });

    it('Open review opens Review for that agent', () => {
      show(agent({ id: 'a1', title: 'First try' }), agent({ id: 'a2', title: 'Second try', verification: gate('verified') }));
      fireEvent.click(within(openPanel()).getByRole('button', { name: 'Open review of First try' }));
      expect(useRouter.getState().route).toMatchObject({ screen: 'review', params: { agentId: 'a1' } });
    });
  });

  it('Esc in the open card\'s title puts the old title back and saves nothing; Enter saves', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const title = within(screen.getByRole('complementary', { name: 'Card' })).getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement;
    act(() => title.focus());
    fireEvent.change(title, { target: { value: 'Fix logout' } });
    fireEvent.keyDown(title, { key: 'Escape' });
    // A save reaches main a moment later: give it that moment.
    await act(async () => {});
    expect(calls).toEqual([]);
    expect(title.value).toBe('Fix login');
    expect(document.activeElement).not.toBe(title);

    act(() => title.focus());
    fireEvent.change(title, { target: { value: 'Fix the login' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    await waitFor(() => expect(calls).toEqual([[{ op: 'update_card', cardId: board.cards[0]!.id, title: 'Fix the login' }]]));
  });

  it('switching cards with a comment typed asks before dropping it', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'half a thought' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard what you typed?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect((within(screen.getByRole('complementary', { name: 'Card' })).getByRole('textbox', { name: 'Add a comment' }) as HTMLTextAreaElement).value).toBe('half a thought');
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard what you typed?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect((within(screen.getByRole('complementary', { name: 'Card' })).getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement).value).toBe('Dark mode'));
    // Start an agent asks too.
    const panel2 = screen.getByRole('complementary', { name: 'Card' });
    fireEvent.change(within(panel2).getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'more' } });
    fireEvent.click(within(panel2).getByRole('button', { name: 'Start an agent' }));
    expect(await screen.findByRole('dialog', { name: 'Discard what you typed?' })).toBeTruthy();
    expect(useRouter.getState().route.screen).toBe('artifacts');
  });

  it('while searching, a card menu offers no Move up / down (its place counts hidden cards)', async () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search cards' }), { target: { value: 'dark' } });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Dark mode' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /Move up/ })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: 'Move to Shipped' })).toBeTruthy();
  });

  it('Delete card in a tile menu asks first: Cancel keeps the card; Delete card removes it, says so and focuses the next card', async () => {
    render(<Harness />);
    const fixId = board.cards.find((c) => c.title === 'Fix login')!.id;
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Fix login' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete card' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Fix login?' });
    expect(dialog.textContent).toMatch(/its description and comments go/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([]);
    expect(within(column(/^Approved, 2 cards/)).getByRole('button', { name: 'Fix login' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Fix login' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete card' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Delete Fix login?' })).getByRole('button', { name: 'Delete card' }));
    await waitFor(() => expect(calls).toEqual([[{ op: 'delete_card', cardId: fixId }]]));
    await waitFor(() => expect(within(column(/^Approved, 1 card/)).queryByRole('button', { name: 'Fix login' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Deleted Fix login.'));
    expect(document.activeElement?.textContent).toBe('Dark mode');
  });

  it('Delete in the open card asks with the same dialog', async () => {
    render(<Harness />);
    const darkId = board.cards.find((c) => c.title === 'Dark mode')!.id;
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Dark mode' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Dark mode?' });
    expect(dialog.textContent).toMatch(/its description and comments go/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete card' }));
    await waitFor(() => expect(calls).toEqual([[{ op: 'delete_card', cardId: darkId }]]));
    expect(board.cards.map((c) => c.title)).toEqual(['Fix login']);
  });

  it('a column collapses to a strip and expands from its header button and its menu; the state is kept on this computer, not in the board', async () => {
    const { unmount } = render(<Harness />);
    const collapse = screen.getByRole('button', { name: 'Collapse Approved' });
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(collapse);
    const strip = column(/^Approved, 2 cards, collapsed/);
    expect(within(strip).queryByRole('button', { name: 'Fix login' })).toBeNull();
    expect(within(strip).getByRole('heading', { name: 'Approved' })).toBeTruthy();
    expect(within(strip).getByText('2')).toBeTruthy();
    const expand = within(strip).getByRole('button', { name: 'Expand Approved' });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(document.activeElement).toBe(expand));
    expect(screen.getByRole('status').textContent).toBe('Collapsed Approved.');
    // A view preference: nothing goes to the board file, its version stays.
    expect(calls).toEqual([]);
    expect(version).toBe(3);
    expect(Object.values(JSON.parse(localStorage.getItem(COLLAPSED_COLUMNS_KEY)!))).toEqual([[board.columns[1]!.id]]);

    // Closing and reopening the board, and a restart (the store read again from localStorage), keep it.
    unmount();
    useCollapsedColumns.setState({ byBoard: readCollapsedColumns() });
    render(<Harness />);
    expect(column(/^Approved, 2 cards, collapsed/)).toBeTruthy();

    // Expand from the strip's menu; collapse again from the column menu.
    fireEvent.click(screen.getByRole('button', { name: 'Column Approved actions' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Expand' }));
    expect(within(column(/^Approved, 2 cards$/)).getByRole('button', { name: 'Fix login' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Column Approved actions' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Collapse' }));
    expect(column(/^Approved, 2 cards, collapsed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Approved' }));
    expect(column(/^Approved, 2 cards$/)).toBeTruthy();
    expect(localStorage.getItem(COLLAPSED_COLUMNS_KEY)).toBe('{}');
    expect(calls).toEqual([]);
  });

  it('a search shows how many cards of a collapsed column match on its strip', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Approved' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search cards' }), { target: { value: 'dark' } });
    expect(within(column(/^Approved, 2 cards, collapsed/)).getByTestId('column-matches').textContent).toBe('1 card matches the search');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search cards' }), { target: { value: 'o' } });
    expect(within(column(/^Approved, 2 cards, collapsed/)).getByTestId('column-matches').textContent).toBe('2 cards match the search');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search cards' }), { target: { value: 'nothing like it' } });
    expect(within(column(/^Approved, 2 cards, collapsed/)).queryByTestId('column-matches')).toBeNull();
  });

  it('a card dropped on a collapsed column goes to its bottom', async () => {
    board = applyBoardOps(board, [{ op: 'add_card', title: 'Old work', column: 'Shipped' }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Shipped' }));
    const fixId = board.cards.find((c) => c.title === 'Fix login')!.id;
    const dataTransfer = { setData: vi.fn(), getData: vi.fn(), effectAllowed: 'all', dropEffect: 'none' };
    const tile = screen.getByRole('button', { name: 'Fix login' }).closest<HTMLElement>('[draggable="true"]')!;
    fireEvent.dragStart(tile, { dataTransfer });
    const strip = column(/^Shipped, 1 card, collapsed/);
    fireEvent.dragOver(strip, { dataTransfer });
    fireEvent.drop(strip, { dataTransfer });
    await waitFor(() => expect(calls).toEqual([[{ op: 'move_card', cardId: fixId, column: board.columns[4]!.id }]]));
    const shipped = board.columns[4]!.id;
    expect(board.cards.filter((c) => c.column === shipped).map((c) => c.title)).toEqual(['Old work', 'Fix login']);
    expect(column(/^Shipped, 2 cards, collapsed/)).toBeTruthy();
  });

  it('Alt+ArrowRight and Move to … move a card into a collapsed column; focus goes to its strip', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse In progress' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Shipped' }));
    const [fix, dark] = board.cards as [KanbanBoard['cards'][number], KanbanBoard['cards'][number]];
    const card = screen.getByRole('button', { name: 'Fix login' });
    card.focus();
    fireEvent.keyDown(card, { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(column(/^In progress, 1 card, collapsed/)).toBeTruthy());
    expect(calls[0]).toEqual([{ op: 'move_card', cardId: fix.id, column: board.columns[2]!.id }]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expand In progress' })));
    expect(screen.getByRole('status').textContent).toBe('Moved Fix login to In progress. The column is collapsed.');

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Dark mode' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Move to Shipped' }));
    await waitFor(() => expect(column(/^Shipped, 1 card, collapsed/)).toBeTruthy());
    expect(calls[1]).toEqual([{ op: 'move_card', cardId: dark.id, column: board.columns[4]!.id }]);
  });

  it('right-clicking a card opens its actions menu (the `···` items); Move to moves it and says so', async () => {
    render(<Harness />);
    const dark = board.cards.find((c) => c.title === 'Dark mode')!;
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Dark mode' }));
    const items = within(await screen.findByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    const tile = screen.getByRole('button', { name: 'Dark mode' }).closest<HTMLElement>('[draggable]')!;
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 60 });
    const menu = await screen.findByRole('menu', { name: 'Actions for Dark mode' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(items);
    expect(items).toContain('Move to Shipped');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to Shipped' }));
    await waitFor(() => expect(within(column(/^Shipped, 1 card/)).getByRole('button', { name: 'Dark mode' })).toBeTruthy());
    expect(calls).toEqual([[{ op: 'move_card', cardId: dark.id, column: board.columns[4]!.id }]]);
    expect(screen.getByRole('status').textContent).toBe('Moved Dark mode to Shipped.');
    // The pick did not also open the card.
    expect(screen.queryByRole('button', { name: 'Delete Dark mode' })).toBeNull();
  });

  it('the Menu key or Shift+F10 on a focused card opens its actions menu', async () => {
    render(<Harness />);
    const card = screen.getByRole('button', { name: 'Fix login' });
    card.focus();
    fireEvent.keyDown(card, { key: 'ContextMenu' });
    const menu = await screen.findByRole('menu', { name: 'Actions for Fix login' });
    expect(within(menu).getByRole('menuitem', { name: 'Move to In progress' })).toBeTruthy();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.keyDown(card, { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menu', { name: 'Actions for Fix login' })).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('a card being saved (pending) opens no right-click menu, from the pointer or the keyboard', () => {
    const fix = board.cards.find((c) => c.title === 'Fix login')!;
    render(
      <BoardView boardId="art-b" board={board} cards={board.cards} searching={false} pendingIds={new Set([fix.id])} selectedCardId={null} agents={{}} onOpenCard={() => undefined} apply={async () => null} announce={() => undefined} />,
    );
    const card = screen.getByRole('button', { name: 'Fix login' });
    fireEvent.contextMenu(card.closest<HTMLElement>('li')!.firstElementChild!);
    fireEvent.contextMenu(card);
    fireEvent.keyDown(card, { key: 'ContextMenu' });
    expect(screen.queryByRole('menu')).toBeNull();
    // The other card still has one.
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Dark mode' }));
    expect(screen.getByRole('menu', { name: 'Actions for Dark mode' })).toBeTruthy();
  });

  it('right-clicking a column header opens the column actions', async () => {
    render(<Harness />);
    fireEvent.contextMenu(within(column(/^Approved/)).getByRole('heading', { name: /Approved/ }));
    const menu = await screen.findByRole('menu', { name: 'Column Approved actions' });
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Collapse' }));
    expect(column(/^Approved, 2 cards, collapsed/)).toBeTruthy();
  });

  it('in the queue column, cards without a valid approval show "Not approved"; blocked cards show "Blocked"', async () => {
    const [fix, dark] = board.cards as [KanbanBoard['cards'][number], KanbanBoard['cards'][number]];
    board = applyBoardOps(board, [{ op: 'add_card', title: 'Schema', column: 'Proposed' }], { author: 'user' }).board;
    const schema = board.cards.find((c) => c.title === 'Schema')!;
    board = applyBoardOps(board, [{ op: 'update_card', cardId: dark.id, blockedBy: [schema.id] }], { author: 'user' }).board;
    approvals = { [fix.id]: { at: now, state: 'approved' } };
    render(<Harness />);
    const approved = column(/^Approved/);
    await waitFor(() => expect(within(approved).getAllByText('Not approved')).toHaveLength(1));
    const darkTile = within(approved).getByRole('button', { name: 'Dark mode' }).closest('li')!;
    expect(within(darkTile).getByText('Not approved')).toBeTruthy();
    expect(within(darkTile).getByText('Blocked')).toBeTruthy();
    // The Blocked chip's tooltip (its accessible description) names each blocker and its column.
    const blockedChip = within(darkTile).getByText('Blocked');
    expect(blockedChip.hasAttribute('title')).toBe(false);
    expect(tipOf(blockedChip)).toBe(`Waiting for Schema (Proposed). ${BLOCKED_TIP.body}`);
    expect(tipOf(within(darkTile).getByText('Not approved'))).toBe(`Not approved by a person. ${APPROVAL_TIPS.none.body}`);
    // Shipping the blocker unblocks it.
    board = applyBoardOps(board, [{ op: 'move_card', cardId: schema.id, column: 'Shipped' }], { author: 'user' }).board;
    cleanup();
    render(<Harness />);
    await waitFor(() => expect(within(column(/^Approved/)).getAllByText('Not approved')).toHaveLength(1));
    expect(within(column(/^Approved/)).queryByText('Blocked')).toBeNull();
    // A changed approval reads so.
    approvals = { [fix.id]: { at: now, state: 'changed' } };
    cleanup();
    render(<Harness />);
    await waitFor(() => expect(within(column(/^Approved/)).getByText('Changed since approved')).toBeTruthy());
    expect(tipOf(within(column(/^Approved/)).getByText('Changed since approved'))).toBe(`Changed since you approved it. ${APPROVAL_TIPS.changed.body}`);
  });

  it('moving a card into the queue approves it at once; the card panel shows it, and Approve restores a changed one', async () => {
    const dark = board.cards[1]!;
    board = applyBoardOps(board, [{ op: 'move_card', cardId: dark.id, column: 'Proposed' }], { author: 'user' }).board;
    approvals = { [board.cards[0]!.id]: { at: now, state: 'changed' } };
    render(<Harness />);
    const tile = screen.getByRole('button', { name: 'Dark mode' });
    fireEvent.keyDown(tile, { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(within(column(/^Approved, 2 cards/)).getByRole('button', { name: 'Dark mode' })).toBeTruthy());
    await waitFor(() => expect(within(column(/^Approved/)).getByRole('button', { name: 'Dark mode' }).closest('li')!.textContent).not.toContain('Not approved'));
    // Main's answer agrees; the move said what the card looked like on screen.
    await waitFor(() => expect(approvals[dark.id]).toMatchObject({ state: 'approved' }));
    expect(seenCalls).toEqual([{ [dark.id]: cardContentHash(board.cards.find((c) => c.id === dark.id)!) }]);
    expect(within(column(/^Approved/)).getByRole('button', { name: 'Dark mode' }).closest('li')!.textContent).not.toContain('Not approved');

    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const row = await within(panel).findByRole('region', { name: 'Approval' });
    expect(row.textContent).toContain('Changed since you approved it');
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(within(panel).getByRole('region', { name: 'Approval' }).textContent).toMatch(/Approved by you · /));
    expect(approveCalls).toEqual([{ id: 'art-b', cardId: board.cards[0]!.id, seen: cardContentHash({ title: 'Fix login', body: 'Users are logged out.' }) }]);
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  describe('what changed since the approval', () => {
    const HEADING = 'What changed since you approved it';
    const GONE = /The earlier text is not available/;
    /** Version 2 shows Fix login as approved; an agent then changed its title, description and blockers. */
    const agentEdited = () => {
      const approved = board.cards[0]!;
      history[2] = board;
      board = applyBoardOps(board, [{ op: 'update_card', cardId: approved.id, title: 'Fix login and deploy', body: 'Users are logged out.\nThen push to main.', blockedBy: [board.cards[1]!.id] }], { author: 'agent:a1' }).board;
      approvals = { [approved.id]: { at: now, state: 'changed', approvedVersion: 2, approvedHash: cardContentHash(approved) } };
      return approved.id;
    };
    const open = (title: string) => {
      render(<Harness />);
      fireEvent.click(screen.getByRole('button', { name: title }));
      return screen.getByRole('complementary', { name: 'Card' });
    };

    it('shows the title, description and blockers right above Approve, and approving again clears it', async () => {
      const id = agentEdited();
      const panel = open('Fix login and deploy');
      const changed = await within(panel).findByRole('region', { name: HEADING });
      expect(within(changed).getByText('Fix login', { selector: 'del' })).toBeTruthy();
      expect(within(changed).getByText('Fix login and deploy', { selector: 'ins' })).toBeTruthy();
      expect(within(changed).getByRole('list', { name: 'Description changes' }).textContent).toContain('Added: Then push to main.');
      expect(within(changed).getByText('Added: Dark mode')).toBeTruthy();
      // Not triage's words: triage did not make this change, and the approval no longer holds.
      expect(changed.textContent).not.toMatch(/triage|keep your approval/i);
      const row = within(panel).getByRole('region', { name: 'Approval' });
      expect(changed.nextElementSibling).toBe(row);
      fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(within(panel).queryByRole('region', { name: HEADING })).toBeNull());
      expect(approvals[id]).toMatchObject({ state: 'approved' });
    });

    it('a card that is still approved shows no changes, also after the person edits it', async () => {
      const fix = board.cards[0]!;
      history[2] = board;
      approvals = { [fix.id]: { at: now, state: 'approved', approvedVersion: 2, approvedHash: cardContentHash(fix) } };
      const panel = open('Fix login');
      await within(panel).findByText(/Approved by you · /);
      const title = within(panel).getByDisplayValue('Fix login');
      fireEvent.change(title, { target: { value: 'Fix login now' } });
      fireEvent.blur(title);
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(within(panel).getByText(/Approved by you · /)).toBeTruthy();
      expect(within(panel).queryByRole('region', { name: HEADING })).toBeNull();
    });

    it.each([
      ['a record without a version', (id: string) => void (approvals[id] = { at: now, state: 'changed' })],
      ['a version that is gone', () => void delete history[2]],
      ['a version whose card is not the one approved', (id: string) => void (approvals[id]!.approvedHash = 'f'.repeat(64))],
    ])('%s: says the earlier text is not available, and Approve still works', async (_name, arrange) => {
      arrange(agentEdited());
      const panel = open('Fix login and deploy');
      const section = await within(panel).findByRole('region', { name: HEADING });
      expect(section.textContent).toMatch(GONE);
      expect(within(section).queryByRole('list')).toBeNull();
      fireEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(within(panel).queryByRole('region', { name: HEADING })).toBeNull());
    });

    it('linked designs count too; a change of order only is said in words', async () => {
      const fix = board.cards[0]!;
      history[2] = { ...board, cards: board.cards.map((c) => (c.id === fix.id ? { ...c, designs: ['d1', 'd2'] } : c)) };
      const approvedHash = cardContentHash({ ...fix, designs: ['d1', 'd2'] });
      approvals = { [fix.id]: { at: now, state: 'changed', approvedVersion: 2, approvedHash } };
      const panel = open('Fix login');
      expect((await within(panel).findByRole('region', { name: HEADING })).textContent).toContain('Linked designsRemoved: 2');
      cleanup();
      board = { ...board, cards: board.cards.map((c) => (c.id === fix.id ? { ...c, designs: ['d2', 'd1'] } : c)) };
      expect((await within(open('Fix login')).findByRole('region', { name: HEADING })).textContent).toContain('Only the order');
    });

    it("oIDE's own fixer card was never approved by the person: no such section", async () => {
      const id = agentEdited();
      approvals[id] = { at: now, state: 'changed', by: 'setting' } as (typeof approvals)[string];
      const panel = open('Fix login and deploy');
      await within(panel).findByText('Changed since oIDE wrote it: approve it yourself');
      expect(within(panel).queryByRole('region', { name: HEADING })).toBeNull();
    });
  });

  it('a card outside the queue offers the move that approves it, and a done card shows no approval row', async () => {
    const [fix, dark] = board.cards.map((c) => c.id) as [string, string];
    board = applyBoardOps(board, [{ op: 'move_card', cardId: fix, column: 'Proposed' }, { op: 'move_card', cardId: dark, column: 'Shipped' }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    let panel = screen.getByRole('complementary', { name: 'Card' });
    await act(async () => undefined);
    const row = within(panel).getByRole('region', { name: 'Approval' });
    expect(row.textContent).toContain('Not in Approved, so no agent picks it up.');
    expect(within(panel).queryByText('Not approved by a person')).toBeNull();
    // No Approve that cannot be pressed: the row offers the move, and says what it does.
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
    const move = within(row).getByRole('button', { name: 'Move to Approved' });
    expect(move.hasAttribute('aria-disabled')).toBe(false);
    expect(document.getElementById(move.getAttribute('aria-describedby')!)!.textContent).toBe('Moves this card to Approved, which approves it for an agent.');
    fireEvent.click(move);
    // The row goes once the card is in the queue: keyboard focus stays in the panel, on Column.
    expect(document.activeElement).toBe(within(panel).getByLabelText('Column'));
    // The user's move into the queue approves the card as it was on screen (no separate Approve call).
    await waitFor(() => expect(approvals[fix]).toMatchObject({ state: 'approved' }));
    expect(seenCalls).toEqual([{ [fix]: cardContentHash(board.cards.find((c) => c.id === fix)!) }]);
    expect(approveCalls).toEqual([]);
    await waitFor(() => expect(within(panel).getByRole('region', { name: 'Approval' }).textContent).toMatch(/Approved by you · /));
    expect(within(column(/^Approved/)).getByRole('button', { name: 'Fix login' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    panel = screen.getByRole('complementary', { name: 'Card' });
    await act(async () => undefined);
    expect(within(panel).queryByRole('region', { name: 'Approval' })).toBeNull();
  });

  it('an empty queue column says how a card gets there; other empty columns say "No cards"', async () => {
    board = applyBoardOps(board, board.cards.map((c) => ({ op: 'move_card' as const, cardId: c.id, column: 'Proposed' })), { author: 'user' }).board;
    render(<Harness />);
    expect(within(column(/^Approved/)).getByText('Move a card here to approve it for an agent.')).toBeTruthy();
    expect(within(column(/^In progress/)).getByText('No cards')).toBeTruthy();
  });

  it('an empty Blocked by field says what to do', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    expect(within(within(panel).getByRole('region', { name: 'Blocked by' })).getByText('Pick cards this one waits for.')).toBeTruthy();
  });

  it('Found on the way links a proposed card and the card its agent was working on, both ways', async () => {
    const fix = board.cards[0]!.id;
    board = applyBoardOps(board, [{ op: 'add_card', title: 'Heap flake in m2-soak', column: 'Proposed', foundOn: fix }], { author: 'agent:a1' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Heap flake in m2-soak' }));
    let section = within(screen.getByRole('complementary', { name: 'Card' })).getByRole('region', { name: 'Found on the way' });
    expect(section.textContent).toContain('Found while working on');
    fireEvent.click(within(section).getByRole('link', { name: 'Fix login' }));
    await waitFor(() => expect(within(screen.getByRole('complementary', { name: 'Card' })).getByRole('region', { name: 'Found on the way' }).textContent).toContain('A problem its agents found outside this card'));
    section = within(screen.getByRole('complementary', { name: 'Card' })).getByRole('region', { name: 'Found on the way' });
    expect(within(section).getByRole('link', { name: 'Heap flake in m2-soak' })).toBeTruthy();
    // A card with neither end shows no section.
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    await waitFor(() => expect(within(screen.getByRole('complementary', { name: 'Card' })).queryByRole('region', { name: 'Found on the way' })).toBeNull());
  });

  it('the Blocked by field adds a blocker found by title, removes it, and lists what the card blocks', async () => {
    board = applyBoardOps(board, [{ op: 'add_card', title: 'Schema migration', column: 'Proposed' }], { author: 'user' }).board;
    const [fix, dark, schema] = board.cards.map((c) => c.id) as [string, string, string];
    board = applyBoardOps(board, [{ op: 'update_card', cardId: dark, blockedBy: [fix] }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const field = within(panel).getByRole('region', { name: 'Blocked by' });
    // What this card blocks, read-only.
    expect(within(within(field).getByRole('list', { name: 'Blocks' })).getByText('Dark mode')).toBeTruthy();
    const search = within(field).getByRole('searchbox', { name: 'Add a card this one waits for' });
    fireEvent.focus(search);
    // Dark mode waits for Fix login: offering it would make a loop.
    const options = within(field).getByRole('list', { name: 'Cards to wait for' });
    expect(within(options).queryByRole('button', { name: /Dark mode/ })).toBeNull();
    fireEvent.change(search, { target: { value: 'schema' } });
    fireEvent.click(within(within(field).getByRole('list', { name: 'Cards to wait for' })).getByRole('button', { name: /Schema migration/ }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'update_card', cardId: fix, blockedBy: [schema] }]));
    await waitFor(() => expect(within(field).getByRole('button', { name: 'Stop waiting for Schema migration' })).toBeTruthy());
    // Its column shows beside it, and the card is now blocked on the board.
    expect(within(field).getByText('Proposed')).toBeTruthy();
    expect(within(column(/^Approved/)).getByRole('button', { name: 'Fix login' }).closest('li')!.textContent).toContain('Blocked');
    fireEvent.click(within(field).getByRole('button', { name: 'Stop waiting for Schema migration' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'update_card', cardId: fix, blockedBy: [] }]));
  });

  it('Columns sets a role per column: one column per role, several Done', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Columns' }));
    const role = (name: string) => within(dialog).getByRole('combobox', { name: `Role of ${name}` }) as HTMLSelectElement;
    expect(role('Approved').value).toBe('queue');
    expect(role("Won't do").value).toBe('done');
    expect(role('Proposed').value).toBe('');
    fireEvent.change(role('Proposed'), { target: { value: 'queue' } });
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'set_roles', queue: board.columns[0]!.id }]));
    await waitFor(() => expect(role('Approved').value).toBe(''));
    fireEvent.change(role('Approved'), { target: { value: 'done' } });
    await waitFor(() => expect(board.roles?.done).toEqual([board.columns[4]!.id, board.columns[5]!.id, board.columns[1]!.id]));
    fireEvent.change(role('Shipped'), { target: { value: '' } });
    await waitFor(() => expect(board.roles?.done).toEqual([board.columns[5]!.id, board.columns[1]!.id]));
  });

  it('Columns and properties adds a property', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'New property name' }), { target: { value: 'Due' } });
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Type' }), { target: { value: 'date' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add property' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'add_property', name: 'Due', type: 'date' }]));
    await act(async () => undefined);
    expect(within(dialog).getByRole('textbox', { name: 'Name of property Due' })).toBeTruthy();
  });

  describe('approving waiting cards (menu and list)', () => {
    /** An agent's change of a card, in main only (`showBoardNow` shows it). */
    const agentEdits = (title: string, patch: { title?: string; body?: string }) => {
      const id = board.cards.find((c) => c.title === title)!.id;
      board = applyBoardOps(board, [{ op: 'update_card', cardId: id, ...patch }], { author: 'agent:a1' }).board;
    };
    const autopilotOn = (n = 2) => void (autopilot = { ...autopilot, enabled: true, holding: 'nothing_eligible', waiting: n, unapproved: n });
    const openList = async () => {
      render(<Harness />);
      fireEvent.click(await screen.findByTestId('approve-cards'));
      return screen.getByRole('dialog', { name: 'Approve cards' });
    };
    const titles = (dialog: HTMLElement) => within(within(dialog).getByRole('list', { name: 'Cards to approve' })).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).labels![0]!.textContent);
    const box = (dialog: HTMLElement, name: string) => within(dialog).getByRole('checkbox', { name }) as HTMLInputElement;
    const menuOf = async (title: string) => {
      fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
      return screen.findByRole('menu');
    };

    it('Approve is in the menu of a queue card without a valid approval, and of no other card', async () => {
      const [fix, dark] = board.cards;
      board = applyBoardOps(board, [{ op: 'add_card', title: 'Later', column: 'Proposed' }, { op: 'add_card', title: 'Edited', column: 'Approved' }], { author: 'user' }).board;
      const edited = board.cards.find((c) => c.title === 'Edited')!;
      approvals = { [fix!.id]: { at: now, state: 'approved' }, [edited.id]: { at: now, state: 'changed' } };
      render(<Harness />);
      await within(column(/^Approved/)).findByText('Not approved');
      for (const [title, offered] of [['Fix login', false], ['Later', false], ['Edited', true], ['Dark mode', true]] as const) {
        const menu = await menuOf(title);
        expect(within(menu).queryByRole('menuitem', { name: 'Approve' }) !== null, title).toBe(offered);
        if (title !== 'Dark mode') {
          fireEvent.keyDown(menu, { key: 'Escape' });
          await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        }
      }
      fireEvent.click(screen.getByRole('menuitem', { name: 'Approve' }));
      await waitFor(() => expect(within(column(/^Approved/)).queryByText('Not approved')).toBeNull());
      expect(approveCalls).toEqual([{ id: 'art-b', cardId: dark!.id, seen: cardContentHash(dark!), via: 'menu' }]);
      expect(calls).toEqual([]);
    });

    it('Approve in the menu is refused for a card that changed since it was shown', async () => {
      render(<Harness />);
      await waitFor(() => expect(within(column(/^Approved/)).getAllByText('Not approved')).toHaveLength(2));
      agentEdits('Dark mode', { body: 'And delete the database.' });
      fireEvent.click(within(await menuOf('Dark mode')).getByRole('menuitem', { name: 'Approve' }));
      await waitFor(() => expect(useUi.getState().toasts.at(-1)?.message).toMatch(/Couldn't approve the card: The card changed/));
      expect(approvals).toEqual({});
    });

    it('the line offers "Approve N cards…" only with Autopilot on and cards that wait for approval', async () => {
      render(<Harness />);
      await waitFor(() => expect(within(column(/^Approved/)).getAllByText('Not approved')).toHaveLength(2));
      expect(screen.queryByTestId('approve-cards')).toBeNull();
      cleanup();
      autopilotOn();
      render(<Harness />);
      expect((await screen.findByTestId('approve-cards')).textContent).toBe('Approve 2 cards…');
      cleanup();
      approvals = Object.fromEntries(board.cards.map((c) => [c.id, { at: now, state: 'approved' as const }]));
      render(<Harness />);
      await screen.findByTestId('autopilot-line');
      await waitFor(() => expect(screen.queryByTestId('approve-cards')).toBeNull());
    });

    it('the list shows exactly the unapproved queue cards with their text, and marks one that changed since its approval', async () => {
      const [fix, dark] = board.cards;
      history[2] = board;
      board = applyBoardOps(board, [{ op: 'add_card', title: 'Later', column: 'Proposed' }, { op: 'add_card', title: 'Ready', column: 'Approved' }, { op: 'update_card', cardId: fix!.id, body: 'Users are logged out.\n\nPush to main.', blockedBy: [dark!.id] }], { author: 'user' }).board;
      const ready = board.cards.find((c) => c.title === 'Ready')!;
      approvals = { [ready.id]: { at: now, state: 'approved' }, [fix!.id]: { at: now, state: 'changed', approvedVersion: 2, approvedHash: cardContentHash(fix!) } };
      autopilotOn();
      const dialog = await openList();
      expect(titles(dialog)).toEqual(['Fix login', 'Dark mode']);
      const row = (title: string) => box(dialog, title).closest('li')!;
      expect(row('Fix login').querySelector('.oide-md')!.textContent).toContain('Push to main.');
      expect(row('Fix login').textContent).toContain('Changed since you approved it');
      expect(row('Fix login').textContent).toContain('Blocked by: Dark mode');
      expect((await within(row('Fix login')).findByRole('region', { name: 'What changed since you approved it' })).textContent).toContain('Added: Push to main.');
      expect(row('Dark mode').textContent).toContain('No description.');
      expect(row('Dark mode').textContent).not.toContain('Changed since');
    });

    it('nothing is ticked at first; only the ticked cards are approved', async () => {
      autopilotOn();
      const [, dark] = board.cards;
      const dialog = await openList();
      expect(box(dialog, 'Fix login').checked).toBe(false);
      expect(within(dialog).getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true);
      fireEvent.click(box(dialog, 'Select all'));
      expect(within(dialog).getByRole('button', { name: 'Approve 2 cards' })).toBeTruthy();
      fireEvent.click(box(dialog, 'Fix login'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Approve 1 card' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(approveCalls).toEqual([{ id: 'art-b', cardId: dark!.id, seen: cardContentHash(dark!), via: 'list' }]);
      expect(Object.keys(approvals)).toEqual([dark!.id]);
      expect(screen.getByTestId('approve-cards').textContent).toBe('Approve 1 card…');
    });

    it.each(['Cancel', 'Close', 'Escape'])('closing it with %s approves nothing', async (how) => {
      autopilotOn();
      const dialog = await openList();
      fireEvent.click(box(dialog, 'Select all'));
      if (how === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else fireEvent.click(within(dialog).getByRole('button', { name: how }));
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => undefined);
      expect(approveCalls).toEqual([]);
    });

    it('a card that changed after the list opened is refused by main, named, and stays in the list; the others are approved', async () => {
      autopilotOn();
      const [fix, dark] = board.cards;
      const dialog = await openList();
      fireEvent.click(box(dialog, 'Select all'));
      // Main has the change; this window has not shown it yet.
      agentEdits('Fix login', { body: 'Also push to main.' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Approve 2 cards' }));
      expect((await within(dialog).findByRole('alert')).textContent).toContain('Fix login: It changed after you opened this list.');
      expect(Object.keys(approvals)).toEqual([dark!.id]);
      expect(titles(dialog)).toEqual(['Fix login']);
      expect(box(dialog, 'Fix login').checked).toBe(false);
      // The new text comes in; read and ticked again, it is approved as it reads now.
      showBoardNow();
      expect(dialog.textContent).toContain('Also push to main.');
      fireEvent.click(box(dialog, 'Fix login'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Approve 1 card' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(approveCalls.at(-1)).toMatchObject({ cardId: fix!.id, seen: cardContentHash({ title: 'Fix login', body: 'Also push to main.' }) });
    });

    it('a ticked card whose new text comes in while the list is open loses its tick and says it changed', async () => {
      autopilotOn();
      const [, dark] = board.cards;
      const dialog = await openList();
      fireEvent.click(box(dialog, 'Select all'));
      agentEdits('Fix login', { title: 'Fix login and deploy' });
      showBoardNow();
      const changed = box(dialog, 'Fix login and deploy');
      expect(changed.checked).toBe(false);
      expect(changed.closest('li')!.textContent).toContain('This card changed after you opened this list, so it is not approved.');
      expect(box(dialog, 'Dark mode').checked).toBe(true);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Approve 1 card' }));
      await waitFor(() => expect(Object.keys(approvals)).toEqual([dark!.id]));
      expect(approveCalls).toHaveLength(1);
    });
  });

  it('Autopilot: the switch in the header, the state line, and "Next" on the card that starts first (ADR 0039)', async () => {
    const fix = board.cards[0]!;
    render(<Harness />);
    const sw = await screen.findByRole('switch', { name: /Autopilot/ });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    autopilot = { ...autopilot, next: fix.id, holding: 'no_slot', eligible: 2 };
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByRole('switch', { name: /Autopilot/ }).getAttribute('aria-checked')).toBe('true'));
    expect(autopilotCalls).toEqual([{ boardId: 'art-b', enabled: true }]);
    const line = () => screen.getByTestId('autopilot-line');
    expect(line().textContent).toBe('Next: Fix login · waiting for a free slot');
    expect(line().hasAttribute('title')).toBe(false);
    expect(line().tabIndex).toBe(0);
    expect(tipOf(line())).toMatch(/^Every running slot is in use/);
    const tile = within(column(/^Approved/)).getByRole('button', { name: 'Fix login' }).closest('li')!;
    const next = within(tile).getByText('Next');
    expect(tipOf(next)).toBe(NEXT_CHIP_TIP.body);
    // The chip is a tab stop: focus opens its tooltip, as hover does.
    const bubble = document.getElementById(next.getAttribute('aria-describedby')!)!;
    expect(bubble.className).toContain('hidden');
    act(() => next.focus());
    expect(document.activeElement).toBe(next);
    expect(bubble.className).not.toContain('hidden');
    act(() => next.blur());
    expect(bubble.className).toContain('hidden');
    // Other holds and an empty queue read in plain words.
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, holding: 'usage_ceiling' }] }));
    expect(line().textContent).toBe('Holding: plan usage above 80%');
    expect(tipOf(line())).toBe('Plan usage is at or above the ceiling of 80%. Autopilot starts again once usage drops below it (Settings › Agents › Autopilot).');
    // With the number main measured: "Plan usage 84%, ceiling 80%".
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, holding: 'usage_ceiling', usage: 0.84 }] }));
    expect(tipOf(line())).toContain('Plan usage 84%, ceiling 80%.');
    // A hold that clears keeps the same element (focus and the live region survive); it loses the tooltip.
    const held = line();
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, holding: undefined }] }));
    expect(line()).toBe(held);
    expect(line().textContent).toBe('Next: Fix login · starting');
    expect(line().hasAttribute('aria-describedby')).toBe(false);
    expect(line().getAttribute('title')).toBe('Next: Fix login · starting');
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', enabled: true, holding: 'nothing_eligible', eligible: 0, waiting: 3, unapproved: 3, running: 0, startsToday: 0 }] }));
    expect(line().textContent).toBe('3 cards are not approved by a person');
    expect(within(column(/^Approved/)).queryByText('Next')).toBeNull();
  });

  it("Autopilot: the state line's tooltip says which approved cards have waited too long, whatever the line says", async () => {
    const longWait = { cards: 2, reason: 'paused' as const, since: 1 };
    autopilot = { ...autopilot, enabled: true, title: 'Product Backlog', next: board.cards[0]!.id, holding: 'paused', eligible: 2, longWait };
    render(<Harness />);
    const line = await screen.findByTestId('autopilot-line');
    await waitFor(() => expect(tipOf(line)).toContain('2 approved cards on Product Backlog have waited more than 4 hours: Autopilot is paused.'));
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, holding: undefined, longWait: { ...longWait, reason: 'no_slot' } }] }));
    expect(line.textContent).toBe('Next: Fix login · starting');
    expect(tipOf(line)).toBe('2 approved cards on Product Backlog have waited more than 4 hours: waiting for a free slot.');
  });

  it('Autopilot holding on main: the line says why (the machine, when the check could not run) and Check main again ends it', async () => {
    const fix = board.cards[0]!;
    // What main sends while the tip gave no answer for Build twice.
    autopilot = Object.assign({ ...autopilot, enabled: true, next: fix.id, holding: 'main_failing', eligible: 1 }, { mainFailing: 'Build', mainUnknown: 'missing_tool' });
    render(<Harness />);
    const line = () => screen.getByTestId('autopilot-line');
    await waitFor(() => expect(line().textContent).toBe('Holding: main fails Build'));
    expect(tipOf(line())).toBe('oIDE could not run Build on main: a tool or module it needs is not installed. The hold is about this machine, not the code. Fix that, then Check main again.');
    fireEvent.click(screen.getByRole('button', { name: 'Check main again' }));
    expect(screen.getByRole('button', { name: 'Checking main…' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('check-main-again')).toBeNull());
    expect(autopilotCalls).toContainEqual({ checkMain: { boardId: 'art-b' } });
    expect(line().textContent).toBe('Next: Fix login · starting');
  });

  describe('the action beside the reason Autopilot holds', () => {
    /** The board on, with a card to start, holding on `over`. */
    const hold = async (over: Partial<AutopilotBoardStatus>, paused = false) => {
      autopilot = { ...autopilot, enabled: true, next: board.cards[0]!.id, eligible: 1 };
      render(<Harness />);
      const line = await screen.findByTestId('autopilot-line');
      act(() => useAutopilot.getState().apply({ paused, boards: [{ boardId: 'art-b', ...autopilot, ...over } as AutopilotBoardStatus] }));
      return line;
    };

    it('paused: Resume says it is for every board, and resumes', async () => {
      const line = await hold({ holding: 'paused' }, true);
      const resume = screen.getByRole('button', { name: 'Resume all boards' });
      expect(resume.title).toContain('every board, not only this one');
      fireEvent.click(resume);
      expect((screen.getByRole('button', { name: 'Resuming…' }) as HTMLButtonElement).disabled).toBe(true);
      await waitFor(() => expect(screen.queryByTestId('autopilot-hold-action')).toBeNull());
      expect(autopilotCalls).toContainEqual({ pause: { paused: false } });
      expect(line.textContent).toBe('Next: Fix login · starting');
    });

    it('a Resume that fails says why and can be pressed again', async () => {
      resumeFails = true;
      useUi.setState({ toasts: [] });
      await hold({ holding: 'paused' }, true);
      fireEvent.click(screen.getByRole('button', { name: 'Resume all boards' }));
      await waitFor(() => expect(useUi.getState().toasts.map((t) => [t.level, t.message])).toEqual([['error', 'Could not resume Autopilot: The state could not be saved.']]));
      expect((screen.getByRole('button', { name: 'Resume all boards' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it.each([
      ['no_slot', 'max-running'],
      ['usage_ceiling', 'usage-ceiling'],
      ['daily_cap', 'starts-per-day'],
      ['review_wip', 'review-wip'],
      ['gate_reserve', 'gate-reserve'],
    ] as const)('%s: Change the limit opens Settings at %s, and Back returns to the board', async (holding, anchor) => {
      await hold({ holding });
      fireEvent.click(screen.getByRole('button', { name: 'Change the limit' }));
      expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor } });
      act(() => useRouter.getState().goBack());
      expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-b', open: true } });
    });

    it('signed out: the line and Sign in name the CLI that is signed out', async () => {
      const line = await hold({ holding: 'signed_out', signedOut: { provider: 'codex', label: 'Codex' } });
      expect(line.textContent).toBe('Holding: Codex is not signed in');
      expect(`${line.textContent} ${tipOf(line)}`).not.toContain('Claude');
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
      const { sessions, groups } = useTerminals.getState();
      expect(sessions[groups[SIGN_IN_GROUP]!.active!]).toMatchObject({ kind: 'signin', provider: 'codex', title: 'Codex' });
      // A Claude Code account: its own sign-in.
      act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, holding: 'signed_out', signedOut: { provider: 'claude', label: 'Work', account: 'acc-work01' } } as AutopilotBoardStatus] }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to Work (Claude Code)' }));
      const after = useTerminals.getState();
      expect(after.sessions[after.groups[SIGN_IN_GROUP]!.active!]).toMatchObject({ kind: 'signin', account: 'acc-work01', title: 'Work' });
    });

    it('a rate limit says when it ends and has no action', async () => {
      const holdUntil = Date.now() + 2 * 3_600_000;
      const line = await hold({ holding: 'rate_limited', holdUntil });
      expect(line.textContent).toBe(`Holding: the plan is rate-limited until its reset · starts again at ${formatResetTime(holdUntil)}`);
      expect(screen.queryByTestId('autopilot-hold-action')).toBeNull();
    });

    it('a full review queue offers no limit on a board with nothing to start', async () => {
      await hold({ holding: 'review_wip', next: undefined, eligible: 0 });
      expect(screen.queryByTestId('autopilot-hold-action')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Show them' })).toBeNull();
    });

    describe('the review limit names the agents that wait', () => {
      const agent = (id: string, title: string, projectId: string) => AgentSummary.parse({ id, projectId, title, status: 'running', mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now });
      const waitingForYou: AutopilotBoardStatus['waitingForYou'] = {
        count: 7,
        limit: 5,
        agents: [
          { id: 'w1', wait: 'review' },
          { id: 'w2', wait: 'question' },
          { id: 'w3', wait: 'permission' },
          { id: 'w4', wait: 'gate_failed' },
          { id: 'w5', wait: 'needs_person' },
        ],
      };
      const push = (over: Partial<AutopilotBoardStatus>) => act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, ...over } as AutopilotBoardStatus] }));
      const row = (title: string) => within(screen.getByRole('dialog', { name: 'Agents that wait for you' })).getByRole('button', { name: new RegExp(`^${title}`) });
      const rows = () => within(screen.getByRole('dialog', { name: 'Agents that wait for you' })).queryAllByRole('listitem').map((li) => li.textContent);
      beforeEach(() => {
        useProjects.setState({ list: [{ id: 'oide', name: 'oide', path: '/p/oide', trusted: true, createdAt: 1 }, { id: 'shop', name: 'shop', path: '/p/shop', trusted: true, createdAt: 1 }], loaded: true });
        useAgents.setState({ byId: { w1: agent('w1', 'Fix login', 'oide'), w2: agent('w2', 'Add cart', 'shop'), w3: agent('w3', 'Run it', 'shop'), w4: agent('w4', 'Sort list', 'oide'), w5: agent('w5', 'Edit CI', 'gone') } });
      });

      it('the line gives the number and the limit; the list gives title, project and wait, and how many more', async () => {
        const line = await hold({ holding: 'review_wip', waitingForYou });
        expect(line.textContent).toBe('Holding: 7 agents wait for you (limit 5)');
        fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
        expect(rows()).toEqual([
          'Fix loginoide · Waits for your review',
          'Add cartshop · Waits for your answer',
          'Run itshop · Waits for a permission',
          'Sort listoide · Its verification gate failed',
          'Edit CIA closed project · Changes files that always need your review',
        ]);
        expect(screen.getByText('and 2 more')).toBeTruthy();
      });

      it.each([
        ['Fix login', 'review', 'w1'],
        ['Edit CI', 'review', 'w5'],
        ['Add cart', 'focus', 'w2'],
        ['Run it', 'focus', 'w3'],
        ['Sort list', 'focus', 'w4'],
      ])('%s opens in %s, and Back returns to the board', async (title, target, agentId) => {
        await hold({ holding: 'review_wip', waitingForYou });
        fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
        fireEvent.click(row(title));
        expect(useRouter.getState().route).toMatchObject({ screen: target, params: { agentId } });
        expect(screen.queryByRole('dialog', { name: 'Agents that wait for you' })).toBeNull();
        act(() => useRouter.getState().goBack());
        expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-b', open: true } });
      });

      it('the open list and the hold follow main, and the focus stays in the list', async () => {
        const line = await hold({ holding: 'review_wip', waitingForYou });
        fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
        const first = row('Fix login');
        await waitFor(() => expect(document.activeElement).toBe(first));
        push({ holding: 'review_wip', waitingForYou: { count: 5, limit: 5, agents: waitingForYou!.agents.slice(1) } });
        expect(rows()).toHaveLength(4);
        expect(line.textContent).toBe('Holding: 5 agents wait for you (limit 5)');
        expect(document.activeElement).toBe(row('Add cart'));
        push({ holding: undefined });
        expect(rows()).toEqual([]);
        expect(screen.getByText('The review limit no longer holds Autopilot on this board.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Show them' })).toBeNull();
        expect(line.textContent).toBe('Next: Fix login · starting');
      });

      it('an older main without the agents: the text without a number, and no list', async () => {
        const line = await hold({ holding: 'review_wip' });
        expect(line.textContent).toBe('Holding: too many agents wait for you');
        expect(screen.queryByRole('button', { name: 'Show them' })).toBeNull();
      });
    });
  });

  it('Autopilot cannot be switched on for a board without a queue column', async () => {
    board = { ...board, roles: { ...board.roles, queue: undefined } } as KanbanBoard;
    delete board.roles!.queue;
    render(<Harness />);
    const sw = await screen.findByRole('switch', { name: /Autopilot/ });
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(sw.getAttribute('aria-describedby')!)!.textContent).toBe('Set a Queue column in Columns and properties.');
    fireEvent.click(sw);
    await act(async () => undefined);
    expect(autopilotCalls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Set a Queue column…' }));
    expect(await screen.findByRole('dialog', { name: 'Columns and properties' })).toBeTruthy();
  });

  it('Autopilot cannot be switched on in an untrusted project: it says why and links to trusting that project', async () => {
    useProjects.setState({ list: [{ id: 'other', name: 'other', path: '/p/other', trusted: false, createdAt: 1 }, { id: 'oide', name: 'oide', path: '/p/oide', trusted: false, createdAt: 1 }], loaded: true });
    render(<Harness />);
    const sw = await screen.findByRole('switch', { name: /Autopilot/ });
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    const bubble = document.getElementById(sw.getAttribute('aria-describedby')!)!;
    expect(bubble.textContent).toBe('Autopilot works only in trusted projects.');
    // Hidden until the switch has keyboard focus (or the pointer), then shown.
    expect(bubble.classList.contains('hidden')).toBe(true);
    act(() => sw.focus());
    expect(bubble.classList.contains('hidden')).toBe(false);
    fireEvent.click(sw);
    await act(async () => undefined);
    expect(autopilotCalls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Trust this project…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project', projectId: 'oide', from } });
  });

  it('Back to the board returns from "Trust this project…" to that board, its readiness panel closed as it was', async () => {
    Element.prototype.scrollIntoView = () => undefined;
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    useProjects.setState({ list: [{ id: 'oide', name: 'oide', path: '/p/oide', trusted: false, createdAt: 1 }], loaded: true });
    render(<BoardOrSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Trust this project…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the board' }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-b', open: true } });
    expect(await screen.findByRole('switch', { name: /Autopilot/ })).toBeTruthy();
    expect(screen.queryByTestId('readiness-panel')).toBeNull();
  });

  it('Autopilot in a trusted project can be switched on, with no reason shown', async () => {
    useProjects.setState({ list: [{ id: 'oide', name: 'oide', path: '/p/oide', trusted: true, createdAt: 1 }], loaded: true });
    render(<Harness />);
    const sw = await screen.findByRole('switch', { name: /Autopilot/ });
    expect(sw.hasAttribute('aria-disabled')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Trust this project…' })).toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(autopilotCalls).toEqual([{ boardId: 'art-b', enabled: true }]));
  });

  it('the Autopilot line with nothing eligible says which reason holds, with a count', () => {
    const base = { boardId: 'art-b', enabled: true, holding: 'nothing_eligible' as const, eligible: 0, running: 0, startsToday: 0 };
    const line = (s: { waiting: number; unapproved: number; blocked?: number; busy?: number }) => autopilotLine({ ...base, ...s }, board);
    expect(line({ waiting: 0, unapproved: 0, blocked: 0, busy: 0 })).toBe('Nothing to start: approve cards into Approved');
    expect(line({ waiting: 2, unapproved: 2, blocked: 0, busy: 0 })).toBe('2 cards are not approved by a person');
    expect(line({ waiting: 2, unapproved: 0, blocked: 2, busy: 0 })).toBe('2 cards wait for their blockers');
    expect(line({ waiting: 1, unapproved: 0, blocked: 1, busy: 0 })).toBe('1 card waits for its blockers');
    expect(line({ waiting: 3, unapproved: 0, blocked: 0, busy: 3 })).toBe('3 cards have an agent already');
    expect(line({ waiting: 4, unapproved: 1, blocked: 2, busy: 1 })).toBe('Nothing to start: 1 not approved · 2 blocked · 1 has an agent');
    const noQueue = { ...board, roles: { ...board.roles } } as KanbanBoard;
    delete noQueue.roles!.queue;
    expect(autopilotLine({ ...base, waiting: 0, unapproved: 0 }, noQueue)).toBe('Choose a queue column in Columns and properties');
    // An older main without the split counts.
    expect(line({ waiting: 2, unapproved: 0 })).toBe('2 cards in Approved wait for a blocker or an agent');
  });

  it('the Autopilot line names the account of the next start, and a hold of the whole pool', () => {
    const next = board.cards[0]!;
    const base = { boardId: 'art-b', enabled: true, eligible: 1, waiting: 0, unapproved: 0, running: 0, startsToday: 0, next: next.id };
    expect(autopilotLine({ ...base, nextAccount: { provider: 'claude', label: 'Work' } }, board)).toBe(`Next: ${next.title} · starting on Work (Claude Code)`);
    expect(autopilotLine({ ...base, nextAccount: { provider: 'codex', label: 'Codex' } }, board)).toBe(`Next: ${next.title} · starting on Codex`);
    expect(autopilotLine(base, board)).toBe(`Next: ${next.title} · starting`);
    expect(autopilotLine({ ...base, holding: 'usage_ceiling', poolSize: 2 }, board, { usageCeiling: 0.8 })).toBe('Holding: every account Autopilot may use is at the usage ceiling (80%)');
    expect(autopilotLine({ ...base, holding: 'no_slot', poolSize: 3 }, board)).toBe(`Next: ${next.title} · waiting for a free slot on any account Autopilot may use`);
    // One account: the hold reads as before.
    expect(autopilotLine({ ...base, holding: 'usage_ceiling' }, board, { usageCeiling: 0.8 })).toBe('Holding: plan usage above 80%');
    // The daily cap is the board's own, not the pool's.
    expect(autopilotLine({ ...base, holding: 'daily_cap', poolSize: 2 }, board)).toBe('Holding: the starts for today are used up');
  });
});

describe('Triage on the board (ADR 0057, autopilot.md › Triage before dispatch)', () => {
  const tile = (title: string) => within(column(/^Approved/)).getByRole('button', { name: title }).closest('li')!;
  const line = () => screen.getByTestId('autopilot-line');
  const status = (over: Partial<typeof autopilot>) => act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, ...over } as AutopilotBoardStatus] }));

  it('shows Triaging on an approved card waiting for triage and Needs you on one triage sent back; Next only on a card triaged ready', async () => {
    const [fix, dark] = board.cards.map((c) => c.id) as [string, string];
    approvals = { [fix]: { at: now, state: 'approved' }, [dark]: { at: now, state: 'approved', triage: { at: now, verdict: 'needs_person', note: 'Which theme?', approvedVersion: version } } };
    // Main names a card that triage has not marked ready (an older status): the Next chip stays off it.
    autopilot = { ...autopilot, enabled: true, next: fix, holding: 'triaging', eligible: 0, untriaged: 1, needsPerson: 1 };
    const { unmount } = render(<Harness />);
    const triaging = await within(tile('Fix login')).findByText('Triaging');
    expect(tipOf(triaging)).toBe(TRIAGING_CHIP_TIP.body);
    expect(triaging.tabIndex).toBe(0);
    expect(within(tile('Fix login')).queryByText('Next')).toBeNull();
    const needsYou = within(tile('Dark mode')).getByText('Needs you');
    expect(tipOf(needsYou)).toBe(NEEDS_YOU_CHIP_TIP.body);
    expect(needsYou.tabIndex).toBe(0);
    expect(needsYou.className).toContain('text-warn');
    // The chip's tooltip opens on keyboard focus, as on hover.
    const bubble = document.getElementById(needsYou.getAttribute('aria-describedby')!)!;
    expect(bubble.className).toContain('hidden');
    act(() => needsYou.focus());
    expect(bubble.className).not.toContain('hidden');
    unmount();
    // Triaged ready: no triage chip, and the Next chip.
    approvals = { [fix]: { at: now, state: 'approved', triage: { at: now, verdict: 'ready', approvedVersion: version } } };
    autopilot = { ...autopilot, holding: undefined, eligible: 1, untriaged: 0, needsPerson: 0 };
    render(<Harness />);
    await waitFor(() => expect(within(tile('Fix login')).getByText('Next')).toBeTruthy());
    expect(within(tile('Fix login')).queryByText('Triaging')).toBeNull();
  });

  it('with Triage approved cards off, no triage chips and the line never mentions triage', async () => {
    const [fix] = board.cards.map((c) => c.id) as [string];
    approvals = { [fix]: { at: now, state: 'approved' } };
    autopilot = { ...autopilot, enabled: true, next: fix, eligible: 1, untriaged: 0, needsPerson: 2 };
    const s = Settings.parse(structuredClone(fxSettings));
    s.agents.autopilot.triage = false;
    useSettings.setState({ settings: s });
    render(<Harness />);
    await waitFor(() => expect(within(tile('Fix login')).getByText('Next')).toBeTruthy());
    expect(within(tile('Fix login')).queryByText('Triaging')).toBeNull();
    // A status main sent before the switch: still no word of triage.
    status({ next: undefined, holding: 'triaging', eligible: 0, untriaged: 2, needsPerson: 1, triageProblem: 'error', triageAgentId: 'a-tri' });
    expect(line().textContent).not.toMatch(/triag/i);
    expect(screen.queryByRole('button', { name: 'Triage again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open triage' })).toBeNull();
  });

  it('the line reads "Triaging 3 approved cards…" and opens the triage conversation in the Agent panel', async () => {
    autopilot = { ...autopilot, enabled: true, holding: 'triaging', eligible: 0, untriaged: 3, triageAgentId: 'a-tri' };
    useArtifactFeedback.setState({ panelOpen: false });
    render(<Harness />);
    await waitFor(() => expect(line().textContent).toBe('Triaging 3 approved cards…'));
    expect(tipOf(line())).toMatch(/triage agent to check them/);
    fireEvent.click(line());
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    expect(useArtifactFeedback.getState().conversation['art-b']).toBe('a-tri');
    // From the keyboard: a real button does the same.
    act(() => useArtifactFeedback.setState({ panelOpen: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Open triage' }));
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    // No live conversation: nothing to open.
    status({ triageAgentId: undefined });
    expect(screen.queryByRole('button', { name: 'Open triage' })).toBeNull();
  });

  it('a triage problem reads "Triage stopped: <reason>" with Triage again, which asks main and clears it', async () => {
    autopilot = { ...autopilot, enabled: true, holding: 'triaging', eligible: 0, untriaged: 2, needsPerson: 1, triageProblem: 'no_verdict' };
    render(<Harness />);
    await waitFor(() => expect(line().textContent).toBe('Triage stopped: the triage agent ended without a verdict for every card'));
    expect(line().className).toContain('text-warn');
    expect(tipOf(line())).toMatch(/press Triage again\. It never retries in a loop\./);
    const again = screen.getByRole('button', { name: 'Triage again' });
    expect(again.tagName).toBe('BUTTON');
    fireEvent.click(again);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Triage again' })).toBeNull());
    expect(autopilotCalls).toContainEqual({ triageAgain: { boardId: 'art-b' } });
    expect(line().textContent).toBe('Triaging 2 approved cards…');
    // Paused: no Triage again (nothing would start).
    status({ triageProblem: 'busy' });
    expect(screen.getByRole('button', { name: 'Triage again' })).toBeTruthy();
    act(() => useAutopilot.getState().apply({ paused: true, boards: [{ boardId: 'art-b', ...autopilot, triageProblem: 'busy' } as AutopilotBoardStatus] }));
    expect(screen.queryByRole('button', { name: 'Triage again' })).toBeNull();
  });

  it('nothing to start counts the cards waiting for triage and those that need you after it', () => {
    const base = { boardId: 'art-b', enabled: true, holding: 'nothing_eligible' as const, eligible: 0, waiting: 0, unapproved: 0, running: 0, startsToday: 0 };
    expect(nothingEligibleText({ ...base, needsPerson: 1 }, board)).toBe('1 card needs you after triage');
    expect(nothingEligibleText({ ...base, untriaged: 2 }, board)).toBe('2 approved cards wait for triage');
    expect(nothingEligibleText({ ...base, untriaged: 2, needsPerson: 1, unapproved: 3 }, board)).toBe('Nothing to start: 2 wait for triage · 1 needs you after triage · 3 not approved');
    expect(autopilotLine({ ...base, untriaged: 2, needsPerson: 1, unapproved: 3 }, board, { triage: false })).toBe('3 cards are not approved by a person');
  });

  it('the card panel: the triage line, the note as plain text, Approve as it is, and What triage changed', async () => {
    const fix = board.cards[0]!;
    // The board as the person approved it (version 2), before triage rewrote the description.
    history[2] = applyBoardOps(board, [{ op: 'update_card', cardId: fix.id, body: 'Users get logged out.\nSomewhere.' }], { author: 'user' }).board;
    approvals = { [fix.id]: { at: now, state: 'approved', triage: { at: now, verdict: 'needs_person', note: 'Which <b>login</b> page?', approvedVersion: 2 } } };
    autopilot = { ...autopilot, enabled: true, holding: 'nothing_eligible', needsPerson: 1 };
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = screen.getByRole('complementary', { name: 'Card' });
    const row = await within(panel).findByRole('region', { name: 'Triage' });
    expect(within(panel).getByRole('region', { name: 'Approval' }).textContent).toMatch(/Approved by you · /);
    expect(within(row).getByTestId('triage-note').textContent).toBe('Triage: needs you — Which <b>login</b> page?');
    expect(row.querySelector('b')).toBeNull();
    // What triage changed: the description as approved against now.
    const changed = await within(panel).findByRole('region', { name: 'What triage changed' });
    const body = within(changed).getByRole('list', { name: 'Description changes' });
    expect(body.textContent).toContain('Removed: Users get logged out.');
    expect(body.textContent).toContain('Removed: Somewhere.');
    expect(body.textContent).toContain('Added: Users are logged out.');
    expect(within(changed).queryByText('Title')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Approve as it is' }));
    await waitFor(() => expect(within(panel).getByRole('region', { name: 'Triage' }).textContent).toMatch(/^Triaged: ready · /));
    expect(approveCalls).toEqual([{ id: 'art-b', cardId: fix.id, seen: cardContentHash(fix), ready: true }]);
  });
});

describe('Board teaching tips', () => {
  /** Settings loaded with every tip seen but `id`, so only that one can show. */
  const only = (id: TipId) => useSettings.setState({ settings: Settings.parse({ ...structuredClone(fxSettings), ui: { ...fxSettings.ui, tipsSeen: TIP_IDS.filter((t) => t !== id) } }) });
  const tip = (title: string) => screen.findByRole('dialog', { name: title }, { timeout: 3000 });
  /** No tip appears in a while (well past `TIP_DELAY_MS`). */
  const noTip = async () => {
    await act(() => new Promise((r) => setTimeout(r, 900)));
    expect(screen.queryByRole('button', { name: 'Close tip' })).toBeNull();
  };

  beforeEach(() => resetTips());
  afterEach(() => {
    cleanup();
    useSettings.setState({ settings: null });
  });

  it('board.not-approved points at the "Not approved" chip of a queue card an agent or a pull put there', async () => {
    only('board.not-approved');
    render(<Harness />);
    const t = await tip('Waiting for your approval');
    expect(t.textContent).toContain('press Approve if it should run');
  });

  it('board.not-approved stays away from a card that changed since approval (its chip reads differently)', async () => {
    approvals = { [board.cards[0]!.id]: { at: now, state: 'changed' }, [board.cards[1]!.id]: { at: now, state: 'approved' } };
    only('board.not-approved');
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('Changed since approved')).toBeTruthy());
    await noTip();
  });

  it('board.blocked points at the "Blocked" chip', async () => {
    board = applyBoardOps(board, [{ op: 'add_card', title: 'Schema', column: 'Proposed' }], { author: 'user' }).board;
    const schema = board.cards.find((c) => c.title === 'Schema')!;
    board = applyBoardOps(board, [{ op: 'update_card', cardId: board.cards[1]!.id, blockedBy: [schema.id] }], { author: 'user' }).board;
    only('board.blocked');
    render(<Harness />);
    const t = await tip('Waiting on other cards');
    expect(t.textContent).toContain('reaches a done column');
  });

  it('board.queue-approves points at "Approved by you" in the card panel of a queue card', async () => {
    approvals = { [board.cards[0]!.id]: { at: now, state: 'approved' } };
    only('board.queue-approves');
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const t = await tip('Approved by you');
    expect(t.textContent).toContain('Only a move you make yourself counts');
  });

  it('board.changed-since-approved points at Approve when the card changed after approval', async () => {
    approvals = { [board.cards[0]!.id]: { at: now, state: 'changed' } };
    only('board.changed-since-approved');
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const t = await tip('Changed after you approved it');
    expect(t.textContent).toContain('approve it again');
  });

  it('a board without roles shows none of the queue tips', async () => {
    board = { ...board, roles: undefined };
    approvals = { [board.cards[0]!.id]: { at: now, state: 'approved' }, [board.cards[1]!.id]: { at: now, state: 'changed' } };
    useSettings.setState({ settings: Settings.parse({ ...structuredClone(fxSettings), ui: { ...fxSettings.ui, tipsSeen: TIP_IDS.filter((t) => !['board.not-approved', 'board.queue-approves', 'board.changed-since-approved'].includes(t)) } }) });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    await noTip();
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    await noTip();
  });

  it('board.autopilot-next points at the "Next" chip of the queue card Autopilot starts first', async () => {
    autopilot = { ...autopilot, enabled: true, next: board.cards[0]!.id, eligible: 1 };
    only('board.autopilot-next');
    render(<Harness />);
    const t = await tip('Starts next');
    expect(t.textContent).toContain('as soon as a slot is free and your plan allows it');
  });

  it('board.autopilot-next stays away while paused or when the project is not trusted (the chip shows, nothing starts)', async () => {
    autopilot = { ...autopilot, enabled: true, next: board.cards[0]!.id, holding: 'untrusted', eligible: 1 };
    only('board.autopilot-next');
    render(<Harness />);
    await waitFor(() => expect(within(column(/^Approved/)).getByText('Next')).toBeTruthy());
    await noTip();
    act(() => useAutopilot.getState().apply({ paused: true, boards: [{ boardId: 'art-b', ...autopilot, holding: 'paused' }] }));
    await noTip();
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', ...autopilot, holding: 'no_slot' }] }));
    expect(await tip('Starts next')).toBeTruthy();
  });

  for (const [holding, line] of [
    ['usage_ceiling', 'Holding: plan usage above 80%'],
    ['no_slot', 'Next: Fix login · waiting for a free slot'],
    ['gate_reserve', 'Next: Fix login · keeping a slot free for work being verified'],
    ['untrusted', 'Holding: the project is not trusted'],
  ] as const) {
    it(`board.autopilot-holding points at the state line when it reads "${line}"`, async () => {
      autopilot = { ...autopilot, enabled: true, holding, eligible: 1, ...(holding === 'untrusted' ? {} : { next: board.cards[0]!.id }) };
      only('board.autopilot-holding');
      render(<Harness />);
      const t = await tip('Waiting, not stuck');
      expect(screen.getByTestId('autopilot-line').textContent).toBe(line);
      expect(screen.getByTestId('autopilot-line').getAttribute('role')).toBe('status');
      expect(t.textContent).toContain('It starts again on its own when that changes');
    });
  }

  it('board.autopilot-holding stays away while the line reads "starting", "Paused" or "nothing to start"', async () => {
    autopilot = { ...autopilot, enabled: true, next: board.cards[0]!.id, eligible: 1 };
    only('board.autopilot-holding');
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('autopilot-line').textContent).toBe('Next: Fix login · starting'));
    await noTip();
    // Paused everywhere, while main's last status for this board still names a governor reason.
    act(() => useAutopilot.getState().apply({ paused: true, boards: [{ boardId: 'art-b', ...autopilot, holding: 'usage_ceiling' }] }));
    expect(screen.getByTestId('autopilot-line').textContent).toBe('Paused · next: Fix login');
    // Paused, the Next chip promises no start: it points at the state line instead.
    const chip = within(column(/^Approved/)).getByText('Next');
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)!.textContent).toBe(NEXT_CHIP_HELD_TIP);
    await noTip();
    act(() => useAutopilot.getState().apply({ paused: false, boards: [{ boardId: 'art-b', enabled: true, holding: 'nothing_eligible', eligible: 0, waiting: 0, unapproved: 2, running: 0, startsToday: 0 }] }));
    expect(screen.getByTestId('autopilot-line').textContent).toBe('2 cards are not approved by a person');
    await noTip();
  });

  it('a board with Autopilot off shows neither Autopilot tip', async () => {
    autopilot = { ...autopilot, enabled: false, next: board.cards[0]!.id, holding: 'usage_ceiling', eligible: 1 };
    useSettings.setState({ settings: Settings.parse({ ...structuredClone(fxSettings), ui: { ...fxSettings.ui, tipsSeen: TIP_IDS.filter((t) => t !== 'board.autopilot-next' && t !== 'board.autopilot-holding') } }) });
    render(<Harness />);
    const sw = await screen.findByRole('switch', { name: /Autopilot/ });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText('Next')).toBeNull();
    await noTip();
  });

  it('board.roles points at the first role select when Columns opens on a board with roles', async () => {
    only('board.roles');
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    const dialog = await screen.findByRole('dialog', { name: 'Columns and properties' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Columns' }));
    const t = await tip('Column roles');
    expect(t.textContent).toContain('Approvals, Blocked by and Autopilot use them');
  });

  it('board.roles stays away from a board whose columns have no role', async () => {
    board = { ...board, roles: { done: [] } };
    only('board.roles');
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    const dialog = await screen.findByRole('dialog', { name: 'Columns and properties' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Columns' }));
    await noTip();
  });
});

describe('GitHub issues as cards (kanban-boards.md › Sources)', () => {
  const status = (patch: Partial<CommandOutput<'issues.status'>> = {}): CommandOutput<'issues.status'> => ({ boardId: 'art-b', sources: 1, issues: 0, changedCards: [], importedCards: [], syncing: false, ...patch });

  it('Sources adds a GitHub Issues source with the suggested label oide, as a set_sources operation', async () => {
    issueStatus = status({ sources: 0, reason: 'no-source' });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Sources' }));
    expect((screen.getByRole('textbox', { name: 'Label' }) as HTMLInputElement).value).toBe('oide');
    // The queue column is not offered.
    expect(within(screen.getByRole('combobox', { name: 'Into column' })).queryByRole('option', { name: 'Approved' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add GitHub Issues source' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide' }] }]));
    expect(board.sources).toEqual([{ kind: 'github-issues', label: 'oide' }]);
    await waitFor(() => expect(screen.getByRole('list', { name: 'Sources' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Remove the source for oide' }));
    await waitFor(() => expect(calls.at(-1)).toEqual([{ op: 'set_sources', sources: [] }]));
  });

  it('Sources is disabled with the reason when gh is missing', async () => {
    issueStatus = status({ sources: 0, reason: 'gh-missing' });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Sources' }));
    await waitFor(() => expect(screen.getByText(/GitHub CLI \(gh\) is not installed or not signed in/)).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Add GitHub Issues source' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the header shows Sync now and "12 issues · synced 3m ago"; Sync now asks main', async () => {
    board = { ...board, sources: [{ kind: 'github-issues', label: 'oide' }] };
    issueStatus = status({ issues: 12, last: { at: Date.now() - 3 * 60_000, outcome: 'ok', added: 0, changed: 0, closed: 0, open: 12 } });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('12 issues · synced 3m ago')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(issueCalls.some(([c]) => c === 'issues.sync')).toBe(true));
  });

  it('the header says why a board does not sync', async () => {
    board = { ...board, sources: [{ kind: 'github-issues', label: 'oide' }] };
    issueStatus = status({ reason: 'untrusted' });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText(/not syncing: The project is not trusted/)).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the card panel shows the Issue link and Refresh from issue for a card oIDE imported', async () => {
    let n = 100;
    const out = applyBoardOps(
      board,
      [
        { op: 'add_property', name: 'Issue', type: 'url' },
        { op: 'add_card', title: 'From GitHub', column: 'Proposed', body: 'Imported from https://github.com/o/r/issues/7 · opened by @octo\n\nHello', props: { Issue: 'https://github.com/o/r/issues/7' } },
      ],
      { author: 'oide', newId: (p) => `${p}_${++n}` },
    );
    board = out.board;
    const cardId = out.results[1]!.cardId!;
    issueStatus = status({ issues: 1, importedCards: [cardId], changedCards: [cardId] });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'From GitHub' }));
    const section = await screen.findByRole('region', { name: 'GitHub issue' });
    expect(within(section).getByRole('link', { name: '#7 in o/r' }).getAttribute('href')).toBe('https://github.com/o/r/issues/7');
    expect(within(section).getByText(/changed on GitHub/)).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Refresh from issue' }));
    await waitFor(() => expect(issueCalls).toContainEqual(['issues.refreshCard', { boardId: 'art-b', cardId }]));
  });

  describe('Stop the agent working on this card?', () => {
    const closeFixLogic = async (agents: Array<{ id: string; title: string; autopilot: boolean }>) => {
      const card = board.cards.find((c) => c.title === 'Fix login')!;
      closedNext = [{ cardId: card.id, cardTitle: 'Fix login', how: 'moved', column: "Won't do", agents }];
      render(<Harness />);
      const el = screen.getByRole('button', { name: 'Fix login' });
      el.focus();
      // Alt+ArrowRight moves it one column; main's answer says the move closed the card.
      fireEvent.keyDown(el, { key: 'ArrowRight', altKey: true });
      return await screen.findByRole('dialog', { name: /^Stop the agents? working on/ });
    };

    it('with an Autopilot agent on the card, Stop has focus and stops it; the worktree stays (no other call)', async () => {
      const dialog = await closeFixLogic([{ id: 'a1', title: 'Login agent', autopilot: true }]);
      expect(dialog.textContent).toContain("\"Fix login\" is in Won't do");
      expect(dialog.textContent).toContain('Login agent');
      expect(dialog.textContent).toContain('Stopping keeps its worktree; discard it from the Agents screen when you are done with it.');
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Stop' })));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
      await waitFor(() => expect(stopCalls).toEqual([{ agentId: 'a1', boardId: 'art-b', cardId: board.cards.find((c) => c.title === 'Fix login')!.id, cardTitle: 'Fix login' }]));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Stop the agent/ })).toBeNull());
    });

    it('without Autopilot, Keep has focus and closing it (Keep or Esc) stops nothing', async () => {
      const dialog = await closeFixLogic([{ id: 'a1', title: 'Login agent', autopilot: false }]);
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Keep' })));
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Stop the agent/ })).toBeNull());
      expect(stopCalls).toEqual([]);
    });

    it('says "agents" and "these cards" when several agents work on it, and Keep stops nothing', async () => {
      const dialog = await closeFixLogic([
        { id: 'a1', title: 'Login agent', autopilot: false },
        { id: 'a2', title: 'Second agent', autopilot: false },
      ]);
      expect(within(dialog).getByRole('heading', { name: 'Stop the agents working on these cards?' })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keep' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(stopCalls).toEqual([]);
    });
  });
});

describe('Autopilot readiness (autopilot.md › Setup)', () => {
  const trusted = () => useProjects.setState({ list: [{ id: 'oide', name: 'oide', path: '/p/oide', trusted: true, createdAt: 1 }], loaded: true });
  const station = (id: string) => document.querySelector(`[data-station="${id}"]`) as HTMLElement;

  it('a trusted project with a default board: "Ready: n of 11" opens the panel, which names what is missing', async () => {
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    trusted();
    checksInfo = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'a'.repeat(64), exists: true, errors: [] };
    render(<Harness />);
    // Missing: the two queued cards have no acceptance criteria, and the checks are not accepted.
    const link = await screen.findByTestId('readiness-link');
    await waitFor(() => expect(link.textContent).toBe('Ready: 9 of 11'));
    fireEvent.click(link);
    const panel = await screen.findByTestId('readiness-panel');
    expect(within(panel).getAllByRole('listitem').map((li) => li.getAttribute('data-station'))).toEqual(['project', 'board', 'cards', 'checks', 'gate', 'human-paths', 'landing', 'merge', 'main-ci', 'accounts', 'limits']);
    expect(station('cards').getAttribute('data-state')).toBe('missing');
    expect(station('landing').textContent).toContain('Manual: you open pull requests or merge by hand');
    expect(station('human-paths').textContent).toContain('2 built in · 0 for every project · 1 in this project');
    // One sign-in only: ready, nothing to choose.
    expect(station('accounts').getAttribute('data-state')).toBe('ready');
    expect(station('accounts').textContent).toContain('Claude Code · Default: the only sign-in');
    expect(within(station('accounts')).queryByRole('button')).toBeNull();

    // Accept: main is asked (it confirms natively), and the panel reads the checks again without reopening.
    fireEvent.click(within(station('checks')).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(station('checks').getAttribute('data-state')).toBe('ready'));
    expect(acceptCalls).toEqual([{ projectId: 'oide', hash: 'a'.repeat(64) }]);
    expect(within(panel).getByRole('status').textContent).toContain('Ready: 10 of 11');
    expect(station('main-ci').textContent).toContain('main is green: a failing run becomes a card');

    // A setting changed elsewhere shows at once.
    const s = Settings.parse(fxSettings);
    s.agents.verification.checks = false;
    act(() => useSettings.setState({ settings: s }));
    expect(station('gate').getAttribute('data-state')).toBe('missing');
    expect(screen.getByTestId('readiness-link').textContent).toBe('Ready: 9 of 11');

    // Open the first one: the first queued card without criteria opens next to the panel.
    fireEvent.click(within(station('cards')).getByRole('button', { name: 'Open the first one' }));
    expect(await screen.findByRole('textbox', { name: 'Title' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Fix login');
    expect(screen.getByTestId('readiness-panel')).toBeTruthy();
  });

  it('opened from outside the board (the orchestrator, the Autopilot screen), the panel shows and is counted once', async () => {
    useSettings.setState({ settings: Settings.parse({ ...fxSettings, privacy: { usageAnalytics: true } }) });
    trusted();
    act(() => useReadinessPanel.getState().open('art-b', 'orchestrator'));
    render(<Harness />);
    expect(await screen.findByTestId('readiness-panel')).toBeTruthy();
    const opened = () => invoke.mock.calls.filter(([c, i]) => c === 'telemetry.track' && (i as { name?: string }).name === 'autopilot_readiness_opened').map(([, i]) => (i as { props: unknown }).props);
    await waitFor(() => expect(opened()).toEqual([{ from: 'orchestrator', ready: expect.any(Number) }]));
    act(() => useReadinessPanel.getState().open('art-b', 'orchestrator'));
    expect(opened()).toHaveLength(1);
  });

  it('Accounts: Choose… opens the pool picker inline; two accounts and Least usage save the pool, and the last member stays', async () => {
    const s = Settings.parse({ ...fxSettings, accounts: { defaultLabel: 'Default', list: [{ id: 'acc-work01', label: 'Work' }, { id: 'acc-home01', label: 'Personal' }], spawnDefault: 'acc-work01' } });
    useSettings.setState({ settings: s });
    useAccounts.setState({ usage: [{ accountId: 'acc-work01', label: 'Work', signedIn: 'yes', windows: [], tokensToday: 0 }, { accountId: 'acc-home01', label: 'Personal', signedIn: 'yes', windows: [{ window: 'five_hour', status: 'allowed', utilization: 0.3, seenAt: now }], tokensToday: 0 }] });
    trusted();
    act(() => useReadinessPanel.getState().open('art-b'));
    render(<Harness />);
    await waitFor(() => expect(station('accounts').textContent).toContain("Spawn's default: Work (Claude Code). 3 sign-ins available"));
    const choose = within(station('accounts')).getByRole('button', { name: 'Choose…' });
    fireEvent.click(choose);
    expect(choose.getAttribute('aria-expanded')).toBe('true');
    // Inline, not in Settings.
    expect(useRouter.getState().route.screen).toBe('artifacts');
    const box = (name: RegExp) => within(station('accounts')).getByRole('checkbox', { name }) as HTMLInputElement;
    const radio = (name: RegExp) => within(station('accounts')).getByRole('radio', { name }) as HTMLInputElement;
    expect(box(/^Work/).checked).toBe(true);
    expect(box(/^Personal/).checked).toBe(false);
    expect(station('accounts').textContent).toContain('30% used');
    // One member: Round robin and Least usage wait for a second, and the only member can't be unchecked.
    expect(radio(/^Least usage/).disabled).toBe(true);
    expect(radio(/^Round robin/).disabled).toBe(true);
    expect(box(/^Work/).disabled).toBe(true);

    fireEvent.click(box(/^Personal/));
    await waitFor(() => expect(radio(/^Least usage/).disabled).toBe(false));
    fireEvent.click(radio(/^Least usage/));
    await waitFor(() => expect(station('accounts').textContent).toContain('Least usage over Work, Personal (Claude Code)'));
    expect(settingsPatches.at(-1)).toEqual({ agents: { autopilot: { pool: [{ provider: 'claude', account: 'acc-work01' }, { provider: 'claude', account: 'acc-home01' }], pick: 'least_usage' } } });
    expect(useSettings.getState().settings!.agents.autopilot).toMatchObject({ pick: 'least_usage', pool: [{ provider: 'claude', account: 'acc-work01' }, { provider: 'claude', account: 'acc-home01' }] });
    expect(station('accounts').textContent).toContain('Usage: Personal 30%');

    // Unchecking down to one goes back to Spawn's default; the last one is refused.
    fireEvent.click(box(/^Work/));
    await waitFor(() => expect(box(/^Work/).checked).toBe(false));
    expect(settingsPatches.at(-1)).toEqual({ agents: { autopilot: { pool: [{ provider: 'claude', account: 'acc-home01' }], pick: 'spawn_default' } } });
    const before = settingsPatches.length;
    expect(box(/^Personal/).disabled).toBe(true);
    fireEvent.click(box(/^Personal/));
    expect(settingsPatches.length).toBe(before);
    expect(box(/^Personal/).checked).toBe(true);

    // Edit in Settings opens Settings › Agents › Autopilot.
    fireEvent.click(within(station('accounts')).getByRole('button', { name: 'Edit in Settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'autopilot', from } });
  });

  it('Accounts: signed out offers Sign in (the sign-in terminal); no CLI leads to its settings; the count follows', async () => {
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    trusted();
    act(() => useReadinessPanel.getState().open('art-b'));
    render(<Harness />);
    await waitFor(() => expect(station('accounts').getAttribute('data-state')).toBe('ready'));
    const count = () => Number(/^Ready: (\d+) of 11$/.exec(screen.getByTestId('readiness-link').textContent ?? '')?.[1]);
    const before = count();

    act(() => useAccounts.setState({ usage: [{ accountId: 'default', label: 'Default', signedIn: 'no', windows: [], tokensToday: 0 }] }));
    expect(station('accounts').getAttribute('data-state')).toBe('missing');
    expect(count()).toBe(before - 1);
    fireEvent.click(within(station('accounts')).getByRole('button', { name: 'Sign in' }));
    const { groups, sessions } = useTerminals.getState();
    expect(sessions[groups[SIGN_IN_GROUP]!.active!]).toMatchObject({ kind: 'signin', account: 'default', title: 'Default' });
    act(() => useTerminals.getState().closeWhere((t) => t.group === SIGN_IN_GROUP));

    act(() => useCli.setState({ info: CliInfo.parse({ found: false }) }));
    expect(station('accounts').textContent).toContain('The Claude Code CLI is not found');
    fireEvent.click(within(station('accounts')).getByRole('button', { name: 'Install…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'cli', from } });
    // Back returns to the board, the panel still open.
    expect(useRouter.getState().back.at(-1)).toMatchObject({ screen: 'artifacts', params: { artifactId: 'art-b', open: true } });
    expect(useReadinessPanel.getState().boardId).toBe('art-b');
  });

  it('Accounts: a pool whose accounts were removed reads Missing and says why', async () => {
    const s = Settings.parse({ ...fxSettings, agents: { ...fxSettings.agents, autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-gone01' }, { provider: 'codex' }] } } });
    useSettings.setState({ settings: s });
    trusted();
    act(() => useReadinessPanel.getState().open('art-b'));
    render(<Harness />);
    await waitFor(() => expect(station('accounts').getAttribute('data-state')).toBe('missing'));
    expect(station('accounts').textContent).toContain('Round robin has no member left: the account you chose was removed in Settings › Claude Code › Accounts and Codex is no longer found.');

    // Recoverable from the station: the picker shows Round robin as saved, stranded with one sign-in, and Use Spawn's default clears it.
    fireEvent.click(within(station('accounts')).getByRole('button', { name: 'Choose…' }));
    const rr = within(station('accounts')).getByRole('radio', { name: /^Round robin/ }) as HTMLInputElement;
    expect(rr.checked).toBe(true);
    expect(rr.disabled).toBe(true);
    expect(station('accounts').textContent).toContain('Round robin has only one of your chosen sign-ins left.');
    fireEvent.click(within(station('accounts')).getByRole('button', { name: "Use Spawn's default" }));
    await waitFor(() => expect(station('accounts').getAttribute('data-state')).toBe('ready'));
    expect(settingsPatches.at(-1)).toEqual({ agents: { autopilot: { pool: [{ provider: 'claude', account: 'default' }], pick: 'spawn_default' } } });
    expect(station('accounts').textContent).toContain('Claude Code · Default: the only sign-in');
  });

  it.each([
    ['Cancel in main: no error', '[declined] The checks were not accepted.', []],
    ['an untrusted project: the error says so', '[forbidden] Trust the project first.', ["Couldn't accept the checks: Trust the project first."]],
  ])('checks not accepted stay missing, and Accept can be pressed again. %s', async (_name, refusal, errors) => {
    useUi.setState({ toasts: [] });
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    trusted();
    acceptRefusal = refusal;
    checksInfo = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'a'.repeat(64), exists: true, errors: [] };
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('readiness-link'));
    await screen.findByTestId('readiness-panel');
    const accept = () => within(station('checks')).getByRole('button', { name: 'Accept' }) as HTMLButtonElement;
    await waitFor(() => expect(accept()).toBeTruthy());
    fireEvent.click(accept());
    expect(accept().disabled).toBe(true);
    await waitFor(() => expect(accept().disabled).toBe(false));
    expect(acceptCalls).toHaveLength(1);
    expect(station('checks').getAttribute('data-state')).toBe('missing');
    expect(useUi.getState().toasts.map((t) => [t.level, t.message])).toEqual(errors.map((e) => ['error', e]));
  });

  it('checks accepted but no setup and no lockfile: the Checks station is missing and says why', async () => {
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    trusted();
    checksInfo = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'a'.repeat(64), exists: true, errors: [], setup: { kind: 'none', reason: 'no-lockfile' } };
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('readiness-link'));
    await screen.findByTestId('readiness-panel');
    await waitFor(() => expect(station('checks').getAttribute('data-state')).toBe('missing'));
    expect(station('checks').textContent).toContain('No setup: checks run in worktrees without dependencies, so they may fail on main for no reason.');
    fireEvent.click(within(station('checks')).getByRole('button', { name: 'Set a setup command…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'setup', projectId: 'oide', from } });

    // With the lockfile install the station is ready, and the command reads in the code font.
    checksInfo = { ...checksInfo, setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' } };
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(station('checks').getAttribute('data-state')).toBe('ready'));
    expect(station('checks').textContent).toContain('Worktrees install with pnpm install --frozen-lockfile (from pnpm-lock.yaml)');
    expect(station('checks').querySelector('code')?.textContent).toBe('pnpm install --frozen-lockfile');
  });

  it('after 3 setups the Checks station says how long an agent setup typically takes, and suggests warm worktrees', async () => {
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    trusted();
    // What main answers once 3 setups of the project were kept (setup:typical:<projectId>, median 6 min).
    checksInfo = {
      checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }],
      trusted: true,
      accepted: true,
      hash: 'a'.repeat(64),
      exists: true,
      errors: [],
      setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' },
      setupTypical: { ms: 6 * 60_000, n: 3, warm: false },
    };
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('readiness-link'));
    await screen.findByTestId('readiness-panel');
    await waitFor(() => expect(station('checks').textContent).toContain('Setup takes about 6 min per agent.'));
    expect(station('checks').getAttribute('data-state')).toBe('ready');
    expect(station('checks').textContent).toContain('Warm worktrees are off: keeping finished worktrees ready (Settings › Projects)');
  });

  it('actions open the right place: Settings on the block (Back reopens the board), or Columns and properties', async () => {
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    useProjects.setState({ list: [{ id: 'oide', name: 'oide', path: '/p/oide', trusted: false, createdAt: 1 }], loaded: true });
    act(() => useReadinessPanel.getState().open('art-b'));
    render(<Harness />);
    fireEvent.click(within(station('project')).getByRole('button', { name: 'Trust this project…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project', projectId: 'oide', from } });
    expect(useRouter.getState().back.at(-1)).toEqual({ screen: 'artifacts', params: { artifactId: 'art-b', open: true } });
    expect(useReadinessPanel.getState().boardId).toBe('art-b');

    fireEvent.click(within(station('limits')).getByRole('button', { name: 'Edit…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'autopilot', from } });

    // Trusting the project (in Settings) shows here at once.
    act(() => trusted());
    expect(station('project').getAttribute('data-state')).toBe('ready');

    const noRoles = { ...board, roles: { done: [] } } as KanbanBoard;
    board = noRoles;
    cleanup();
    render(<Harness />);
    fireEvent.click(within(station('board')).getByRole('button', { name: 'Set roles…' }));
    expect(await screen.findByRole('dialog', { name: 'Columns and properties' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Columns' }).getAttribute('aria-selected')).toBe('true');
  });

  describe('the way to the project setup list', () => {
    /** All five parts of the setup list done: trust, dependencies, checks, how work lands, and this board with its queue. */
    const allDone = () => {
      const s = Settings.parse(fxSettings);
      s.agents.landing.mode = { oide: 'manual' };
      useSettings.setState({ settings: s });
      trusted();
      checksInfo = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'a'.repeat(64), exists: true, errors: [], setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' } };
      artifactList = [meta()];
    };
    const goOn = () => screen.queryByRole('button', { name: 'Go on with project setup' });
    const openPanel = () => {
      act(() => useReadinessPanel.getState().open('art-b'));
      render(<BoardOrSettings />);
    };

    it('no note with all five parts done; it shows between the count and the stations once one is not', async () => {
      allDone();
      openPanel();
      await waitFor(() => expect(station('checks').getAttribute('data-state')).toBe('ready'));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.get', { id: 'art-b' }));
      await act(async () => undefined);
      expect(goOn()).toBeNull();

      const s = structuredClone(useSettings.getState().settings!);
      s.agents.landing.mode = {};
      act(() => useSettings.setState({ settings: s }));
      const note = screen.getByTestId('project-setup-note');
      expect(note.textContent).toContain('oide is not fully set up');
      const panel = screen.getByTestId('readiness-panel');
      const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(before(within(panel).getByRole('status'), note)).toBe(true);
      expect(before(note, within(panel).getByRole('list', { name: 'Stations' }))).toBe(true);
    });

    it('a project without a board that has a queue is not fully set up', async () => {
      allDone();
      artifactList = [];
      openPanel();
      expect(await screen.findByTestId('project-setup-note')).toBeTruthy();
    });

    it('says nothing while the parts are read, and nothing on a board whose project is not open', async () => {
      allDone();
      checksInfo = null;
      openPanel();
      await act(async () => undefined);
      expect(goOn()).toBeNull();
      act(() => useProjects.setState({ list: [], loaded: true }));
      expect(goOn()).toBeNull();
    });

    it('its button opens the setup list, a hidden one too, and Back to the board returns with the panel open', async () => {
      Element.prototype.scrollIntoView = () => undefined;
      allDone();
      checksInfo = { ...checksInfo!, accepted: false };
      useSettings.setState((s) => ({ settings: { ...s.settings!, privacy: { ...s.settings!.privacy, usageAnalytics: true } } }));
      act(() => useSetupListHidden.getState().setHidden('oide', true));
      openPanel();
      await screen.findByTestId('project-setup-note');
      fireEvent.click(goOn()!);
      expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project-setup', projectId: 'oide', from } });
      expect(invoke).toHaveBeenCalledWith('telemetry.track', { type: 'event', name: 'autopilot_readiness_action', props: { station: 'project-setup' } });
      expect(await screen.findByRole('heading', { name: 'Set up oide' })).toBeTruthy();
      await waitFor(() => expect(document.activeElement?.id).toBe('settings-project-setup-oide'));

      fireEvent.click(screen.getByRole('button', { name: 'Back to the board' }));
      expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-b', open: true } });
      expect(await screen.findByTestId('readiness-panel')).toBeTruthy();
    });
  });

  it('Columns and properties opens the panel too', async () => {
    useSettings.setState({ settings: Settings.parse(fxSettings) });
    trusted();
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Columns and properties' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Autopilot readiness…' }));
    expect(await screen.findByTestId('readiness-panel')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Columns and properties' })).toBeNull();
  });
});

describe('Start triage under the plan column (kanban-boards.md › Triage proposed cards)', () => {
  const startTriage = (col: HTMLElement) => within(col).queryByRole('button', { name: /^(Start triage|Triaging…)/ });
  const propose = (titles: string[], into = 'Proposed') => {
    board = applyBoardOps(board, titles.map((title) => ({ op: 'add_card' as const, title, column: into })), { author: 'user' }).board;
  };

  it('shows under the plan column only: Proposed on a default board, never under the queue, in progress, in review or done', () => {
    render(<Harness />);
    expect(startTriage(column(/^Proposed,/))).not.toBeNull();
    for (const name of [/^Approved,/, /^In progress,/, /^In review,/, /^Shipped,/, /^Won't do,/]) expect(startTriage(column(name))).toBeNull();
    expect(screen.getAllByRole('button', { name: /^(Start triage|Triaging…)/ })).toHaveLength(1);
  });

  it('follows the plan column when it is renamed and moved, not its name', () => {
    const proposed = board.columns[0]!.id;
    board = applyBoardOps(board, [{ op: 'update_column', column: proposed, name: 'Inbox' }, { op: 'move_column', column: proposed, index: 1 }], { author: 'user' }).board;
    propose(['Idea'], 'Inbox');
    render(<Harness />);
    expect(board.columns.map((c) => c.name).slice(0, 2)).toEqual(['Approved', 'Inbox']);
    const button = startTriage(column(/^Inbox,/))!;
    expect(button).not.toBeNull();
    expect(button.textContent).toBe('Start triage of 1 card in Inbox');
    expect(startTriage(column(/^Approved,/))).toBeNull();
    expect(screen.getAllByRole('button', { name: /^(Start triage|Triaging…)/ })).toHaveLength(1);
  });

  it('is disabled with the reason when the plan column is empty', () => {
    render(<Harness />);
    const button = startTriage(column(/^Proposed,/)) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('No cards in Proposed to triage.');
  });

  it('a click asks main for the board and selects the new conversation in the Agent panel; Triaging… then opens it without a second start', async () => {
    propose(['Idea', 'Another idea']);
    useArtifactFeedback.setState({ panelOpen: false });
    useUi.setState({ toasts: [] });
    render(<Harness />);
    const button = screen.getByRole('button', { name: 'Start triage of 2 cards in Proposed' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    // Keyboard-reachable: a real, enabled button in the tab order.
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(triageCalls).toEqual([{ id: 'art-b' }]));
    await waitFor(() => expect(useArtifactFeedback.getState().conversation['art-b']).toBe('a-tri-p'));
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    expect(useAgents.getState().byId['a-tri-p']?.boardTriage).toBe(true);
    expect(useUi.getState().toasts.some((t) => t.message === 'The triage agent is reading the proposed cards…')).toBe(true);
    const live = await screen.findByRole('button', { name: 'Triaging…' });
    act(() => useArtifactFeedback.setState({ panelOpen: false, conversation: {} }));
    fireEvent.click(live);
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    expect(useArtifactFeedback.getState().conversation['art-b']).toBe('a-tri-p');
    expect(triageCalls).toHaveLength(1);
  });

  it('a proposed triage started elsewhere reads Triaging… and opens it; an approved-cards triage does not count', async () => {
    propose(['Idea']);
    const agent = (id: string, title: string) => AgentSummary.parse({ id, projectId: 'oide', title, status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', artifactId: 'art-b', boardTriage: true, createdAt: now, updatedAt: now });
    useAgents.setState({ byId: { 'a-tri': agent('a-tri', 'Triage: 3 approved cards') } });
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Start triage of 1 card in Proposed' })).toBeTruthy();
    act(() => useAgents.setState({ byId: { 'a-tri': agent('a-tri', 'Triage: 3 approved cards'), 'a-other': agent('a-other', 'Triage: 1 proposed card') } }));
    fireEvent.click(screen.getByRole('button', { name: 'Triaging…' }));
    expect(useArtifactFeedback.getState().conversation['art-b']).toBe('a-other');
    expect(triageCalls).toHaveLength(0);
  });

  it("main's refusal shows as an error toast with its message", async () => {
    propose(['Idea']);
    triageRefusal = '[busy] "Triage: 1 proposed card" is already triaging the proposed cards of Product Backlog.';
    useUi.setState({ toasts: [] });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Start triage of 1 card in Proposed' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.level === 'error' && t.message === '"Triage: 1 proposed card" is already triaging the proposed cards of Product Backlog.')).toBe(true));
    expect(screen.getByRole('button', { name: 'Start triage of 1 card in Proposed' })).toBeTruthy();
  });
});

describe('Plan with an agent (kanban-boards.md)', () => {
  it('flags queued cards without acceptance criteria with a quiet No criteria chip', async () => {
    board = applyBoardOps(
      board,
      [
        { op: 'add_card', title: 'Ready to build', column: 'Approved', body: '## Acceptance criteria\n\n- [ ] It works' },
        { op: 'add_card', title: 'Just an idea', column: 'Proposed' },
      ],
      { author: 'user' },
    ).board;
    render(<Harness />);
    const approved = column(/^Approved, 3 cards/);
    const chips = within(approved).getAllByText('No criteria');
    expect(chips).toHaveLength(2);
    expect(tipOf(chips[0]!)).toContain('No criteria: the reviewer can only guess.');
    const ready = within(approved).getByRole('button', { name: 'Ready to build' }).closest('li')!;
    expect(within(ready as HTMLElement).queryByText('No criteria')).toBeNull();
    // Only the queue: a proposed card is not judged yet.
    expect(within(column(/^Proposed, 1 card/)).queryByText('No criteria')).toBeNull();
  });

  it('Plan with an agent… starts the planning agent with the goal, and says where the cards land', async () => {
    render(<Harness />);
    // The header's button (the Agent panel's empty state has one too).
    const header = screen.getAllByRole('button', { name: 'Plan with an agent…' }).find((b) => !b.closest('aside'))!;
    fireEvent.click(header);
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    expect(dialog.textContent).toMatch(/adds cards to Proposed/);
    expect(dialog.textContent).toMatch(/Nothing reaches Approved or starts until you move it there/);
    // A top dialog's body has no padding: the form brings the description's px-5 inset and space above and below.
    const form = within(dialog).getByLabelText('Goal').closest('form')!;
    expect(form.className.split(' ')).toEqual(expect.arrayContaining(['px-5', 'pt-4', 'pb-5']));
    const start = within(dialog).getByRole('button', { name: 'Start planning' });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
    expect(within(dialog).getByRole('button', { name: '+ Artifact or file' })).toBeTruthy();
    fireEvent.click(start);
    await waitFor(() => expect(planCalls).toEqual([{ id: 'art-b', goal: 'Add SSO', context: [], source: 'header' }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Plan with an agent' })).toBeNull());
  });

  it("the Agent panel's empty state points whole features to Plan with an agent…, and its button opens the same dialog", async () => {
    render(<Harness />);
    const panel = screen.getByRole('complementary', { name: 'Agent' });
    expect(panel.textContent).toMatch(/Planning a new feature, fix or improvement\? Use Plan with an agent…: it reads the project and adds cards to Proposed/);
    expect(panel.textContent).toMatch(/For small changes to this board .* type below\./);
    expect(within(panel).getByLabelText('Message a new agent for this artifact').getAttribute('placeholder')).toBe('A small change to this board…');
    fireEvent.click(within(panel).getByRole('button', { name: 'Plan with an agent…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    expect(dialog.textContent).toMatch(/adds cards to Proposed/);
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(planCalls).toEqual([{ id: 'art-b', goal: 'Add SSO', context: [], source: 'agent_panel' }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Plan with an agent' })).toBeNull());
  });

  it("the header's Research… (beside Plan with an agent…, its label its name and tooltip) opens Research with an agent with the board as `from`", async () => {
    render(<Harness />);
    const actions = screen.getByTestId('artifact-header-actions');
    const research = within(actions).getByRole('button', { name: 'Research…' });
    expect(tipOf(research)).toBe('Research…');
    fireEvent.click(research);
    const dialog = await screen.findByRole('dialog', { name: 'Research with an agent' });
    expect(within(dialog).getByText(/Started on/).textContent).toContain('Product Backlog');
    // The board's project: no Project field.
    expect(within(dialog).queryByLabelText('Project')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Question'), { target: { value: 'Should we add SSO?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start research' }));
    await waitFor(() =>
      expect(researchCalls).toEqual([expect.objectContaining({ projectId: 'oide', question: 'Should we add SSO?', from: 'art-b', source: 'board_header', depth: 'thorough', context: [] })]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Research with an agent' })).toBeNull());
    // It writes a record, not cards: the board is not changed.
    expect(calls).toEqual([]);
  });

  it("the Agent panel's intro offers Research with an agent… for open questions, which opens the same dialog", async () => {
    render(<Harness />);
    const panel = screen.getByRole('complementary', { name: 'Agent' });
    expect(panel.textContent).toContain('Not sure yet what to build? Research with an agent… studies the question first and keeps what it finds in a record, not in cards.');
    fireEvent.click(within(panel).getByRole('button', { name: 'Research with an agent…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Research with an agent' });
    fireEvent.change(within(dialog).getByLabelText('Question'), { target: { value: 'Should we add SSO?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start research' }));
    await waitFor(() => expect(researchCalls).toEqual([expect.objectContaining({ from: 'art-b', source: 'board_panel' })]));
  });

  it('plans alongside an idle or working chat: no busy, both stay live, the Agent panel selects the plan and the dialog says the chat keeps going', async () => {
    const chat = (
      id: string,
      status: AgentSummary['status'],
      title = 'Add a Shipped column',
      createdAt = now - 1000,
    ) =>
      AgentSummary.parse({
        id,
        projectId: 'oide',
        title,
        status,
        mode: 'default',
        model: 'sonnet',
        workIn: 'artifact-folder',
        artifactId: 'art-b',
        createdAt,
        updatedAt: now,
      });
    useUi.setState({ toasts: [] });
    useArtifactFeedback.getState().reset();
    useAgents.setState({ byId: { chat: chat('chat', 'running') } });
    render(<Harness />);
    const openDialog = async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Plan with an agent/ }).find((b) => !b.closest('aside'))!);
      const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
      fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
      return dialog;
    };
    // Working: no Stop and plan, no replace warning; it keeps going.
    let dialog = await openDialog();
    expect(dialog.textContent).toContain(
      'Add a Shipped column keeps going. Switch between conversations at the top of the Agent panel.',
    );
    expect(dialog.textContent).not.toMatch(/still working|Stop and plan/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() =>
      expect(planCalls).toEqual([{ id: 'art-b', goal: 'Add SSO', context: [], source: 'header' }]),
    );
    await waitFor(() =>
      expect(useUi.getState().toasts.some((t) => /Your other conversations keep going/.test(t.message))).toBe(
        true,
      ),
    );
    // Both live; the earlier one keeps its state; the panel selects the planning one.
    expect(useAgents.getState().byId.chat?.status).toBe('running');
    expect(useAgents.getState().byId['a-plan']).toBeTruthy();
    expect(useArtifactFeedback.getState().conversation['art-b']).toBe('a-plan');
    const tabs = await within(screen.getByRole('tablist', { name: 'Conversations' })).findAllByRole('tab');
    expect(tabs.map((t) => [t.textContent?.replace(/,.*/, ''), t.getAttribute('aria-selected')])).toEqual([
      ['Add a Shipped column', 'false'],
      ['Plan: Add SSO', 'true'],
    ]);

    // At the cap (3 live): the dialog names the cap and one to end before Start, which is off.
    planCalls.length = 0;
    act(() =>
      useAgents.setState({
        byId: {
          chat: chat('chat', 'running'),
          idle: chat('idle', 'ready-for-review', 'Sort the cards', now - 500),
          'a-plan': chat('a-plan', 'running', 'Plan: Add SSO', now),
        },
      }),
    );
    dialog = await openDialog();
    expect(dialog.textContent).toMatch(
      /already has 3 live conversations, the most at once\. End one first \("Sort the cards", for example\)/,
    );
    expect(
      (within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(planCalls).toEqual([]);
  });

  it('takes screenshots pasted into the goal (removable; text still pastes) and sends them with the plan', async () => {
    render(<Harness />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Plan with an agent…' }).find((b) => !b.closest('aside'))!);
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    const goal = within(dialog).getByLabelText('Goal') as HTMLTextAreaElement;
    expect(dialog.textContent).toContain('Paste a screenshot');
    expect(within(dialog).getByRole('button', { name: 'Add image' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Sketch' }).parentElement!.previousElementSibling).toBe(within(dialog).getByRole('button', { name: 'Add image' }));
    // Plain text: the paste is not taken over, so the text box inserts it.
    expect(fireEvent.paste(goal, { clipboardData: { files: [], types: ['text/plain'], getData: () => 'Fix this' } })).toBe(true);
    const png = (name: string) => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])], name, { type: 'image/png' });
    expect(fireEvent.paste(goal, { clipboardData: { files: [png('a.png')], types: ['Files'] } })).toBe(false);
    const tray = await within(dialog).findByRole('list', { name: 'Attachments' });
    expect(tray.textContent).toContain('a.png');
    // Removable.
    fireEvent.click(within(tray).getByRole('button', { name: 'Remove a.png' }));
    await waitFor(() => expect(within(dialog).queryByRole('list', { name: 'Attachments' })).toBeNull());
    fireEvent.paste(goal, { clipboardData: { files: [png('b.png')], types: ['Files'] } });
    await within(dialog).findByRole('list', { name: 'Attachments' });
    fireEvent.change(goal, { target: { value: 'Fix this layout' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(planCalls).toHaveLength(1));
    expect(planCalls[0]).toEqual({
      id: 'art-b',
      goal: 'Fix this layout',
      context: [],
      source: 'header',
      attachments: [expect.objectContaining({ kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgoAAAAN', name: 'b.png' })],
    });
  });
});
describe('The board header (kanban-boards.md › The header)', () => {
  /** The same board, not in a project (a personal board): no Autopilot, no sync. */
  const personal = (): Detail => {
    const d = detailNow();
    const { projectId: _drop, ...rest } = d.meta;
    return { ...d, meta: ArtifactMeta.parse(rest) };
  };

  it('row 1 holds the title with one meta line and every action; the strip holds Autopilot, sync and flow', async () => {
    board = { ...board, sources: [{ kind: 'github-issues', label: 'oide' }] };
    issueStatus = { boardId: 'art-b', sources: 1, issues: 12, last: { at: Date.now() - 3 * 60_000, outcome: 'ok', added: 0, changed: 0, closed: 0, open: 12 }, changedCards: [], importedCards: [], syncing: false };
    boardFlow = { shipped: 14, medianLeadMs: 5 * 3_600_000, leadFrom: 'approval' };
    render(<Harness />);
    const row = screen.getByTestId('artifact-header-row');
    const heading = within(row).getByRole('heading', { name: 'Product Backlog' });
    expect(heading.getAttribute('title')).toBe('Product Backlog');
    // One meta line under the title; the flow line is not in it.
    expect(within(row).getByText('Board · oide · in the repo · v3 · 2 cards · last change by you just now', { exact: false })).toBeTruthy();
    const actions = screen.getByTestId('artifact-header-actions');
    for (const name of ['Search cards', 'Plan with an agent…', 'Research…', 'New card', 'Columns and properties', 'More actions for Product Backlog']) {
      expect(within(actions).getAllByRole('button', { name }).length + within(actions).queryAllByRole('searchbox', { name }).length).toBeGreaterThan(0);
    }
    // Columns and properties is an icon button: its name is its label, its tooltip says the same.
    const gear = within(actions).getByRole('button', { name: 'Columns and properties' });
    expect(gear.textContent).toBe('');
    expect(tipOf(gear)).toBe('Columns and properties');
    // Order on the right: Search, Plan with an agent…, Research…, New card, the gear, ⋯.
    const order = within(actions)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(order.filter((n) => n !== 'Search cards')).toEqual(['Plan with an agent…', 'Research…', 'New card', 'Columns and properties', 'More actions for Product Backlog']);
    const strip = screen.getByRole('group', { name: 'Board status' });
    expect(within(strip).getByRole('switch', { name: /Autopilot/ })).toBeTruthy();
    await waitFor(() => expect(within(strip).getByText('12 issues · synced 3m ago')).toBeTruthy());
    expect(within(strip).getByRole('button', { name: 'Sync now' })).toBeTruthy();
    expect((await within(strip).findByTestId('board-flow')).textContent).toBe('Last 30 days: 14 shipped · median 5 h from approval to merge');
    expect(within(row).queryByTestId('board-flow')).toBeNull();
    // Cut short, the flow line's text is its tooltip; its narrow stand-in carries it as its name.
    expect(screen.getByRole('img', { name: 'Last 30 days: 14 shipped · median 5 h from approval to merge' })).toBeTruthy();
    // Sync now's tooltip gives the sync line too (it hides on a narrow header).
    expect(within(strip).getByRole('button', { name: 'Sync now' }).getAttribute('title')).toMatch(/^12 issues · synced 3m ago\. /);
  });

  it('a board offers no export, so no Export video…', async () => {
    render(<Harness />);
    fireEvent.click(within(screen.getByTestId('artifact-header-actions')).getByRole('button', { name: 'More actions for Product Backlog' }));
    const items = within(await screen.findByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent ?? '');
    expect(items.length).toBeGreaterThan(0);
    expect(items.filter((t) => /Export|video/i.test(t))).toEqual([]);
  });

  it('a board with no project shows row 1 only', async () => {
    render(<BoardViewer detail={personal()} projectName="" onClose={() => undefined} onSaved={() => undefined} onRename={() => undefined} onDelete={() => undefined} />);
    expect(screen.getByRole('heading', { name: 'Product Backlog' })).toBeTruthy();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage.boardFlow', { id: 'art-b' }));
    expect(screen.queryByRole('group', { name: 'Board status' })).toBeNull();
    expect(screen.queryByRole('switch', { name: /Autopilot/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Columns and properties' })).toBeTruthy();
  });

  it('"/" focuses Search cards, also when a narrow header shows it as an icon button', async () => {
    const detach = keymap.attach(window);
    try {
      render(<Harness />);
      const field = screen.getByRole('searchbox', { name: 'Search cards' });
      // The icon button stands in for the field on a narrow header (CSS hides it on a wide one).
      expect(screen.getByRole('button', { name: 'Search cards' })).toBeTruthy();
      fireEvent.keyDown(document.body, { key: '/' });
      await waitFor(() => expect(document.activeElement).toBe(field));
      // Open, the field stays: its stand-in is gone until it is empty and loses focus.
      expect(screen.queryByRole('button', { name: 'Search cards' })).toBeNull();
      fireEvent.change(field, { target: { value: 'dark' } });
      act(() => field.blur());
      expect(screen.queryByRole('button', { name: 'Search cards' })).toBeNull();
      fireEvent.change(field, { target: { value: '' } });
      act(() => field.focus());
      act(() => field.blur());
      expect(screen.getByRole('button', { name: 'Search cards' })).toBeTruthy();
      // Typed into the field, "/" is text.
      act(() => field.focus());
      expect(fireEvent.keyDown(field, { key: '/' })).toBe(true);
    } finally {
      detach();
    }
  });
});

describe('On a phone (kanban-boards.md › On a phone)', () => {
  const media = (...on: string[]) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: on.includes(query), addEventListener: () => {}, removeEventListener: () => {} }));
  afterEach(() => void vi.unstubAllGlobals());
  const sheet = () => screen.getByRole('dialog', { name: 'Card' });
  const openMenu = (title: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
    return screen.getByRole('menu');
  };
  const tips = () => [...document.querySelectorAll('[role="tooltip"][data-open]')].map((t) => t.textContent);

  it('opens a card in a sheet with Delete and Close, and Close goes back to the board with the focus on the card', () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    const tile = screen.getByRole('button', { name: 'Fix login' });
    tile.focus();
    fireEvent.click(tile);
    for (const name of ['Column', 'Priority']) expect(within(sheet()).getByRole('combobox', { name })).toBeTruthy();
    for (const name of ['Description', 'Comments', 'Agents']) expect(within(sheet()).getByRole('region', { name })).toBeTruthy();
    expect(within(sheet()).getAllByRole('button', { name: 'Delete Fix login' })).toHaveLength(2);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(tile);
  });

  it('has the description after the properties and before the approval, and turning the phone keeps what is typed in it', async () => {
    let phone = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === TOUCH_QUERY || (query === PHONE_QUERY && phone),
      addEventListener: (_: string, l: () => void) => void listeners.add(l),
      removeEventListener: (_: string, l: () => void) => void listeners.delete(l),
    }));
    const turn = (upright: boolean) => {
      phone = upright;
      act(() => listeners.forEach((l) => l()));
    };
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    const panel = document.querySelector<HTMLElement>('[data-panel="artifacts.board-card"]')!;
    const order = () => within(panel).getAllByRole('region').map((r) => r.getAttribute('aria-label')).filter((n) => ['Description', 'Approval', 'Agents', 'Comments'].includes(n!));
    const description = () => within(panel).getByRole('region', { name: 'Description' });
    const priority = within(panel).getByRole('combobox', { name: 'Priority' });
    await within(panel).findByRole('region', { name: 'Approval' });
    expect(order()).toEqual(['Description', 'Approval', 'Agents', 'Comments']);
    expect(priority.compareDocumentPosition(description()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(within(description()).getByRole('button', { name: 'Edit' }));
    const text = within(panel).getByRole('textbox', { name: 'Description (Markdown)' }) as HTMLTextAreaElement;
    fireEvent.change(text, { target: { value: 'Half a thought' } });
    for (const upright of [false, true]) {
      turn(upright);
      expect(order()).toEqual(upright ? ['Description', 'Approval', 'Agents', 'Comments'] : ['Approval', 'Agents', 'Description', 'Comments']);
      expect(within(panel).getByRole('textbox', { name: 'Description (Markdown)' })).toBe(text);
      expect(text.value).toBe('Half a thought');
      expect(document.activeElement).toBe(text);
    }
  });

  it('asks before Close drops a comment that was typed', () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix login' }));
    fireEvent.change(within(sheet()).getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Half a thought' } });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Discard what you typed?' })).getByRole('button', { name: 'Keep editing' }));
    expect((within(sheet()).getByRole('textbox', { name: 'Add a comment' }) as HTMLTextAreaElement).value).toBe('Half a thought');
  });

  it('saves a title and a property still being typed when the card closes without a blur (Back)', async () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    board = applyBoardOps(board, [{ op: 'add_property', name: 'Owner', type: 'text' }], { author: 'user' }).board;
    render(<Harness />);
    for (const [name, value] of [['Title', 'Fix the login'], ['Owner', 'Kim']] as const) {
      fireEvent.click(screen.getByRole('button', { name: /^Fix (the )?login$/ }));
      const field = within(sheet()).getByRole('textbox', { name });
      act(() => field.focus());
      fireEvent.change(field, { target: { value } });
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      await screen.findByRole('button', { name: 'Fix the login' });
    }
    const card = board.cards.find((c) => c.title === 'Fix the login')!;
    await waitFor(() => expect(board.cards.find((c) => c.id === card.id)!.props[board.properties.find((p) => p.name === 'Owner')!.id]).toBe('Kim'));
    expect(calls).toHaveLength(2);
  });

  it('shows readiness in a sheet', () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    act(() => useReadinessPanel.getState().open('art-b'));
    const readiness = screen.getByRole('dialog', { name: 'Autopilot readiness' });
    expect(within(readiness).getByRole('list', { name: 'Stations' })).toBeTruthy();
    fireEvent.click(within(readiness).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names every column with its count above the board; a tap on a collapsed one opens it', () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    useCollapsedColumns.getState().setCollapsed('art-b', board.columns[4]!.id, true);
    render(<Harness />);
    const names = within(screen.getByRole('navigation', { name: 'Go to column' })).getAllByRole('button');
    expect(names.map((b) => b.textContent)).toEqual(['Proposed0 cards', 'Approved2 cards', 'In progress0 cards', 'In review0 cards', 'Shipped0 cards', "Won't do0 cards"]);
    expect(names[0]!.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Expand Shipped' })).toBeTruthy();
    fireEvent.click(names[4]!);
    expect(screen.queryByRole('button', { name: 'Expand Shipped' })).toBeNull();
    expect(readCollapsedColumns()['art-b'] ?? []).toEqual([]);
  });

  it('the header has Back, the title, search and More, which has every other action', async () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    const row = screen.getByTestId('artifact-header-row');
    expect(within(row).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Artifacts', 'Search cards', 'More actions for Product Backlog']);
    const more = () => fireEvent.click(within(row).getByRole('button', { name: 'More actions for Product Backlog' }));
    more();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent);
    expect(items.slice(0, 6)).toEqual(['New card', 'Plan with an agent…', 'Research…', 'Columns and properties', 'Sources (GitHub issues)', 'Autopilot readiness']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Plan with an agent…' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Plan with an agent' })).getByRole('button', { name: 'Cancel' }));
    more();
    fireEvent.click(screen.getByRole('menuitem', { name: 'New card' }));
    await waitFor(() => expect(calls[0]?.[0]).toMatchObject({ op: 'add_card', title: 'Untitled' }));
  });

  it('search takes the whole row and the room of the status rows; Close drops it and gives the focus back', () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    const row = screen.getByTestId('artifact-header-row');
    fireEvent.click(within(row).getByRole('button', { name: 'Search cards' }));
    const field = within(row).getByRole('searchbox', { name: 'Search cards' });
    expect(document.activeElement).toBe(field);
    expect(within(row).queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Board status' })).toBeNull();
    fireEvent.change(field, { target: { value: 'dark' } });
    expect(screen.queryByRole('button', { name: 'Fix login' })).toBeNull();
    // Text in it keeps it open when the keyboard goes.
    act(() => field.blur());
    expect(within(row).getByRole('searchbox', { name: 'Search cards' })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Close search' }));
    expect(screen.getByRole('button', { name: 'Fix login' })).toBeTruthy();
    expect(document.activeElement).toBe(within(row).getByRole('button', { name: 'Search cards' }));
    expect(screen.getByRole('group', { name: 'Board status' })).toBeTruthy();
  });

  it('the strip says what a tooltip says elsewhere, and has no row with nothing to say', async () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    board = { ...board, sources: [{ kind: 'github-issues', label: 'oide' }] };
    issueStatus = { boardId: 'art-b', sources: 1, issues: 12, nextAt: Date.now() + 60_000, last: { at: Date.now() - 60_000, outcome: 'ok', added: 0, changed: 0, closed: 0, open: 12 }, changedCards: [], importedCards: [], syncing: false };
    boardFlow = { shipped: 14, medianLeadMs: 5 * 3_600_000, leadFrom: 'approval' };
    const first = render(<Harness />);
    const strip = screen.getByRole('group', { name: 'Board status' });
    expect(await within(strip).findByText(/A board syncs at most every 2 minutes/)).toBeTruthy();
    expect((await within(strip).findByTestId('board-flow')).textContent).toBe('Last 30 days: 14 shipped · median 5 h from approval to merge');
    expect(strip.children).toHaveLength(3);
    first.unmount();
    issueStatus = null;
    boardFlow = { shipped: 0 };
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole('group', { name: 'Board status' }).children).toHaveLength(1));
  });

  it('Columns and properties: Done saves a name still being typed, which an iPhone does not blur', async () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Product Backlog' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Columns and properties' }));
    const dialog = screen.getByRole('dialog', { name: 'Columns and properties' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Columns' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move Proposed right' }));
    await waitFor(() => expect(board.columns[1]!.name).toBe('Proposed'));
    const name = within(dialog).getByRole('textbox', { name: 'Name of column Proposed' });
    act(() => name.focus());
    fireEvent.change(name, { target: { value: 'Ideas' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(board.columns[1]!.name).toBe('Ideas'));
  });

  it('drags nothing by touch: the menu moves a card, names no keys, and the focus stays in the column', async () => {
    media(TOUCH_QUERY);
    render(<Harness />);
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0);
    expect(openMenu('Fix login').textContent).not.toContain('Alt+');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to In progress' }));
    await waitFor(() => expect(within(column(/^In progress, 1 card/)).getByRole('button', { name: 'Fix login' })).toBeTruthy());
    expect(calls).toEqual([[{ op: 'move_card', cardId: board.cards.find((c) => c.title === 'Fix login')!.id, column: board.columns[2]!.id }]]);
    expect(document.activeElement?.textContent).toBe('Dark mode');
  });

  it.each([['upright', [PHONE_QUERY, TOUCH_QUERY]], ['turned', [PHONE_QUERY, TOUCH_QUERY, TURNED_QUERY]]])('%s, the last card of a column leaves the focus on a New card button that shows', async (how, queries) => {
    media(...queries);
    render(<Harness />);
    const moveTo = (name: string) => {
      openMenu('Fix login');
      fireEvent.click(screen.getByRole('menuitem', { name: `Move to ${name}` }));
    };
    // In progress was empty: there it is the only card.
    moveTo('In progress');
    await waitFor(() => expect(within(column(/^In progress, 1 card/)).getByRole('button', { name: 'Fix login' })).toBeTruthy());
    moveTo('Approved');
    await waitFor(() => expect(calls).toHaveLength(2));
    // The one at the foot of the column is not drawn on a turned phone.
    const attribute = how === 'turned' ? 'data-new-card-header' : 'data-new-card';
    await waitFor(() => expect(document.activeElement?.getAttribute(attribute)).toBe(board.columns[2]!.id));
  });

  it('a tap on a chip explains it and does not open the card', async () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    render(<Harness />);
    const approved = column(/^Approved/);
    fireEvent.click(within(approved).getByText('P1'));
    expect(tips()).toEqual(['Priority: P1']);
    fireEvent.pointerDown(document.body);
    expect(tips()).toEqual([]);
    fireEvent.click((await within(approved).findAllByText('Not approved'))[0]!);
    expect(tips()[0]).toContain(APPROVAL_TIPS.none.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says that a move to the queue approves the card, and moving it there does', async () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    board = applyBoardOps(board, [{ op: 'add_card', title: 'Backups', column: 'Proposed' }], { author: 'user' }).board;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Backups' }));
    expect(within(sheet()).getByRole('region', { name: 'Approval' }).textContent).toContain('Moving it there approves it for an agent.');
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Move to Approved' }));
    const card = board.cards.find((c) => c.title === 'Backups')!;
    await waitFor(() => expect(seenCalls).toEqual([{ [card.id]: cardContentHash(card) }]));
    await waitFor(() => expect(within(sheet()).getByRole('region', { name: 'Approval' }).textContent).toMatch(/^Approved/));
  });

  it('with a mouse: cards drag, the card is a panel, and a pick in the menu does not open the card under it', async () => {
    render(<Harness />);
    expect(document.querySelectorAll('[data-card-id] [draggable="true"]')).toHaveLength(2);
    expect(screen.queryByRole('navigation', { name: 'Go to column' })).toBeNull();
    openMenu('Dark mode');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Move up/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByRole('complementary', { name: 'Card' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    expect(screen.getByRole('complementary', { name: 'Card' })).toBeTruthy();
  });
});
